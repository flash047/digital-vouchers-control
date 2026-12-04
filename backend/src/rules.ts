/**
 * Règles de détection d'anomalies. Fonctions pures, testées unitairement.
 *
 * Deux familles :
 *  - au moment d'une vérification en magasin (checkAnomalies) : tentative de réutilisation, bon bloqué présenté,
 *    même bon vérifié dans plusieurs magasins, vérifications répétées, série de références inconnues, doublon ASTEN ;
 *  - par la surveillance des bons vérifiés (watchAnomalies, worker et vérifications) : bon vérifié utilisable dans un
 *    magasin sans ASTEN puis utilisé en caisse ASTEN, bon utilisé rouvert ou clôturé autrement (cas rLoy), date de fin
 *    modifiée, utilisation après la date de fin.
 * Règle : une divergence ouvre une alerte, elle ne « corrige » jamais la donnée.
 */
import type { CheckResult } from './verdict';
import { frDateTime } from './verdict';
import type { UsageSummary } from './rpos/np';

export type AnomalyKind =
  | 'REUSE_ATTEMPT' | 'BLOCKED_PRESENTED' | 'MULTI_STORE_CHECK' | 'REPEATED_CHECK' | 'UNKNOWN_BURST' | 'DUPLICATE_REFERENCE'
  | 'USED_AFTER_CHECK' | 'USED_NP_REOPENED' | 'USED_NP_CHANGED' | 'EXPIRY_CHANGED' | 'USED_AFTER_EXPIRY'
  | 'NOT_ALLOWED_PRESENTED' | 'REDEEM_REFUSED' | 'REDEEM_UNCONFIRMED';
export type Severity = 'HIGH' | 'MEDIUM' | 'LOW';

export type AnomalyDraft = {
  subject: string;
  reference: string | null;
  kind: AnomalyKind;
  severity: Severity;
  fingerprint: string;
  detail: string;
  expected?: Record<string, unknown>;
  observed?: Record<string, unknown>;
  context?: Record<string, unknown>;
};

/** Alertes qui réapparaissent après classement si le fait se reproduit (nouvelle tentative, bon de nouveau réutilisable). */
export const REOPENABLE: ReadonlySet<AnomalyKind> = new Set(['REUSE_ATTEMPT', 'BLOCKED_PRESENTED', 'USED_NP_REOPENED', 'NOT_ALLOWED_PRESENTED', 'REDEEM_REFUSED']);

export type RuleSettings = {
  /** Fenêtre de détection d'un même bon vérifié dans plusieurs magasins (heures). */
  multiStoreHours: number;
  /** Nombre de vérifications d'un même bon sur 24 h à partir duquel on alerte. */
  repeatedThreshold: number;
  /** Nombre de références inconnues saisies par un même compte en une heure à partir duquel on alerte. */
  unknownBurstThreshold: number;
  /** Délai pendant lequel une utilisation en caisse après une vérification « utilisable » est jugée suspecte (jours). */
  afterCheckDays: number;
};

export const DEFAULT_RULES: RuleSettings = { multiStoreHours: 48, repeatedThreshold: 3, unknownBurstThreshold: 5, afterCheckDays: 30 };

const day = (date: Date) => date.toISOString().slice(0, 10);

export type PastCheck = { at: Date; storeId: string | null; storeName: string | null; result: CheckResult };

export type CheckInput = {
  reference: string;
  result: CheckResult;
  at: Date;
  storeId: string | null;
  storeName: string | null;
  userId: string;
  userName: string;
  closureAt: Date | null;
  closureShop: string | null;
  /** Vérifications précédentes du même bon (au moins sur la fenêtre multi-magasins), hors vérification courante. */
  previous: PastCheck[];
  /** Références inconnues déjà saisies par ce compte dans l'heure, hors vérification courante. */
  unknownLastHour: number;
  /** Code ASTEN du magasin et magasins autorisés du bon (bon non autorisé ici). */
  storeCode?: string | null;
  shops?: string[];
};

/**
 * Tentative de brûler un bon qui n'est pas utilisable dans ce magasin (relu chez ASTEN au moment du brûlage).
 * Le bon n'est pas clôturé ; l'alerte part vers les superviseurs.
 */
