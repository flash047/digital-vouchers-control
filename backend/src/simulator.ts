/**
 * Simulateur local de l'API RPOS 3.0.16-28 (ASTEN Retail), limité aux bons d'achat :
 *   api/np/ (paiements numérotés — utilisé par l'application, np_type 4 = bon achat)
 *   api/coupon/, api/coupon_batch_generation/, api/coupon_operation/, api/coupon_tag/, api/coupon_template/
 *
 * Conforme à la documentation : authentification Basic ou Token (§ 2.4), URI terminées par « / » avec
 * redirection 308 (§ 2.2), JSON UTF-8 (§ 2.1, 2.3.1), filtres par query string (§ 2.3.4), fields/exclude (§ 2.5),
 * export_fields (§ 2.7), suppression logique via deleted_at.
 * Non documenté par RPOS, donc choisi selon les conventions Django REST Framework : pagination
 * { count, next, previous, results }, erreurs { champ: [messages] } ou { detail }. La référence d'un coupon
 * (coupon ou NP) n'est PAS unique : aucune idempotence n'est garantie, comme dans la documentation.
 * Utilisation en caisse d'un NP : clôture par PATCH (closure_date, closure_shop), comme le ferait la caisse.
 *
 * Repris du projet bons d’achat (socle ASTEN) : sert aux tests et à la démonstration de Digital Vouchers Control.
 * Jeu de démonstration : ASTEN_SIM_SEED=true. Modes de test : ASTEN_CUT_AFTER_RECEIPT (coupure après création), ASTEN_FAILURE_RATE (erreurs 503),
 * ASTEN_LATENCY_MS (lenteur).
 */
import { randomUUID, timingSafeEqual } from 'node:crypto';
import { createServer, IncomingMessage, ServerResponse } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { Prisma, PrismaClient } from '@prisma/client';
import pino from 'pino';
import {
  applyFilters, exportFields, FieldErrors, paginate, present, project, render, ResourceDef, RESOURCES, Row, validate,
} from './rpos/resources';

const log = pino({ name: 'asten-simulateur', level: process.env.LOG_LEVEL ?? 'info' });
const db = new PrismaClient();
const PORT = Number(process.env.PORT ?? 3001);
const TOKEN = process.env.ASTEN_SIM_TOKEN ?? '';
const BASIC_USER = process.env.ASTEN_SIM_USERNAME ?? '';
const BASIC_PASSWORD = process.env.ASTEN_SIM_PASSWORD ?? '';
const CUT_AFTER_RECEIPT = process.env.ASTEN_CUT_AFTER_RECEIPT === 'true';
const FAILURE_RATE = Number(process.env.ASTEN_FAILURE_RATE ?? 0);
const LATENCY_MS = Number(process.env.ASTEN_LATENCY_MS ?? 0);
const DEACTIVATION_SHOP = process.env.ASTEN_DEACTIVATION_SHOP?.trim() || 'LOY';

class HttpError extends Error {
  constructor(readonly status: number, readonly body: object, readonly headers: Record<string, string> = {}) {
    super(`HTTP ${status}`);
  }
}

const invalid = (errors: FieldErrors) => new HttpError(400, errors);

function send(res: ServerResponse, status: number, body?: unknown, headers: Record<string, string> = {}) {
  if (body === undefined) {
    res.writeHead(status, headers).end();
    return;
  }
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', ...headers }).end(JSON.stringify(body));
}

function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

