/** Lecture des paiements numérotés (NP) RPOS : erreurs, dates, état d'utilisation. Sans dépendance, testé unitairement. */

export class AstenError extends Error {
  constructor(message: string, readonly httpStatus?: number, readonly permanent = false) {
    super(message);
  }
}

/** Statuts relancés : délai (408), trop tôt (425), quota (429), authentification (401, 403 : jeton à corriger). */
const TRANSIENT_STATUSES = new Set([401, 403, 408, 425, 429]);

export function isPermanentStatus(status: number): boolean {
  return status >= 400 && status < 500 && !TRANSIENT_STATUSES.has(status);
}

/** Champ « choix » RPOS : la recette renvoie { display_name, value } ; une valeur simple est aussi acceptée. */
export type RposChoice = number | { display_name?: string; value: number };

export const choiceValue = (choice: RposChoice | null | undefined): number | null =>
  choice === null || choice === undefined ? null : typeof choice === 'object' ? Number(choice.value) : Number(choice);

export type Np = {
  id: string;
  reference: string;
  np_type: RposChoice;
  original_amount: string | number;
  amount_type?: RposChoice;
  issuing_date?: string | null;
  available_date?: string | null;
  expiration_date: string | null;
  closure_date: string | null;
  closure_shop: string | null;
  available_shops?: unknown;
  deleted_at: number;
};

/** Libellés des types de NP (§ 3.154). */
export const NP_TYPE_LABEL: Record<number, string> = {
  0: 'acompte', 1: 'avoir', 2: 'chèque cadeau', 3: 'chèque fidélité', 4: 'bon d’achat', 5: 'coupon à usage unique',
  6: 'bon déconsigne', 50: 'ticket restaurant', 51: 'chèque lire', 52: 'chèque CE',
};

/** Dates RPOS : « 2026-08-13T10:00:00.123456 » sans fuseau = UTC (comme Abidjan) ; un fuseau explicite est respecté. */
export function parseRposDate(value: string | null | undefined): Date | null {
  if (!value) return null;
  const hasZone = /([zZ]|[+-]\d{2}:?\d{2})$/.test(value);
  const date = new Date(hasZone || !value.includes('T') ? value : `${value}Z`);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** Magasins autorisés : toujours en texte (la caisse compare des chaînes) ; vide = tous les magasins. */
export function npShops(np: Pick<Np, 'available_shops'>): string[] {
  return Array.isArray(np.available_shops) ? np.available_shops.map((shop) => String(shop).trim()).filter(Boolean) : [];
}

/** Montant en FCFA (entier). */
export const npAmount = (np: Pick<Np, 'original_amount'>) => Math.round(Number(np.original_amount) || 0);

export type UsageSummary = { state: 'active' | 'used' | 'deactivated'; at: Date | null; shop: string | null };

/**
 * État d'un NP d'après sa clôture (confirmé par ASTEN, il n'existe pas d'action dédiée) :
 *  - closure_date nulle : actif ;
 *  - clôturé dans un magasin : utilisé en caisse ;
 *  - clôturé avec le magasin de désactivation (« LOY ») : désactivé hors caisse.
 */
export function npUsage(np: { closure_date?: string | null; closure_shop?: string | null } | undefined, deactivationShop = 'LOY'): UsageSummary {
  if (!np?.closure_date) return { state: 'active', at: null, shop: null };
  const at = parseRposDate(np.closure_date) ?? new Date();
  if (np.closure_shop === deactivationShop) return { state: 'deactivated', at, shop: np.closure_shop };
  return { state: 'used', at, shop: np.closure_shop || null };
}

/** Empreinte d'un état observé : « used|2026-12-03T09:15:00.000Z|1023|<fin> », « missing||| ». */
export function observationFingerprint(usage: UsageSummary | null, expiresAt?: Date | null): string {
  if (!usage) return 'missing|||';
  return `${usage.state}|${usage.at?.toISOString() ?? ''}|${usage.shop ?? ''}|${expiresAt?.toISOString() ?? ''}`;
}
