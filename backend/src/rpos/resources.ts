/**
 * Définition des ressources « coupon » de l'API RPOS 3.0.16-28 (§ 3.35 à 3.39)
 * et moteur générique : validation des champs, filtres (§ 2.3.4), fields/exclude (§ 2.5).
 * Module sans dépendance, utilisé par le simulateur et testé unitairement.
 */

export type FieldType = 'string' | 'integer' | 'decimal' | 'float' | 'boolean' | 'datetime' | 'json' | 'uuid' | 'choice' | 'field';

export type FieldDef = {
  type: FieldType;
  label: string;
  required?: boolean;
  nullable?: boolean;
  readOnly?: boolean;
  choices?: readonly (string | number)[];
  /** Libellés des choix, renvoyés par RPOS sous la forme { display_name, value }. */
  choiceLabels?: Record<string, string>;
  default?: unknown;
};

export type ResourceDef = { name: string; label: string; integerId?: boolean; fields: Record<string, FieldDef> };

const COMMON: Record<string, FieldDef> = {
  id: { type: 'uuid', label: 'Id', nullable: true },
  iso_deleted_at: { type: 'datetime', label: 'date suppression', readOnly: true },
  training: { type: 'boolean', label: 'Training', readOnly: true, default: false },
  deleted_at: { type: 'float', label: 'Date suppression', default: 0 },
  created_at: { type: 'datetime', label: 'Date creation', readOnly: true },
  updated_at: { type: 'datetime', label: 'Date modification', readOnly: true },
};