export function redeemRefused(input: {
  reference: string; result: CheckResult; message: string; at: Date; storeId: string | null; storeName: string | null; storeCode: string | null;
  userId: string; userName: string; shops: string[]; ticketNumber?: string | null;
}): AnomalyDraft {
  return {
    subject: `ref:${input.reference}`, reference: input.reference, kind: 'REDEEM_REFUSED', severity: 'HIGH',
    fingerprint: `redeem-refused|${input.storeId ?? 'siege'}|${input.result}`,
    context: { storeId: input.storeId, storeName: input.storeName, userId: input.userId, userName: input.userName, at: input.at.toISOString(), result: input.result, ticketNumber: input.ticketNumber ?? null },
    expected: { state: 'redeemable', shops: input.shops }, observed: { state: input.result, at: input.at.toISOString(), shop: input.storeCode },
    detail: `${input.userName} a tenté de brûler ce bon ${where(input.storeName)} le ${frDateTime(input.at)}${input.ticketNumber ? ` (ticket ${input.ticketNumber})` : ''}, mais il n’y est pas utilisable : ${input.message} Le bon n’a pas été clôturé.`,
  };
}

/** Bon brûlé depuis l'application dont la clôture chez ASTEN n'est pas confirmée par relecture. */
export function redeemUnconfirmed(input: {
  reference: string; at: Date; storeName: string | null; storeCode: string; userName: string; observed: string; ticketNumber?: string | null;
}): AnomalyDraft {
  return {
    subject: `ref:${input.reference}`, reference: input.reference, kind: 'REDEEM_UNCONFIRMED', severity: 'HIGH',
    fingerprint: `redeem-unconfirmed|${input.at.toISOString()}`,
    expected: { state: 'used', at: input.at.toISOString(), shop: input.storeCode }, observed: { state: input.observed },
    detail: `Bon brûlé par ${input.userName} ${where(input.storeName)} le ${frDateTime(input.at)}${input.ticketNumber ? ` (ticket ${input.ticketNumber})` : ''}, mais ASTEN ne confirme pas la clôture au nom du magasin ${input.storeCode} (état relu : ${input.observed}). Vérifiez le bon avant de le considérer comme utilisé.`,
  };
}

const where = (name: string | null) => name ? `au magasin ${name}` : 'au siège';

export function checkAnomalies(input: CheckInput, settings: RuleSettings = DEFAULT_RULES): AnomalyDraft[] {
  const out: AnomalyDraft[] = [];
  const subject = `ref:${input.reference}`;
  const base = { subject, reference: input.reference };
  const context = { storeId: input.storeId, storeName: input.storeName, userId: input.userId, userName: input.userName, at: input.at.toISOString() };

  if (input.result === 'USED') {
    out.push({
      ...base, kind: 'REUSE_ATTEMPT', severity: 'HIGH', fingerprint: `reuse|${input.closureAt?.toISOString() ?? ''}`, context,
      expected: { state: 'used', at: input.closureAt?.toISOString() ?? null, shop: input.closureShop },
      observed: { state: 'presented', at: input.at.toISOString(), shop: input.storeName },
      detail: `Bon déjà utilisé le ${frDateTime(input.closureAt)}${input.closureShop ? ` (magasin ${input.closureShop})` : ''}, présenté ${where(input.storeName)} le ${frDateTime(input.at)} (vérifié par ${input.userName}). Tentative de réutilisation.`,
    });
  }
  if (input.result === 'DEACTIVATED') {
    out.push({
      ...base, kind: 'BLOCKED_PRESENTED', severity: 'HIGH', fingerprint: `blocked|${input.closureAt?.toISOString() ?? ''}`, context,
      expected: { state: 'deactivated', at: input.closureAt?.toISOString() ?? null, shop: input.closureShop },
      observed: { state: 'presented', at: input.at.toISOString(), shop: input.storeName },
      detail: `Bon désactivé le ${frDateTime(input.closureAt)} (perte, vol ou erreur), présenté ${where(input.storeName)} le ${frDateTime(input.at)} (vérifié par ${input.userName}).`,
    });
  }
  if (input.result === 'AMBIGUOUS') {
    out.push({
      ...base, kind: 'DUPLICATE_REFERENCE', severity: 'MEDIUM', fingerprint: 'duplicate', context,
      detail: `Plusieurs NP portent la référence ${input.reference} chez ASTEN : le bon ne peut pas être contrôlé avec certitude. À signaler à ASTEN.`,
    });
  }
  if (input.result === 'NOT_ALLOWED_HERE') {
    out.push({
      ...base, kind: 'NOT_ALLOWED_PRESENTED', severity: 'HIGH', fingerprint: `not-allowed|${input.storeId ?? 'siege'}`, context,
      expected: { state: 'shops', shops: input.shops ?? [] }, observed: { state: 'presented', at: input.at.toISOString(), shop: input.storeCode ?? null },
      detail: `Bon réservé ${input.shops?.length ? `aux magasins ${input.shops.join(', ')}` : 'à d’autres magasins'}, présenté ${where(input.storeName)}${input.storeCode ? ` (code ${input.storeCode})` : ''} le ${frDateTime(input.at)} (vérifié par ${input.userName}). Il ne doit pas être accepté ici.`,
    });
  }

  // Un bon utilisable ne lève jamais d'alerte, même vérifié dans plusieurs magasins ou plusieurs fois : la vérification
  // ne fait que lire ASTEN, c'est le brûlage (clôture chez ASTEN) qui l'utilise. Les tentatives de brûlage refusées
  // sont, elles, remontées (redeemRefused). Anciennes règles MULTI_STORE_CHECK / REPEATED_CHECK retirées.

  if (input.result === 'UNKNOWN' && input.unknownLastHour + 1 >= settings.unknownBurstThreshold) {
    out.push({
      subject: `user:${input.userId}`, reference: input.reference, kind: 'UNKNOWN_BURST', severity: 'MEDIUM',
      fingerprint: `unknown-burst|${day(input.at)}`, context: { ...context, count: input.unknownLastHour + 1 },
      detail: `${input.unknownLastHour + 1} références inconnues saisies en une heure par ${input.userName} ${where(input.storeName)} : faux bons ou erreurs de saisie répétées.`,
    });
  }
  return out;
}