/** § 2.4 : « Authorization: Token … » ou HTTP Basic. */
function authenticate(req: IncomingMessage) {
  const header = req.headers.authorization;
  if (!header) {
    throw new HttpError(401, { detail: 'Informations d’authentification non fournies.' }, { 'WWW-Authenticate': 'Token' });
  }
  const [scheme, value = ''] = header.split(' ');
  if (scheme === 'Token' && TOKEN && safeEqual(value, TOKEN)) return 'token';
  if (scheme === 'Basic' && BASIC_USER) {
    const [user, ...rest] = Buffer.from(value, 'base64').toString('utf8').split(':');
    if (safeEqual(user, BASIC_USER) && safeEqual(rest.join(':'), BASIC_PASSWORD)) return user;
  }
  throw new HttpError(401, { detail: scheme === 'Token' ? 'Token non valide' : 'Nom d’utilisateur et/ou mot de passe non valide.' });
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  if (!String(req.headers['content-type'] ?? '').toLowerCase().startsWith('application/json')) {
    throw new HttpError(415, { detail: `Type de média « ${req.headers['content-type'] ?? ''} » non supporté dans cette requête.` });
  }
  let raw = '';
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 1_000_000) throw new HttpError(413, { detail: 'Requête trop volumineuse.' });
  }
  try {
    return JSON.parse(raw);
  } catch {
    throw new HttpError(400, { detail: 'Erreur d’analyse JSON.' });
  }
}

/* ---------- Stockage ---------- */

type Stored = { id: string; data: Prisma.JsonValue; createdAt: Date; updatedAt: Date };
const toRow = (resource: ResourceDef, stored: Stored) =>
  present(resource, stored.id, stored.data as Row, stored.createdAt, stored.updatedAt);

/**
 * Pré-filtre en base (référence exacte, reference__in, updated_at_0) : comme le vrai serveur RPOS, le simulateur ne relit pas
 * toute la table à chaque requête (50 000 NP). Les filtres complets sont ensuite appliqués par applyFilters.
 */
async function list(resource: ResourceDef, reference?: string, params?: URLSearchParams): Promise<Row[]> {
  const references = params?.get('reference__in')?.split(',').map((value) => value.trim()).filter(Boolean);
  const updatedSince = params?.get('updated_at_0');
  const since = updatedSince ? new Date(/([zZ]|[+-]\d{2}:?\d{2})$/.test(updatedSince) ? updatedSince : `${updatedSince}Z`) : null;
  const rows = await db.astenObject.findMany({
    where: {
      resource: resource.name,
      ...(reference !== undefined ? { reference } : references?.length ? { reference: { in: references } } : {}),
      ...(since && !Number.isNaN(since.getTime()) ? { updatedAt: { gte: new Date(since.getTime() - 1000) } } : {}),
    },
    orderBy: { createdAt: 'asc' },
  });
  return rows.map((row) => toRow(resource, row));
}

async function find(resource: ResourceDef, id: string): Promise<Stored> {
  const stored = await db.astenObject.findFirst({ where: { resource: resource.name, id } });
  if (!stored) throw new HttpError(404, { detail: 'Pas trouvé.' });
  return stored;
}

async function insert(resource: ResourceDef, data: Row, tx: Prisma.TransactionClient = db): Promise<Stored> {
  let id = typeof data.id === 'string' ? data.id : randomUUID();
  if (resource.integerId) {
    const count = await tx.astenObject.count({ where: { resource: resource.name } });
    id = String(count + 1);
  }
  const { id: _ignored, ...rest } = data;
  return tx.astenObject.create({
    data: {
      id, resource: resource.name, reference: typeof rest.reference === 'string' ? rest.reference : null,
      data: rest as Prisma.InputJsonValue,
    },
  });
}

/* ---------- Règles propres à certaines ressources ---------- */

/** Nombre d'utilisations nettes (burn − unburn) d'une référence. */
async function netBurns(reference: string): Promise<number> {
  const ops = await list(RESOURCES.coupon_operation, reference);
  return ops.filter((op) => !Number(op.deleted_at)).reduce((sum, op) => sum + (op.operation_type === 'burn' ? 1 : -1), 0);
}