export const RESOURCES: Record<string, ResourceDef> = {
  coupon: {
    name: 'coupon', label: 'Coupon',
    fields: {
      ...COMMON,
      reference: { type: 'string', label: 'Référence', default: '' },
      loyalty_card_number: { type: 'string', label: 'Carte fidélité', default: '' },
      tags: { type: 'json', label: 'Tags', nullable: true, default: null },
      name: { type: 'string', label: 'Nom', default: '' },
      description: { type: 'string', label: 'Description', default: '' },
      start_date: { type: 'datetime', label: 'Date début', nullable: true, default: null },
      expiration_date: { type: 'datetime', label: 'Date expiration', nullable: true, default: null },
      closure_date: { type: 'datetime', label: 'Date cloture', nullable: true, default: null },
      usage_limit: { type: 'integer', label: 'Nombre limite d’utilisation', default: 0 },
      usage_limit_per_customer: { type: 'boolean', label: 'Limite d’utilisation par client', default: false },
      offer_value: { type: 'decimal', label: 'Valeur offre', default: '0.00' },
      amount_type: { type: 'choice', label: 'Type d’offre', choices: [0, 1, 2, 3], default: 0 },
      payment_line_offer: { type: 'boolean', label: 'L’offre est portée sur une ligne paiement', default: false },
      receipt_min_value: { type: 'decimal', label: 'Seuil minimum ticket', default: '0.00' },
      template: { type: 'string', label: 'Template', default: '' },
      batch_generation_id: { type: 'integer', label: 'Id du lot de génération', nullable: true, default: null },
      shops: { type: 'json', label: 'Magasins autorisés', nullable: true, default: null },
      extras: { type: 'json', label: 'Extras', nullable: true, default: null },
      username: { type: 'string', label: 'Utilisateur (création)', default: '' },
    },
  },
  coupon_batch_generation: {
    name: 'coupon_batch_generation', label: 'Coupon Batch Generation', integerId: true,
    fields: {
      id: { type: 'field', label: 'Id', readOnly: true },
      iso_deleted_at: COMMON.iso_deleted_at,
      pdf_status: { type: 'field', label: 'Pdf status', readOnly: true, default: '' },
      name: { type: 'string', label: 'Nom du lot', default: '' },
      status: { type: 'choice', label: 'Statut', choices: ['done', 'failed', 'pending', 'running'], default: 'pending' },
      count_coupons: { type: 'integer', label: 'Nombre de coupons', default: 0 },
      pdf_print_count: { type: 'integer', label: 'Nombre impressions PDF', default: 0 },
      created_at: COMMON.created_at,
      updated_at: COMMON.updated_at,
      deleted_at: COMMON.deleted_at,
      training: COMMON.training,
      extras: { type: 'json', label: 'Extras', nullable: true, default: null },
    },
  },
  coupon_operation: {
    name: 'coupon_operation', label: 'Coupon Operations',
    fields: {
      ...COMMON,
      reference: { type: 'string', label: 'Référence', required: true },
      loyalty_card_number: { type: 'string', label: 'Carte fidélité', default: '' },
      date: { type: 'datetime', label: 'Date de l’opération', required: true },
      operation_type: { type: 'choice', label: 'Type d’opération', required: true, choices: ['burn', 'unburn'] },
      shop_ref: { type: 'string', label: 'Référence magasin', default: '' },
      pos_code: { type: 'string', label: 'Code de la caisse', default: '' },
      receipt: { type: 'uuid', label: 'Ticket', nullable: true, default: null },
    },
  },
  coupon_tag: {
    name: 'coupon_tag', label: 'Coupon Tags',
    fields: {
      ...COMMON,
      code: { type: 'string', label: 'Code', required: true },
      label: { type: 'string', label: 'Nom', required: true },
      prefix: { type: 'string', label: 'Préfixe', default: '' },
      is_partner_tag: { type: 'boolean', label: 'Tag partenaire', default: false },
      allowed_partners: { type: 'json', label: 'Partenaires autorisés', nullable: true, default: null },
    },
  },
  np: {
    name: 'np', label: 'Paiements numérotés',
    fields: {
      id: COMMON.id,
      iso_deleted_at: COMMON.iso_deleted_at,
      training: COMMON.training,
      deleted_at: COMMON.deleted_at,
      created_at: COMMON.created_at,
      updated_at: COMMON.updated_at,
      origin_updated_at: { type: 'datetime', label: 'Date modification d’origine', nullable: true, default: null },
      reference: { type: 'string', label: 'Reference', required: true },
      np_type: {
        type: 'choice', label: 'Type', required: true, choices: [0, 1, 2, 3, 4, 5, 6, 50, 51, 52],
        choiceLabels: { 0: 'acompte', 1: 'avoir', 2: 'chèque cadeau', 3: 'chèque fidélité', 4: 'bon achat', 5: 'coupon à usage unique', 6: 'bon déconsigne', 50: 'ticket restaurant', 51: 'chèque lire', 52: 'chèque CE' },
      },
      original_amount: { type: 'decimal', label: 'Montant original', required: true },
      amount_type: { type: 'choice', label: 'Type de montant', choices: [0, 1, 2], default: 0, choiceLabels: { 0: 'montant en argent', 1: 'pourcentage', 2: 'montant en points' } },
      minimum_amount: { type: 'decimal', label: 'Montant minimum', default: '0.00' },
      issuing_date: { type: 'datetime', label: 'Date émission', required: true },
      closure_date: { type: 'datetime', label: 'Date cloture', nullable: true, default: null },
      issuing_shop: { type: 'string', label: 'Magasin émission', nullable: true, default: null },
      closure_shop: { type: 'string', label: 'Magasin cloture', nullable: true, default: null },
      loyalty_card_number: { type: 'string', label: 'Carte fidélité', nullable: true, default: null },
      customer_account_code: { type: 'string', label: 'Compte client', nullable: true, default: null },
      expiration_date: { type: 'datetime', label: 'Date expiration', nullable: true, default: null },
      available_date: { type: 'datetime', label: 'Date à partir de laquelle le np peut être consommé', nullable: true, default: null },
      issuing_loy: { type: 'string', label: 'Code serveur fidélité', nullable: true, default: null },
      available_shops: { type: 'json', label: 'Magasins autorisés', nullable: true, default: null },
      extras: { type: 'json', label: 'Extras', nullable: true, default: null },
    },
  },
  coupon_template: {
    name: 'coupon_template', label: 'Coupon Template',
    fields: {
      ...COMMON,
      code: { type: 'string', label: 'Code', required: true },
      name: { type: 'string', label: 'Nom', required: true },
      html: { type: 'string', label: 'Html', required: true },
      extras: { type: 'json', label: 'Extras', nullable: true, default: null },
    },
  },
};

export type FieldErrors = Record<string, string[]>;
export type Row = Record<string, unknown>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ISO_DATETIME = /^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}(:\d{2}(\.\d{1,6})?)?)?(Z|[+-]\d{2}:?\d{2})?$/;