/* ---------- Surveillance des bons vérifiés ---------- */

export type KnownState = {
  reference: string;
  firstUseAt: Date | null;
  firstUseShop: string | null;
  initialExpiresAt: Date | null;
  lastValidCheckAt: Date | null;
  lastValidCheckStore: string | null;
  /** Code ASTEN du magasin de cette vérification : s'il clôture lui-même le bon (bon brûlé), ce n'est pas suspect. */
  lastValidCheckShop?: string | null;
};

/** État relu chez ASTEN : null = NP introuvable (supprimé). */
export type Observation = { usage: UsageSummary; expiresAt: Date | null } | null;

const TOLERANCE_MS = 1000;
const same = (a: Date | null, b: Date | null) => (!a && !b) || (!!a && !!b && Math.abs(a.getTime() - b.getTime()) <= TOLERANCE_MS);

export function watchAnomalies(known: KnownState, observed: Observation, _settings: RuleSettings = DEFAULT_RULES): AnomalyDraft[] {
  const out: AnomalyDraft[] = [];
  const base = { subject: `ref:${known.reference}`, reference: known.reference };
  const usage = observed?.usage ?? null;
  // Première utilisation : celle déjà enregistrée (immuable), sinon celle que l'on découvre.
  const firstUse = known.firstUseAt ? { at: known.firstUseAt, shop: known.firstUseShop }
    : usage?.state === 'used' ? { at: usage.at, shop: usage.shop } : null;

  if (known.firstUseAt) {
    const expected = { state: 'used', at: known.firstUseAt.toISOString(), shop: known.firstUseShop };
    const first = `utilisé le ${frDateTime(known.firstUseAt)}${known.firstUseShop ? ` (magasin ${known.firstUseShop})` : ''}`;
    if (!observed) {
      out.push({
        ...base, kind: 'USED_NP_CHANGED', severity: 'HIGH', fingerprint: 'missing', expected, observed: { state: 'missing' },
        detail: `Bon ${first}, mais son NP est supprimé ou introuvable chez ASTEN : perte de traçabilité.`,
      });
    } else if (observed.usage.state === 'active') {
      out.push({
        ...base, kind: 'USED_NP_REOPENED', severity: 'HIGH', fingerprint: 'reopened', expected, observed: { state: 'active' },
        detail: `Bon ${first}, mais son NP est de nouveau ouvert chez ASTEN : il peut être réutilisé en caisse.`,
      });
    } else if (!(observed.usage.state === 'used' && same(observed.usage.at, known.firstUseAt) && (observed.usage.shop ?? null) === (known.firstUseShop ?? null))) {
      const at = observed.usage.at?.toISOString() ?? null;
      out.push({
        ...base, kind: 'USED_NP_CHANGED', severity: 'HIGH', fingerprint: `changed|${observed.usage.state}|${at ?? ''}|${observed.usage.shop ?? ''}`,
        expected, observed: { state: observed.usage.state, at, shop: observed.usage.shop },
        detail: observed.usage.state === 'deactivated'
          ? `Bon ${first}, mais ASTEN le présente maintenant comme désactivé (le ${frDateTime(observed.usage.at)}).`
          : `Bon ${first}, mais ASTEN indique une autre utilisation le ${frDateTime(observed.usage.at)} (magasin ${observed.usage.shop ?? '—'}). Réutilisation probable.`,
      });
    }
  }

  // Ancienne règle USED_AFTER_CHECK (vérifié utilisable puis utilisé en caisse ASTEN) retirée : un bon vérifié mais non
  // brûlé n'a pas été accepté, l'utiliser ensuite en caisse ASTEN est normal.

  // Date de fin : la première constatée sert de référence.
  if (known.initialExpiresAt && observed && !same(observed.expiresAt, known.initialExpiresAt)) {
    const at = observed.expiresAt?.toISOString() ?? null;
    out.push({
      ...base, kind: 'EXPIRY_CHANGED', severity: 'MEDIUM', fingerprint: `expiry|${at ?? 'none'}`,
      expected: { state: 'expiry', at: known.initialExpiresAt.toISOString() }, observed: { state: 'expiry', at },
      detail: !observed.expiresAt
        ? `Date de fin constatée : ${frDateTime(known.initialExpiresAt)}, mais le NP n’a plus de date de fin chez ASTEN : il est accepté sans limite.`
        : observed.expiresAt > known.initialExpiresAt
          ? `Date de fin constatée : ${frDateTime(known.initialExpiresAt)}, prolongée chez ASTEN au ${frDateTime(observed.expiresAt)}.`
          : `Date de fin constatée : ${frDateTime(known.initialExpiresAt)}, avancée chez ASTEN au ${frDateTime(observed.expiresAt)}.`,
    });
  }
  const expiry = known.initialExpiresAt ?? observed?.expiresAt ?? null;
  if (firstUse?.at && expiry && firstUse.at.getTime() > expiry.getTime() + TOLERANCE_MS) {
    out.push({
      ...base, kind: 'USED_AFTER_EXPIRY', severity: 'MEDIUM', fingerprint: `late|${firstUse.at.toISOString()}`,
      expected: { state: 'expiry', at: expiry.toISOString() }, observed: { state: 'used', at: firstUse.at.toISOString(), shop: firstUse.shop },
      detail: `Bon utilisé le ${frDateTime(firstUse.at)}${firstUse.shop ? ` (magasin ${firstUse.shop})` : ''}, après sa date de fin (${frDateTime(expiry)}) : le contrôle d’expiration n’a pas été appliqué.`,
    });
  }
  return out;
}

/**
 * Avertissements affichés à l'hôtesse en plus du verdict (bon non utilisable déjà vérifié ailleurs). caution reste à false :
 * un bon utilisable ne déclenche plus d'avertissement (champ gardé pour compatibilité de l'API).
 */
export function counterWarnings(input: { result: CheckResult; storeId: string | null; previous: PastCheck[]; now: Date }, settings: RuleSettings = DEFAULT_RULES): { warnings: string[]; caution: boolean } {
  // Bon utilisable : aucun avertissement, même s'il a été vérifié ailleurs (seul le brûlage l'utilise chez ASTEN).
  if (input.result === 'VALID') return { warnings: [], caution: false };
  const recent = input.previous.filter((check) => check.at.getTime() >= input.now.getTime() - settings.multiStoreHours * 3600000);
  const last = recent.find((check) => (check.storeId ?? 'siege') !== (input.storeId ?? 'siege'));
  return { warnings: last ? [`Ce bon a déjà été vérifié ${where(last.storeName)} le ${frDateTime(last.at)}.`] : [], caution: false };
}