async function checkOperation(data: Row) {
  const reference = String(data.reference);
  const coupons = (await list(RESOURCES.coupon, reference)).filter((coupon) => !Number(coupon.deleted_at));
  if (!coupons.length) throw invalid({ reference: ['Aucun coupon actif ne porte cette référence.'] });
  const coupon = coupons[0];
  const used = await netBurns(reference);
  if (data.operation_type === 'unburn') {
    if (used <= 0) throw invalid({ non_field_errors: ['Ce coupon n’a pas été utilisé : impossible d’annuler une utilisation.'] });
    return;
  }
  const at = Date.parse(String(data.date));
  if (coupon.start_date && at < Date.parse(String(coupon.start_date))) throw invalid({ non_field_errors: ['Ce coupon n’est pas encore valable.'] });
  if (coupon.expiration_date && at > Date.parse(String(coupon.expiration_date))) throw invalid({ non_field_errors: ['Ce coupon a expiré.'] });
  if (coupon.closure_date && at > Date.parse(String(coupon.closure_date))) throw invalid({ non_field_errors: ['Ce coupon est clôturé.'] });
  if (Number(coupon.usage_limit) > 0 && used >= Number(coupon.usage_limit)) {
    throw invalid({ non_field_errors: ['Limite d’utilisation atteinte pour ce coupon.'] });
  }
}

async function generateBatch(batch: Stored) {
  const data = batch.data as Row;
  const count = Math.min(1000, Math.max(0, Number(data.count_coupons ?? 0)));
  await db.$transaction(async (tx) => {
    for (let index = 1; index <= count; index++) {
      await insert(RESOURCES.coupon, {
        reference: `LOT${batch.id}-${randomUUID().slice(0, 8).toUpperCase()}`,
        name: String(data.name ?? `Lot ${batch.id}`), batch_generation_id: Number(batch.id),
      }, tx);
    }
    await tx.astenObject.update({ where: { id: batch.id }, data: { data: { ...data, status: 'done' } as Prisma.InputJsonValue } });
  });
}

/** Clôture d'un NP (utilisation en caisse) : refusée si déjà clôturé, pas encore disponible, expiré ou hors magasins autorisés. */
function checkNpClosure(current: Row, change: Row) {
  if (!('closure_date' in change) || change.closure_date === null) return;
  if (Number(current.deleted_at ?? 0)) throw invalid({ non_field_errors: ['Ce paiement numéroté est supprimé.'] });
  if (current.closure_date) throw invalid({ closure_date: ['Ce paiement numéroté est déjà clôturé (bon déjà utilisé).'] });
  const at = Date.parse(String(change.closure_date));
  if (current.available_date && at < Date.parse(String(current.available_date))) throw invalid({ closure_date: ['Ce bon n’est pas encore utilisable.'] });
  if (current.expiration_date && at > Date.parse(String(current.expiration_date))) throw invalid({ closure_date: ['Ce bon a expiré.'] });
  // Comme la caisse RPOS : comparaison stricte de la référence textuelle du magasin (un entier ne correspond jamais).
  // La désactivation hors caisse (magasin « LOY ») n'est pas soumise à cette règle.
  const shops: unknown[] = Array.isArray(current.available_shops) ? current.available_shops : [];
  if (shops.length && change.closure_shop && change.closure_shop !== DEACTIVATION_SHOP && !shops.includes(change.closure_shop)) {
    throw invalid({ closure_shop: ['Ce bon n’est pas utilisable dans ce magasin.'] });
  }
}

/* ---------- Jeu de démonstration ---------- */

/**
 * ASTEN_SIM_SEED=true : crée au démarrage, si le simulateur ne contient aucun NP, des bons couvrant tous les cas
 * de vérification (utilisable, utilisé, expiré, désactivé, pas encore utilisable, réservé à un autre magasin, doublon,
 * autre moyen de paiement). Références documentées dans le README.
 */