function coerce(def: FieldDef, value: unknown): { value?: unknown; error?: string } {
  if (value === null) return def.nullable ? { value: null } : { error: 'Ce champ ne peut être nul.' };
  switch (def.type) {
    case 'string':
    case 'field':
      return typeof value === 'string' ? { value } : { error: 'Une chaîne de caractères valide est requise.' };
    case 'integer':
      return Number.isInteger(value) || (typeof value === 'string' && /^-?\d+$/.test(value))
        ? { value: Number(value) } : { error: 'Un nombre entier valide est requis.' };
    case 'float':
      return typeof value === 'number' && Number.isFinite(value) ? { value } : { error: 'Un nombre valide est requis.' };
    case 'decimal': {
      const text = typeof value === 'number' ? String(value) : value;
      if (typeof text !== 'string' || !/^-?\d{1,12}(\.\d{1,2})?$/.test(text)) return { error: 'Un nombre décimal valide est requis (2 décimales au plus).' };
      return { value: Number(text).toFixed(2) };
    }
    case 'boolean':
      return typeof value === 'boolean' ? { value } : { error: 'Un booléen valide est requis.' };
    case 'datetime':
      return typeof value === 'string' && ISO_DATETIME.test(value) && !Number.isNaN(Date.parse(value))
        ? { value: new Date(value).toISOString() } : { error: 'La date et l’heure doivent respecter le format ISO 8601.' };
    case 'uuid':
      return typeof value === 'string' && UUID.test(value) ? { value: value.toLowerCase() } : { error: 'Un UUID valide est requis.' };
    case 'json':
      return { value };
    case 'choice':
      return def.choices?.includes(value as never) ? { value } : { error: `« ${String(value)} » n’est pas un choix valide.` };
  }
}

/** Valide une création (partial = false) ou une modification partielle (partial = true). */
export function validate(resource: ResourceDef, input: unknown, partial: boolean): { data?: Row; errors?: FieldErrors } {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { errors: { non_field_errors: ['Données invalides. Un objet JSON est attendu.'] } };
  }
  const body = input as Row;
  const data: Row = {};
  const errors: FieldErrors = {};
  for (const [name, def] of Object.entries(resource.fields)) {
    if (def.readOnly || ['id', 'created_at', 'updated_at'].includes(name)) continue;
    if (!(name in body)) {
      if (!partial && def.required) errors[name] = ['Ce champ est obligatoire.'];
      continue;
    }
    const result = coerce(def, body[name]);
    if (result.error) errors[name] = [result.error];
    else data[name] = result.value;
  }
  if ('id' in body && body.id !== null && !resource.integerId) {
    const result = coerce(resource.fields.id, body.id);
    if (result.error) errors.id = [result.error];
    else data.id = result.value;
  }
  return Object.keys(errors).length ? { errors } : { data };
}

/** Objet complet tel que renvoyé par l'API : valeurs par défaut + données stockées. */
export function present(resource: ResourceDef, id: string, stored: Row, createdAt: Date, updatedAt: Date): Row {
  const out: Row = {};
  for (const [name, def] of Object.entries(resource.fields)) out[name] = def.default ?? null;
  Object.assign(out, stored);
  out.id = resource.integerId ? Number(id) : id;
  out.created_at = createdAt.toISOString();
  out.updated_at = updatedAt.toISOString();
  const deleted = Number(out.deleted_at ?? 0);
  out.iso_deleted_at = deleted ? new Date(deleted * 1000).toISOString() : null;
  out.training = false;
  if (resource.name === 'np') {
    // Comme la recette : iso_deleted_at vide (et non null) pour un NP actif, origin_updated_at toujours renseigné.
    if (!deleted) out.iso_deleted_at = '';
    out.origin_updated_at ??= out.updated_at;
  }
  return out;
}

/** Filtres propres à api/np/ : closed, closed_only, unclosed_only (§ 3.154.2). */
function npFilter(key: string, expected: string): ((row: Row) => boolean) | undefined {
  const yes = expected === 'true' || expected === '1';
  const closed = (row: Row) => Boolean(row.closure_date);
  if (key === 'closed') return (row) => closed(row) === yes;
  if (key === 'closed_only') return yes ? closed : undefined;
  if (key === 'unclosed_only') return yes ? (row) => !closed(row) : undefined;
  return undefined;
}

