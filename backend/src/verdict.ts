/**
 * Verdict d'une vérification en magasin, à partir des NP lus chez ASTEN. Fonction pure, testée unitairement.
 * L'ordre des contrôles reprend celui de la caisse RPOS : clôture (utilisé / désactivé), disponibilité,
 * expiration, magasins autorisés (comparaison en texte).
 */
import { choiceValue, Np, NP_TYPE_LABEL, npAmount, npShops, npUsage, parseRposDate } from './rpos/np';

export type CheckResult =
  | 'VALID' | 'USED' | 'DEACTIVATED' | 'EXPIRED' | 'NOT_YET_VALID' | 'NOT_ALLOWED_HERE' | 'UNKNOWN' | 'AMBIGUOUS' | 'UNAVAILABLE';

export type Verdict = {
  result: CheckResult;
  /** Le bon peut-il être accepté en paiement ? Seul VALID le permet. */
  acceptable: boolean;
  /** Message affiché à l'hôtesse, en une phrase. */
  message: string;
  np?: {
    id: string;
    type: number | null;
    typeLabel: string | null;
    amount: number;
    amountType: number;
    expiresAt: Date | null;
    availableFrom: Date | null;
    closureAt: Date | null;
    closureShop: string | null;
    shops: string[];
  };
};

export type VerdictContext = {
  /** Code ASTEN du magasin où se fait la vérification (null : magasin sans code ou superviseur siège). */
  storeCode: string | null;
  acceptedTypes: number[];
  deactivationShop: string;
  now: Date;
};

const TZ = 'Africa/Abidjan';
export const frDateTime = (date: Date | null | undefined) => date
  ? new Intl.DateTimeFormat('fr-FR', { dateStyle: 'short', timeStyle: 'short', timeZone: TZ }).format(date)
  : '—';

export function describeNp(np: Np, deactivationShop: string): NonNullable<Verdict['np']> {
  const usage = npUsage(np, deactivationShop);
  const type = choiceValue(np.np_type);
  return {
    id: np.id,
    type,
    typeLabel: type === null ? null : NP_TYPE_LABEL[type] ?? `type ${type}`,
    amount: npAmount(np),
    amountType: choiceValue(np.amount_type) ?? 0,
    expiresAt: parseRposDate(np.expiration_date),
    availableFrom: parseRposDate(np.available_date),
    closureAt: usage.at,
    closureShop: usage.shop,
    shops: npShops(np),
  };
}

export function computeVerdict(found: Np[], context: VerdictContext): Verdict {
  const live = found.filter((np) => !Number(np.deleted_at ?? 0));
  const accepted = live.filter((np) => context.acceptedTypes.includes(choiceValue(np.np_type) ?? -1));
  if (!accepted.length) {
    const other = live[0];
    const label = other ? NP_TYPE_LABEL[choiceValue(other.np_type) ?? -1] : null;
    return {
      result: 'UNKNOWN', acceptable: false,
      message: other
        ? `Cette référence correspond à un autre moyen de paiement (${label ?? 'type inconnu'}), non accepté ici.`
        : 'Aucun bon ne porte cette référence. Vérifiez la saisie ; ne l’acceptez pas.',
    };
  }
  if (accepted.length > 1) {
    return {
      result: 'AMBIGUOUS', acceptable: false,
      message: `${accepted.length} bons portent cette référence chez ASTEN : ne l’acceptez pas, appelez votre superviseur.`,
    };
  }
  const np = accepted[0];
  const details = describeNp(np, context.deactivationShop);
  const usage = npUsage(np, context.deactivationShop);
  if (usage.state === 'deactivated') {
    return { result: 'DEACTIVATED', acceptable: false, np: details, message: `Bon désactivé le ${frDateTime(usage.at)} (perte, vol ou erreur) : ne l’acceptez pas, appelez votre superviseur.` };
  }
  if (usage.state === 'used') {
    return { result: 'USED', acceptable: false, np: details, message: `Bon déjà utilisé le ${frDateTime(usage.at)}${usage.shop ? ` (magasin ${usage.shop})` : ''} : ne l’acceptez pas.` };
  }
  if (details.availableFrom && details.availableFrom.getTime() > context.now.getTime()) {
    return { result: 'NOT_YET_VALID', acceptable: false, np: details, message: `Bon utilisable seulement à partir du ${frDateTime(details.availableFrom)}.` };
  }
  if (details.expiresAt && details.expiresAt.getTime() < context.now.getTime()) {
    return { result: 'EXPIRED', acceptable: false, np: details, message: `Bon expiré depuis le ${frDateTime(details.expiresAt)} : ne l’acceptez pas.` };
  }
  if (context.storeCode && details.shops.length && !details.shops.includes(context.storeCode)) {
    return { result: 'NOT_ALLOWED_HERE', acceptable: false, np: details, message: 'Ce bon n’est pas valable dans ce magasin.' };
  }
  return {
    result: 'VALID', acceptable: true, np: details,
    message: details.expiresAt ? `Bon valable jusqu’au ${frDateTime(details.expiresAt)}.` : 'Bon valable.',
  };
}

/** Références acceptées : chiffres, lettres, tiret ; 4 à 40 caractères (les espaces saisis sont retirés). */
export function normalizeReference(input: string): string | null {
  const value = input.replace(/\s+/g, '').toUpperCase();
  return /^[A-Z0-9-]{4,40}$/.test(value) ? value : null;
}

/**
 * Référence masquée façon carte bancaire pour les hôtesses : 4 premiers et 4 derniers caractères visibles
 * (« 9402••••••••••••0203 », affiché « 9402 •••• •••• •••• 0203 »). Une hôtesse ne peut pas se constituer une liste
 * de numéros valables à partir de l'application. Référence courte (moins de 12) : au plus un tiers visible, à la fin.
 */
export function maskReference(reference: string): string {
  const head = reference.length >= 12 ? 4 : 0;
  const tail = reference.length >= 12 ? 4 : Math.floor(reference.length / 3);
  return reference.slice(0, head) + '•'.repeat(reference.length - head - tail) + reference.slice(reference.length - tail);
}

/** Numéro de ticket de caisse : espaces superflus retirés ; 1 à 40 caractères (chiffres, lettres, espace, - / .). */
export function normalizeTicket(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const ticket = raw.trim().replace(/\s+/g, ' ');
  return /^[A-Za-z0-9][A-Za-z0-9 ./-]{0,39}$/.test(ticket) ? ticket : null;
}