async function seedDemo() {
  if (process.env.ASTEN_SIM_SEED !== 'true') return;
  if (await db.astenObject.count({ where: { resource: 'np' } })) return;
  const day = 86400000;
  const now = Date.now();
  const iso = (offsetDays: number) => new Date(now + offsetDays * day).toISOString();
  const ref = (n: number) => `9402${String(n).padStart(16, '0')}`;
  const np = (n: number, amount: number, extra: Row = {}): Row => ({
    // Comme sur la recette : available_date le plus souvent vide, extras vides, codes magasin à 3 chiffres (035, 245…).
    reference: ref(n), np_type: 4, original_amount: String(amount), amount_type: 0, issuing_date: iso(-30), available_date: null,
    expiration_date: iso(335), available_shops: null, extras: {}, ...extra,
  });
  const demo: Row[] = [
    np(1, 10000), np(2, 25000), np(3, 50000), np(4, 5000), np(5, 15000), np(6, 20000),
    np(11, 10000, { closure_date: iso(-2), closure_shop: '050' }),
    np(12, 30000, { expiration_date: iso(-10) }),
    np(13, 20000, { closure_date: iso(-5), closure_shop: DEACTIVATION_SHOP }),
    np(14, 10000, { available_date: iso(5) }),
    np(15, 15000, { available_shops: ['050'] }),
    np(18, 12000, { available_shops: ['245'] }), np(19, 8000, { available_shops: ['035', '295', '120', '245', 'MA-GM-HYH-065'] }),
    np(20, 9000, { deleted_at: Math.floor(now / 1000) - 86400 }), // supprimé : renvoyé sans filtre is_deleted, comme sur la recette
    np(16, 10000), np(16, 10000),
    { ...np(17, 7500), np_type: 1 },
  ];
  for (const data of demo) {
    const { data: valid, errors } = validate(RESOURCES.np, data, false);
    if (errors || !valid) throw new Error(`NP de démonstration invalide : ${JSON.stringify(errors)}`);
    await insert(RESOURCES.np, valid);
  }
  log.info({ count: demo.length }, 'Jeu de démonstration créé');
}

/* ---------- Routage ---------- */

async function create(resource: ResourceDef, body: unknown, user: string, req: IncomingMessage, res: ServerResponse) {
  const { data, errors } = validate(resource, body, false);
  if (errors || !data) throw invalid(errors ?? {});
  if (resource.name === 'coupon' && !data.username) data.username = user === 'token' ? 'api' : user;
  if (resource.name === 'coupon_operation') await checkOperation(data);

  if (['coupon', 'np'].includes(resource.name) && CUT_AFTER_RECEIPT && typeof data.reference === 'string' && data.reference) {
    // Coupure après réception : l'objet est créé, puis la connexion est fermée sans réponse,
    // une seule fois par référence. Le client doit retrouver le coupon par sa référence.
    const reference = data.reference;
    const outcome = await db.$transaction(async (tx) => {
      const stored = await insert(resource, data, tx);
      const fault = await tx.astenFault.createMany({ data: [{ reference }], skipDuplicates: true });
      return { stored, cut: fault.count === 1 };
    });
    if (outcome.cut) {
      log.info({ resource: resource.name, reference, id: outcome.stored.id }, 'Objet créé, connexion coupée avant la réponse');
      req.socket.destroy();
      return;
    }
    return send(res, 201, render(resource, toRow(resource, outcome.stored)));
  }

  const stored = await insert(resource, data);
  if (resource.name === 'coupon_batch_generation') await generateBatch(stored);
  const fresh = await find(resource, stored.id);
  log.info({ resource: resource.name, id: stored.id, reference: data.reference }, 'Objet créé');
  send(res, 201, render(resource, toRow(resource, fresh)));
}

async function update(resource: ResourceDef, id: string, body: unknown, partial: boolean) {
  const stored = await find(resource, id);
  const { data, errors } = validate(resource, body, partial);
  if (errors || !data) throw invalid(errors ?? {});
  delete data.id;
  const merged = { ...(stored.data as Row), ...data };
  if (resource.name === 'np') checkNpClosure(stored.data as Row, data);
  const updated = await db.astenObject.update({
    where: { id },
    data: { data: merged as Prisma.InputJsonValue, reference: typeof merged.reference === 'string' ? merged.reference : null },
  });
  return render(resource, toRow(resource, updated));
}

