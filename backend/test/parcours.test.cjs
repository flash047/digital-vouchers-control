/**
 * Test de bout en bout contre la pile complète (nginx → API → PostgreSQL, worker, simulateur ASTEN).
 * Lancement : voir README (projet Compose isolé, données détruites à la fin).
 * Les bons sont créés directement dans le simulateur avec des références aléatoires : le test peut être rejoué.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomInt } = require('node:crypto');

const APP = process.env.APP_URL ?? 'http://web:8080';
const ASTEN = process.env.ASTEN_URL ?? 'http://asten:3001';
const SIM_TOKEN = process.env.ASTEN_SIM_TOKEN;
const run = String(randomInt(1000, 9999));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let tickets = 0;

/** Client HTTP avec sa propre session (cookie). */
function client() {
  let cookie = '';
  const call = async (method, path, body, headers = {}) => {
    const response = await fetch(`${APP}/api/${path}`, {
      method,
      headers: {
        Accept: 'application/json', ...(cookie ? { Cookie: cookie } : {}),
        ...(method !== 'GET' ? { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' } : {}), ...headers,
      },
      body: method === 'GET' ? undefined : JSON.stringify(body ?? {}),
    });
    const set = response.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    const text = await response.text();
    let data;
    try { data = text ? JSON.parse(text) : null; } catch { data = text; }
    return { status: response.status, data, type: response.headers.get('content-type') ?? '' };
  };
  return {
    get: (path) => call('GET', path),
    post: (path, body, headers) => call('POST', path, body, headers),
    patch: (path, body) => call('PATCH', path, body),
    async login(email, password) {
      const { status, data } = await call('POST', 'auth/login', { email, password });
      assert.equal(status, 200, `connexion de ${email} : ${JSON.stringify(data)}`);
      return data;
    },
  };
}

/** Accès direct au simulateur ASTEN (comme le ferait une caisse ASTEN). */
async function asten(method, path, body) {
  const response = await fetch(`${ASTEN}/api_loy/np/${path}`, {
    method,
    headers: { Authorization: `Token ${SIM_TOKEN}`, Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: response.status, data: await response.json().catch(() => null) };
}

const reference = () => `9402${run}${String(randomInt(0, 1e12)).padStart(12, '0')}`;
const iso = (days) => new Date(Date.now() + days * 86400000).toISOString();

async function createNp(extra = {}) {
  const ref = extra.reference ?? reference();
  const { status, data } = await asten('POST', '', {
    reference: ref, np_type: 4, original_amount: 15000, amount_type: 0, issuing_date: iso(-1), available_date: iso(-1),
    expiration_date: iso(300), available_shops: null, extras: { source: 'e2e' }, ...extra,
  });
  assert.equal(status, 201, JSON.stringify(data));
  return { ref, id: data.id };
}

/** Passage en caisse ASTEN : clôture du NP dans un magasin équipé d'ASTEN. */
const checkout = (id, shop = '1024', at = new Date().toISOString()) => asten('PATCH', `${id}/`, { closure_date: at, closure_shop: shop });

/** Crée un compte, fait la première connexion et change le mot de passe imposé. */
async function account(admin, role, storeId, name) {
  const email = `${name}.${run}@e2e.test`;
  const created = await admin.post('users', { email, fullName: `${name} ${run}`, role, storeId });
  assert.equal(created.status, 201, JSON.stringify(created.data));
  const user = client();
  await user.login(email, created.data.temporaryPassword);
  const blocked = await user.get('verifications/mine');
  assert.equal(blocked.status, 403, 'le changement de mot de passe est imposé');
  const changed = await user.post('auth/password', { currentPassword: created.data.temporaryPassword, newPassword: `MotDePasse${run}OK` });
  assert.equal(changed.status, 200, JSON.stringify(changed.data));
  return Object.assign(user, { id: created.data.id, email });
}

test('parcours complet Digital Vouchers Control', async (t) => {
  const admin = client();
  let storeA, storeB, hostessA, hostessB, supervisor;

  await t.test('santé, connexion administrateur, CSRF', async () => {
    assert.equal((await fetch(`${APP}/api/health`)).status, 200);
    assert.equal((await client().post('auth/login', { email: process.env.ADMIN_EMAIL, password: 'mauvais-mot-de-passe-1' })).status, 401);
    await admin.login(process.env.ADMIN_EMAIL, process.env.ADMIN_PASSWORD);
    const noHeader = await admin.post('stores', { name: 'x' }, { 'X-Requested-With': '' });
    assert.equal(noHeader.status, 403, 'en-tête X-Requested-With exigé');
  });

  await t.test('magasins et comptes (une hôtesse a toujours un magasin)', async () => {
    storeA = (await admin.post('stores', { name: `E2E Magasin A ${run}`, code: `A${run}`, city: 'Abidjan' })).data;
    storeB = (await admin.post('stores', { name: `E2E Magasin B ${run}`, code: `B${run}` })).data;
    assert.ok(storeA.id && storeB.id);
    assert.equal((await admin.post('stores', { name: `E2E Magasin A ${run}` })).status, 409);
    const orphan = await admin.post('users', { email: `orpheline.${run}@e2e.test`, fullName: 'Orpheline', role: 'HOSTESS' });
    assert.equal(orphan.status, 400);
    hostessA = await account(admin, 'HOSTESS', storeA.id, 'hotesse-a');
    hostessB = await account(admin, 'HOSTESS', storeB.id, 'hotesse-b');
    supervisor = await account(admin, 'SUPERVISOR', null, 'superviseur');
  });

  await t.test('l’hôtesse vérifie mais n’a accès ni aux anomalies ni à l’historique', async () => {
    for (const path of ['anomalies', 'anomalies/summary', 'verifications', 'dashboard', 'users', 'stores', 'audit']) {
      assert.equal((await hostessA.get(path)).status, 403, path);
    }
    assert.equal((await hostessA.post('verifications', { reference: '12' })).status, 400);
  });

  const refs = {};

  await t.test('verdicts : utilisable, déjà utilisé, expiré, inconnu, autre magasin', async () => {
    refs.valid = await createNp({ original_amount: 25000 });
    const ok = await hostessA.post('verifications', { reference: refs.valid.ref });
    assert.equal(ok.status, 200);
    assert.equal(ok.data.result, 'VALID');
    assert.equal(ok.data.acceptable, true);
    assert.equal(ok.data.np.amount, 25000);
    assert.equal(ok.data.warnings, undefined, 'plus d’avertissement au comptoir');
    // Référence saisie avec des espaces : normalisée.
    const spaced = await hostessA.post('verifications', { reference: refs.valid.ref.replace(/(.{4})/g, '$1 ') });
    // Référence masquée façon carte bancaire pour l’hôtesse ; complète pour le superviseur.
    const masked = `${refs.valid.ref.slice(0, 4)}${"•".repeat(refs.valid.ref.length - 8)}${refs.valid.ref.slice(-4)}`;
    assert.equal(spaced.data.reference, masked);
    assert.equal((await supervisor.post("verifications", { reference: refs.valid.ref })).data.reference, refs.valid.ref);
    assert.ok((await hostessA.get("verifications/mine")).data.every((row) => row.reference.includes("•")), "historique de l’hôtesse masqué");

    refs.used = await createNp();
    await checkout(refs.used.id, '1024', iso(-1));
    const used = await hostessA.post('verifications', { reference: refs.used.ref });
    assert.equal(used.data.result, 'USED');
    assert.equal(used.data.acceptable, false);
    assert.equal(used.data.np.closureShop, '1024');

    refs.expired = await createNp({ expiration_date: iso(-2) });
    assert.equal((await hostessA.post('verifications', { reference: refs.expired.ref })).data.result, 'EXPIRED');
    refs.elsewhere = await createNp({ available_shops: ['1023'] });
    assert.equal((await hostessA.post('verifications', { reference: refs.elsewhere.ref })).data.result, 'NOT_ALLOWED_HERE');
    refs.here = await createNp({ available_shops: [`A${run}`] });
    assert.equal((await hostessA.post('verifications', { reference: refs.here.ref })).data.result, 'VALID');
    assert.equal((await hostessA.post('verifications', { reference: reference() })).data.result, 'UNKNOWN');

    const mine = await hostessA.get('verifications/mine');
    assert.ok(mine.data.length >= 7);
  });

  const anomaliesOf = async (ref) => (await supervisor.get(`anomalies?q=${ref}&pageSize=50`)).data.items;

  await t.test('tentative de réutilisation : alerte grave au superviseur', async () => {
    const [reuse] = await anomaliesOf(refs.used.ref);
    assert.equal(reuse.kind, 'REUSE_ATTEMPT');
    assert.equal(reuse.severity, 'HIGH');
    assert.equal(reuse.store.id, storeA.id);
  });

  await t.test('bon utilisable vérifié dans deux magasins : ni avertissement ni alerte', async () => {
    const second = await hostessB.post('verifications', { reference: refs.valid.ref });
    assert.equal(second.data.result, 'VALID');
    assert.equal(second.data.warnings, undefined);
    await hostessB.post('verifications', { reference: refs.valid.ref });
    assert.deepEqual(await anomaliesOf(refs.valid.ref), [], 'aucune anomalie pour un bon utilisable');
  });

  await t.test('bon vérifié utilisable puis utilisé en caisse ASTEN : pas d’alerte « vérifié puis utilisé »', async () => {
    refs.after = await createNp();
    assert.equal((await hostessA.post('verifications', { reference: refs.after.ref })).data.result, 'VALID');
    await sleep(1100);
    await checkout(refs.after.id, '1024');
    await sleep(8000); // au moins un cycle du worker (ASTEN_SYNC_INTERVAL_SECONDS=3)
    assert.deepEqual((await anomaliesOf(refs.after.ref)).map((a) => a.kind), []);
    // Présenté de nouveau une fois utilisé : tentative de réutilisation, alertée.
    assert.equal((await hostessA.post('verifications', { reference: refs.after.ref })).data.result, 'USED');
    assert.deepEqual((await anomaliesOf(refs.after.ref)).map((a) => a.kind), ['REUSE_ATTEMPT']);
  });

  await t.test('bon utilisé rouvert chez ASTEN : alerte puis reclôture avec l’utilisation d’origine', async () => {
    const original = new Date(Date.now() - 3 * 3600000).toISOString();
    refs.reopened = await createNp();
    await checkout(refs.reopened.id, '1024', original);
    assert.equal((await hostessA.post('verifications', { reference: refs.reopened.ref })).data.result, 'USED');
    await asten('PATCH', `${refs.reopened.id}/`, { closure_date: null, closure_shop: null });
    const sheet = await supervisor.post(`vouchers/${refs.reopened.ref}/refresh`);
    assert.equal(sheet.status, 200);
    const alert = sheet.data.anomalies.find((a) => a.kind === 'USED_NP_REOPENED' && a.status === 'OPEN');
    assert.ok(alert, 'alerte de réouverture');
    const reclosed = await supervisor.post(`anomalies/${alert.id}/reclose`);
    assert.equal(reclosed.status, 200, JSON.stringify(reclosed.data));
    assert.equal(reclosed.data.status, 'RESOLVED');
    const np = (await asten('GET', `${refs.reopened.id}/`)).data;
    assert.equal(new Date(`${np.closure_date}Z`).toISOString(), original);
    assert.equal(np.closure_shop, '1024');
  });

  await t.test('classement motivé d’une anomalie', async () => {
    const [reuse] = await anomaliesOf(refs.used.ref);
    assert.equal((await supervisor.post(`anomalies/${reuse.id}/resolve`, { resolution: 'x' })).status, 400);
    const resolved = await supervisor.post(`anomalies/${reuse.id}/resolve`, { resolution: 'Bon refusé par l’hôtesse, porteur identifié.' });
    assert.equal(resolved.data.status, 'RESOLVED');
    assert.equal((await supervisor.post(`anomalies/${reuse.id}/resolve`, { resolution: 'encore' })).status, 400);
    // Nouvelle tentative après classement : l'alerte réapparaît.
    await hostessB.post('verifications', { reference: refs.used.ref });
    const open = (await anomaliesOf(refs.used.ref)).filter((a) => a.kind === 'REUSE_ATTEMPT' && a.status === 'OPEN');
    assert.equal(open.length, 1);
  });

  await t.test('désactivation d’un bon suspect par le superviseur', async () => {
    refs.stolen = await createNp();
    await hostessA.post('verifications', { reference: refs.stolen.ref });
    assert.equal((await supervisor.post(`vouchers/${refs.stolen.ref}/deactivate`, { reason: '' })).status, 400);
    const sheet = await supervisor.post(`vouchers/${refs.stolen.ref}/deactivate`, { reason: 'Bon déclaré volé par le client.' });
    assert.equal(sheet.status, 200, JSON.stringify(sheet.data));
    assert.equal(sheet.data.tracked.state, 'deactivated');
    assert.equal((await asten('GET', `${refs.stolen.id}/`)).data.closure_shop, 'LOY');
    const verdict = await hostessB.post('verifications', { reference: refs.stolen.ref });
    assert.equal(verdict.data.result, 'DEACTIVATED');
    const kinds = (await anomaliesOf(refs.stolen.ref)).map((a) => a.kind);
    assert.ok(kinds.includes('BLOCKED_PRESENTED'), kinds.join());
  });

  await t.test('brûlage par l’hôtesse : clôture chez ASTEN au nom du magasin, refusé ensuite partout', async () => {
    refs.burn = await createNp({ available_shops: [`A${run}`, `B${run}`], original_amount: 30000 });
    const checked = await hostessA.post('verifications', { reference: refs.burn.ref });
    assert.equal(checked.data.result, 'VALID');
    assert.equal(checked.data.redeemable, true);
    // Numéro de ticket obligatoire : sans lui, ou invalide, rien n'est brûlé.
    for (const body of [{}, { ticketNumber: '' }, { ticketNumber: '   ' }, { ticketNumber: '<script>' }]) {
      const refused = await hostessA.post(`verifications/redeem/${refs.burn.ref}`, body);
      assert.equal(refused.status, 400, JSON.stringify(body));
      assert.match(String(refused.data.message), /ticket/i);
    }
    assert.equal((await asten('GET', `${refs.burn.id}/`)).data.closure_date, null, 'sans ticket, le bon reste ouvert');
    const ticket = `C2-${run} / 0045`;
    const burnt = await hostessA.post(`verifications/redeem/${refs.burn.ref}`, { ticketNumber: `  ${ticket}  ` });
    assert.equal(burnt.status, 200, JSON.stringify(burnt.data));
    assert.equal(burnt.data.redeemed, true);
    assert.equal(burnt.data.amount, 30000);
    assert.equal(burnt.data.ticketNumber, ticket);
    const np = (await asten('GET', `${refs.burn.id}/`)).data;
    assert.equal(np.closure_shop, `A${run}`, 'clôture chez ASTEN (rLoy) au nom du magasin');
    // Les autres magasins le voient utilisé ; un second brûlage est refusé.
    const elsewhere = await hostessB.post('verifications', { reference: refs.burn.ref });
    assert.equal(elsewhere.data.result, 'USED');
    assert.equal(elsewhere.data.np.closureShop, `A${run}`);
    assert.equal(elsewhere.data.redeemable, false);
    const again = await hostessA.post(`verifications/redeem/${refs.burn.ref}`, { ticketNumber: `T-${run}-${++tickets}` });
    assert.equal(again.status, 409);
    assert.match(again.data.message, /déjà été brûlé.*ticket/);
    // Clôture faite par le magasin qui l'a vérifié : pas d'alerte « vérifié puis utilisé ».
    const kinds = (await anomaliesOf(refs.burn.ref)).map((a) => a.kind);
    assert.ok(!kinds.includes('USED_AFTER_CHECK'), kinds.join());
    assert.ok(kinds.includes('REUSE_ATTEMPT'), kinds.join());
    const mine = await hostessA.get('verifications/mine');
    const burntRow = mine.data.find((row) => row.reference === `${refs.burn.ref.slice(0, 4)}${"•".repeat(refs.burn.ref.length - 8)}${refs.burn.ref.slice(-4)}`);
    assert.ok(burntRow.redeemedAt);
    assert.equal(burntRow.ticketNumber, ticket);
    const sheet = await supervisor.get(`vouchers/${refs.burn.ref}`);
    assert.equal(sheet.data.redemptions[0].status, 'DONE');
    assert.equal(sheet.data.redemptions[0].ticketNumber, ticket);
    assert.equal(sheet.data.tracked.firstUseShop, `A${run}`);
  });

  await t.test('bon non autorisé dans le magasin : alerte à la vérification, brûlage refusé et alerté', async () => {
    refs.notHere = await createNp({ available_shops: [`A${run}`] });
    const checked = await hostessB.post('verifications', { reference: refs.notHere.ref });
    assert.equal(checked.data.result, 'NOT_ALLOWED_HERE');
    assert.equal(checked.data.redeemable, false);
    const refused = await hostessB.post(`verifications/redeem/${refs.notHere.ref}`, { ticketNumber: `T-${run}-${++tickets}` });
    assert.equal(refused.status, 409);
    assert.match(refused.data.message, /superviseur est alerté/);
    assert.equal((await asten('GET', `${refs.notHere.id}/`)).data.closure_date, null, 'le bon reste ouvert chez ASTEN');
    const kinds = (await anomaliesOf(refs.notHere.ref)).map((a) => `${a.kind}:${a.severity}`);
    assert.ok(kinds.includes('NOT_ALLOWED_PRESENTED:HIGH'), kinds.join());
    assert.ok(kinds.includes('REDEEM_REFUSED:HIGH'), kinds.join());
    // Le magasin autorisé peut le brûler ensuite.
    assert.equal((await hostessA.post(`verifications/redeem/${refs.notHere.ref}`, { ticketNumber: `T-${run}-${++tickets}` })).status, 200);
  });

  await t.test('brûlage : deux postes en même temps, un seul réussit ; compte sans magasin refusé', async () => {
    refs.race = await createNp();
    const results = await Promise.all([hostessA.post(`verifications/redeem/${refs.race.ref}`, { ticketNumber: `T-${run}-${++tickets}` }), hostessA.post(`verifications/redeem/${refs.race.ref}`, { ticketNumber: `T-${run}-${++tickets}` })]);
    assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
    refs.noStore = await createNp();
    assert.equal((await supervisor.post(`verifications/redeem/${refs.noStore.ref}`, { ticketNumber: `T-${run}-${++tickets}` })).status, 403);
    const dashboard = await supervisor.get('dashboard');
    assert.ok(dashboard.data.redeemedToday.count >= 3);
    const audit = await admin.get('audit?action=voucher.redeem');
    assert.ok(audit.data.items.length >= 3);
  });

  await t.test('magasin à caisse ASTEN : l’hôtesse vérifie, le brûlage se fait en caisse ASTEN', async () => {
    const created = await admin.post('stores', { name: `E2E Caisse ASTEN ${run}`, code: `C${run}`, checkoutType: 'ASTEN' });
    assert.equal(created.status, 201, JSON.stringify(created.data));
    assert.equal(created.data.checkoutType, 'ASTEN');
    assert.equal((await admin.post('stores', { name: `E2E Caisse X ${run}`, checkoutType: 'CYRUS' })).status, 400);
    const hostessC = await account(admin, 'HOSTESS', created.data.id, 'hotesse-c');
    const np = await createNp();
    const seen = await hostessC.post('verifications', { reference: np.ref });
    assert.equal(seen.data.result, 'VALID');
    assert.equal(seen.data.redeemable, false, 'pas de brûlage dans l’application');
    assert.equal(seen.data.checkout, 'ASTEN');
    const refused = await hostessC.post(`verifications/redeem/${np.ref}`, { ticketNumber: `T-${run}-${++tickets}` });
    assert.equal(refused.status, 403);
    assert.match(refused.data.message, /caisse ASTEN/);
    assert.equal((await asten('GET', `${np.id}/`)).data.closure_date, null, 'bon non clôturé');
    // Repassé en « autre caisse » : le brûlage devient possible.
    await admin.patch(`stores/${created.data.id}`, { checkoutType: 'OTHER' });
    assert.equal((await hostessC.post('verifications', { reference: np.ref })).data.redeemable, true);
  });

  await t.test('RAF du magasin : vérifie sans brûler, CA des bons brûlés, récapitulatif PDF, périmètre', async () => {
    const orphan = await admin.post('users', { email: `raf-sans-magasin.${run}@e2e.test`, fullName: 'RAF sans magasin', role: 'RAF', storeId: null });
    assert.equal(orphan.status, 400, 'un RAF a toujours un magasin');
    const raf = await account(admin, 'RAF', storeA.id, 'raf-a');
    for (const path of ['anomalies', 'verifications', 'dashboard', 'users', 'audit']) assert.equal((await raf.get(path)).status, 403, path);
    // Vérification : oui ; brûlage : non (il se fait au comptoir).
    refs.rafCheck = await createNp();
    const checked = await raf.post('verifications', { reference: refs.rafCheck.ref });
    assert.equal(checked.data.result, 'VALID');
    assert.equal(checked.data.redeemable, false);
    assert.equal((await raf.post(`verifications/redeem/${refs.rafCheck.ref}`, { ticketNumber: `T-${run}-${++tickets}` })).status, 403);
    assert.equal((await asten('GET', `${refs.rafCheck.id}/`)).data.closure_date, null);
    // Chiffre d'affaires du magasin A : bons brûlés dans les scénarios précédents (30 000 + 15 000 + 15 000).
    const today = new Date().toISOString().slice(0, 10);
    const summary = await raf.get(`finance/summary?from=${today}&to=${today}`);
    assert.equal(summary.status, 200, JSON.stringify(summary.data));
    assert.equal(summary.data.scope.id, storeA.id);
    assert.deepEqual(summary.data.totals, { amount: 60000, count: 3, average: 20000 });
    assert.equal(summary.data.byUser[0].name, `hotesse-a ${run}`);
    assert.ok(summary.data.items.every((item) => item.storeId === storeA.id));
    assert.ok(summary.data.items.every((item) => item.ticketNumber), 'chaque bon brûlé porte son ticket');
    assert.equal((await raf.get(`finance/summary?storeId=${storeB.id}`)).status, 403, 'autre magasin refusé');
    assert.equal((await raf.get('finance/summary?from=2026-12-10&to=2026-12-01')).status, 400);
    const pdf = await raf.get(`finance/report.pdf?from=${today}&to=${today}`);
    assert.equal(pdf.status, 200);
    assert.match(pdf.type, /application\/pdf/);
    assert.match(String(pdf.data).slice(0, 5), /^%PDF-/);
    // Le superviseur n'a pas le tableau financier ; l'administrateur voit le parc.
    assert.equal((await supervisor.get('finance/summary')).status, 403);
    const all = await admin.get(`finance/summary?from=${today}&to=${today}`);
    assert.equal(all.data.scope, null);
    assert.ok(all.data.totals.amount >= 60000);
    assert.ok((await admin.get('audit?action=finance.report')).data.items.length >= 1);
  });

  await t.test('référence en double chez ASTEN', async () => {
    const ref = reference();
    await createNp({ reference: ref });
    await createNp({ reference: ref });
    assert.equal((await hostessA.post('verifications', { reference: ref })).data.result, 'AMBIGUOUS');
    assert.ok((await anomaliesOf(ref)).some((a) => a.kind === 'DUPLICATE_REFERENCE'));
  });

  await t.test('superviseur : tableau de bord, historique, export, périmètre', async () => {
    const dashboard = await supervisor.get('dashboard');
    assert.equal(dashboard.status, 200);
    assert.ok((dashboard.data.today.VALID ?? 0) >= 3);
    // Bons chez ASTEN : total et répartition par état, comptés en direct.
    const asten = await supervisor.get('dashboard/asten?refresh=1');
    assert.equal(asten.status, 200, JSON.stringify(asten.data));
    assert.equal(asten.data.error, null);
    const c = asten.data.census;
    assert.equal(c.total, c.valid + c.used + c.deactivated + c.expired + c.notYetValid);
    assert.ok(c.used >= 3 && c.deactivated >= 1 && c.expired >= 1 && c.valid >= 1, JSON.stringify(c));
    assert.equal(c.notYetUnknown, true, 'comme la recette : filtre available_date ignoré, signalé');
    assert.ok(asten.data.redeemedInApp >= 3);
    assert.equal((await hostessA.get('dashboard/asten')).status, 403);
    const history = await supervisor.get(`verifications?storeId=${storeA.id}&pageSize=100`);
    assert.ok(history.data.items.every((row) => row.store.id === storeA.id));
    const csv = await supervisor.get(`verifications/export?storeId=${storeA.id}`);
    assert.equal(csv.status, 200);
    assert.match(csv.data, /reference/);
    // Superviseur rattaché au magasin B : ne voit pas le magasin A.
    const local = await account(admin, 'SUPERVISOR', storeB.id, 'superviseur-b');
    assert.equal((await local.get(`verifications?storeId=${storeA.id}`)).status, 403);
    const own = await local.get('anomalies?pageSize=100');
    assert.ok(own.data.items.every((a) => a.store?.id === storeB.id));
  });

  await t.test('import CSV des magasins puis des comptes (aperçu, tout ou rien, mots de passe temporaires)', async () => {
    assert.equal((await supervisor.post('imports/stores/preview', { csv: 'Nom\nX' })).status, 403);
    const storesCsv = `Nom;Code ASTEN;Ville\r\nE2E Import ${run};I${run};Bouaké\r\nE2E Magasin A ${run} renommé;A${run};Abidjan\r\n`;
    const preview = await admin.post('imports/stores/preview', { csv: storesCsv });
    assert.equal(preview.status, 200, JSON.stringify(preview.data));
    assert.deepEqual(preview.data.lines.map((l) => l.action), ['create', 'update']);
    const bad = await admin.post('imports/stores', { csv: `Nom;Code ASTEN\nE2E Bad ${run};code invalide` });
    assert.equal(bad.status, 400, 'un fichier en erreur n’est pas importé');
    assert.equal((await admin.post('imports/stores', { csv: storesCsv })).status, 200);
    const stores = (await admin.get('stores')).data;
    const imported = stores.find((s) => s.code === `I${run}`);
    assert.equal(imported?.city, 'Bouaké');
    assert.equal(stores.find((s) => s.id === storeA.id).name, `E2E Magasin A ${run} renommé`);

    const usersCsv = [
      'E-mail;Nom complet;Rôle;Magasin',
      `import-h.${run}@e2e.test;Hôtesse Importée;Hôtesse;I${run}`,
      `import-raf.${run}@e2e.test;RAF Importé;RAF;E2E Import ${run}`,
      `${hostessA.email};Déjà Là;Hôtesse;A${run}`,
    ].join('\n');
    const usersPreview = await admin.post('imports/users/preview', { csv: usersCsv });
    assert.deepEqual(usersPreview.data.lines.map((l) => l.action), ['create', 'create', 'existing']);
    const wrong = await admin.post('imports/users', { csv: `${usersCsv}\nx.${run}@e2e.test;Sans Magasin;Hôtesse;` });
    assert.equal(wrong.status, 400);
    const done = await admin.post('imports/users', { csv: usersCsv });
    assert.equal(done.status, 200, JSON.stringify(done.data));
    assert.equal(done.data.created.length, 2);
    const raf = done.data.created.find((u) => u.role === 'RAF');
    assert.equal(raf.store.id, imported.id);
    const user = client();
    await user.login(raf.email, raf.temporaryPassword);
    assert.equal((await user.get('finance/summary')).status, 403, 'mot de passe à changer d’abord');
    const audit = await admin.get('audit?action=user.import');
    assert.ok(audit.data.items.length >= 1);
    assert.ok(!JSON.stringify(audit.data.items).includes(raf.temporaryPassword), 'les mots de passe ne sont pas journalisés');
  });

  await t.test('journal d’activité et fermeture des sessions d’un magasin désactivé', async () => {
    const audit = await admin.get('audit?action=voucher.deactivate');
    assert.ok(audit.data.items.length >= 1);
    assert.equal((await supervisor.get('audit')).status, 403);
    await admin.post(`stores/${storeB.id}/deactivate`);
    assert.equal((await hostessB.get('verifications/mine')).status, 401);
    const relogin = await client().post('auth/login', { email: hostessB.email, password: `MotDePasse${run}OK` });
    assert.equal(relogin.status, 401);
  });
});