const RESERVED = new Set(['page', 'page_size', 'fields', 'exclude', 'ordering', 'format']);

function compare(value: unknown, expected: string, type: FieldType | undefined): number {
  if (type === 'datetime') return Date.parse(String(value)) - Date.parse(expected);
  if (type === 'integer' || type === 'decimal' || type === 'float' || type === 'choice') {
    const a = Number(value);
    const b = Number(expected);
    if (!Number.isNaN(a) && !Number.isNaN(b)) return a - b;
  }
  return String(value ?? '').localeCompare(expected);
}

function matches(value: unknown, lookup: string, expected: string, type: FieldType | undefined): boolean {
  const text = value === null || value === undefined ? '' : typeof value === 'object' ? JSON.stringify(value) : String(value);
  const low = text.toLowerCase();
  const exp = expected.toLowerCase();
  switch (lookup) {
    case 'exact': return type === 'boolean' ? String(value) === exp : compare(value, expected, type) === 0;
    case 'iexact': return low === exp;
    case 'contains': return text.includes(expected);
    case 'icontains': return low.includes(exp);
    case 'startswith': return text.startsWith(expected);
    case 'istartswith': return low.startsWith(exp);
    case 'endswith': return text.endsWith(expected);
    case 'iendswith': return low.endsWith(exp);
    case 'isnull': return (value === null || value === undefined) === (expected === '1' || exp === 'true');
    case 'isempty': return (value === null || value === undefined || text === '') === (expected === '1' || exp === 'true');
    case 'gt': return compare(value, expected, type) > 0;
    case 'gte': return compare(value, expected, type) >= 0;
    case 'lt': return compare(value, expected, type) < 0;
    case 'lte': return compare(value, expected, type) <= 0;
    case 'in': return expected.split(',').some((item) => compare(value, item, type) === 0);
    case 'range': {
      const [from, to] = expected.split(',');
      return compare(value, from, type) >= 0 && compare(value, to, type) <= 0;
    }
    case 'year': return new Date(String(value)).getUTCFullYear() === Number(expected);
    case 'month': return new Date(String(value)).getUTCMonth() + 1 === Number(expected);
    case 'day': return new Date(String(value)).getUTCDate() === Number(expected);
    default: return false;
  }
}

/**
 * Filtres « nom », « nom__lookup », « nom_0 / nom_1 » (intervalle) et « is_deleted ».
 * Comme dans RPOS, les filtres sont exacts par défaut et les paramètres inconnus sont ignorés.
 * Les éléments supprimés sont exclus sauf si is_deleted est précisé.
 */
/**
 * Filtres de api_loy/np/ réellement appliqués par la recette ASTEN (relevé du 04/12/2026). Tout autre paramètre est ignoré
 * sans erreur, comme sur la recette : amount_type, original_amount, training, search, available_date*, available_shops,
 * lookups __lt / __gt / __lte / __gte sur les dates… Sans is_deleted, les NP supprimés sont renvoyés.
 */
const NP_EXACT = new Set(['np_type', 'closure_shop', 'issuing_shop', 'reference', 'loyalty_card_number']);
const NP_LOOKUPS: Record<string, Set<string>> = { np_type: new Set(['in']), closure_shop: new Set(['in']), reference: new Set(['in', 'icontains', 'startswith']) };
const NP_RANGES = new Set(['created_at', 'updated_at', 'closure_date', 'issuing_date', 'expiration_date']);

function applyNpFilters(resource: ResourceDef, rows: Row[], params: URLSearchParams): Row[] {
  let out = rows;
  for (const [key, expected] of params) {
    if (RESERVED.has(key)) continue;
    let keep: ((row: Row) => boolean) | undefined;
    const range = key.match(/^(.+)_([01])$/);
    const [field, lookup] = key.split('__');
    if (['closed', 'closed_only', 'unclosed_only'].includes(key)) keep = npFilter(key, expected);
    else if (key === 'is_deleted') {
      const wanted = expected === 'true' || expected === '1';
      keep = (row) => Boolean(Number(row.deleted_at ?? 0)) === wanted;
    } else if (range && NP_RANGES.has(range[1])) {
      const name = range[1];
      keep = (row) => matches(row[name], range[2] === '0' ? 'gte' : 'lte', expected, 'datetime');
    } else if (lookup ? NP_LOOKUPS[field]?.has(lookup) : NP_EXACT.has(key)) {
      keep = (row) => matches(row[field], lookup ?? 'exact', expected, resource.fields[field]?.type);
    }
    if (keep) out = out.filter(keep);
  }
  return out;
}