async function route(req: IncomingMessage, res: ServerResponse) {
  const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
  if (url.pathname === '/health' && req.method === 'GET') {
    await db.$queryRaw`SELECT 1`;
    return send(res, 200, { status: 'ok' });
  }
  // « api/ » (serveur de caisse) et « api_loy/ » (serveur fidélité : chemin des NP confirmé par ASTEN).
  if (!url.pathname.startsWith('/api/') && !url.pathname.startsWith('/api_loy/')) throw new HttpError(404, { detail: 'Pas trouvé.' });
  // § 2.2 : toute URI doit se terminer par « / ».
  if (!url.pathname.endsWith('/')) return send(res, 308, undefined, { Location: `${url.pathname}/${url.search}` });

  const user = authenticate(req);
  if (LATENCY_MS > 0) await delay(LATENCY_MS);
  if (FAILURE_RATE > 0 && Math.random() < FAILURE_RATE) throw new HttpError(503, { detail: 'Service temporairement indisponible.' });

  const [, prefix, name, id, extra] = url.pathname.split('/');
  const resource = RESOURCES[name];
  if (!resource || extra || (prefix === 'api_loy' && name !== 'np')) throw new HttpError(404, { detail: 'Pas trouvé.' });
  const method = req.method ?? 'GET';

  if (id === 'export_fields' && method === 'GET') return send(res, 200, exportFields(resource));
  if (!id) {
    if (method === 'GET') {
      const reference = url.searchParams.get('reference') ?? undefined;
      const rows = applyFilters(resource, await list(resource, reference, url.searchParams), url.searchParams);
      const page = paginate(rows, url);
      return send(res, 200, { ...page, results: page.results.map((row) => project(render(resource, row), url.searchParams)) });
    }
    if (method === 'POST') return create(resource, await readJson(req), user, req, res);
    throw new HttpError(405, { detail: `Méthode « ${method} » non autorisée.` }, { Allow: 'GET, POST' });
  }
  switch (method) {
    case 'GET': return send(res, 200, project(render(resource, toRow(resource, await find(resource, id))), url.searchParams));
    case 'PUT': return send(res, 200, await update(resource, id, await readJson(req), false));
    case 'PATCH': return send(res, 200, await update(resource, id, await readJson(req), true));
    case 'DELETE': {
      // Suppression logique : deleted_at = horodatage UNIX.
      const stored = await find(resource, id);
      await db.astenObject.update({ where: { id }, data: { data: { ...(stored.data as Row), deleted_at: Date.now() / 1000 } as Prisma.InputJsonValue } });
      return send(res, 204);
    }
    default: throw new HttpError(405, { detail: `Méthode « ${method} » non autorisée.` }, { Allow: 'GET, PUT, PATCH, DELETE' });
  }
}

if (!TOKEN && !BASIC_USER) {
  log.fatal('Définissez ASTEN_SIM_TOKEN (ou ASTEN_SIM_USERNAME / ASTEN_SIM_PASSWORD).');
  process.exit(1);
}

createServer((req, res) => {
  route(req, res).catch((error) => {
    if (res.headersSent || res.destroyed) return;
    if (error instanceof HttpError) return send(res, error.status, error.body, error.headers);
    log.error({ err: error }, 'Erreur du simulateur');
    send(res, 500, { detail: 'Erreur interne du serveur.' });
  });
}).listen(PORT, '0.0.0.0', () => {
  log.info({ port: PORT, cutAfterReceipt: CUT_AFTER_RECEIPT, failureRate: FAILURE_RATE }, 'Simulateur RPOS démarré');
  seedDemo().catch((error) => log.error({ err: error }, 'Jeu de démonstration impossible'));
});