export function applyFilters(resource: ResourceDef, rows: Row[], params: URLSearchParams): Row[] {
  if (resource.name === 'np') return applyNpFilters(resource, rows, params);
  let out = rows;
  if (!params.has('is_deleted')) out = out.filter((row) => !Number(row.deleted_at ?? 0));
  for (const [key, expected] of params) {
    if (RESERVED.has(key)) continue;
    if (key === 'is_deleted') {
      const wanted = expected === 'true' || expected === '1';
      out = out.filter((row) => Boolean(Number(row.deleted_at ?? 0)) === wanted);
      continue;
    }
    const range = key.match(/^(.+)_([01])$/);
    if (range) {
      const field = range[1] === 'date' && !resource.fields.date ? 'created_at' : range[1];
      const def = resource.fields[field];
      if (!def) continue;
      out = out.filter((row) => matches(row[field], range[2] === '0' ? 'gte' : 'lte', expected, def.type));
      continue;
    }
    const [field, lookup = 'exact'] = key.split('__');
    const def = resource.fields[field];
    if (!def) continue;
    out = out.filter((row) => matches(row[field], lookup, expected, def.type));
  }
  return out;
}

/** Paramètres « fields » et « exclude » (§ 2.5). */
export function project(row: Row, params: URLSearchParams): Row {
  const fields = params.get('fields')?.split(',').filter(Boolean);
  const exclude = new Set(params.get('exclude')?.split(',').filter(Boolean) ?? []);
  const entries = Object.entries(row).filter(([key]) => (!fields || fields.includes(key)) && !exclude.has(key));
  return Object.fromEntries(entries);
}

/**
 * Pagination au format constaté sur la recette ASTEN :
 * { next_page, previous_page, current_page, final_page, page_size, count, results } (numéros de page).
 */
export function paginate(rows: Row[], url: URL, defaultSize = 100) {
  const size = Math.min(1000, Math.max(1, Number(url.searchParams.get('page_size') ?? defaultSize) || defaultSize));
  const finalPage = Math.max(1, Math.ceil(rows.length / size));
  const page = Math.min(finalPage, Math.max(1, Number(url.searchParams.get('page') ?? 1) || 1));
  return {
    next_page: page < finalPage ? page + 1 : null,
    previous_page: page > 1 ? page - 1 : null,
    current_page: page,
    final_page: finalPage,
    page_size: size,
    count: rows.length,
    results: rows.slice((page - 1) * size, page * size),
  };
}

/**
 * Date sans fuseau, comme RPOS : « 2026-08-13T10:00:00.123000 » (UTC), sans partie décimale quand elle est nulle
 * (« 2026-12-04T00:00:00 », constaté sur la recette).
 */
const naive = (value: unknown) => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(value)
  ? value.replace(/(\.\d{3})?Z$/, (_, ms: string | undefined) => ms && ms !== '.000' ? `${ms}000` : '')
  : value;

/**
 * Représentation renvoyée par l'API, alignée sur la recette ASTEN : choix sous forme { display_name, value },
 * dates sans fuseau. Les extras des NP sont renvoyés tels quels (vides le plus souvent sur la recette : les montants
 * affichés n'y sont ajoutés que par un passage en caisse ASTEN).
 */
export function render(resource: ResourceDef, row: Row): Row {
  const out: Row = {};
  for (const [key, value] of Object.entries(row)) {
    const def = resource.fields[key];
    if (def?.type === 'choice' && value !== null && value !== undefined) {
      out[key] = { display_name: def.choiceLabels?.[String(value)] ?? String(value), value };
    } else if (def?.type === 'datetime') {
      out[key] = naive(value);
    } else {
      out[key] = value;
    }
  }
  if (resource.name === 'np' && (out.extras === null || out.extras === undefined)) out.extras = {};
  return out;
}

export function exportFields(resource: ResourceDef): [string, string][] {
  return Object.entries(resource.fields).map(([name, def]) => [def.label, name]);
}
