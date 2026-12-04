import type { AnomalyKind, CheckResult, Redemption, Role, Severity, User } from './api';

const TZ = 'Africa/Abidjan';

export const currency = (amount: number | null | undefined) => amount === null || amount === undefined ? '—' : `${new Intl.NumberFormat('fr-FR').format(amount)} FCFA`;

export function date(value: string | Date | null | undefined): string {
  if (!value) return '—';
  return new Date(value).toLocaleDateString('fr-FR', { timeZone: TZ, day: '2-digit', month: '2-digit', year: 'numeric' });
}

export function dateTime(value: string | Date | null | undefined): string {
  if (!value) return '—';
  return new Date(value).toLocaleString('fr-FR', { timeZone: TZ, day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

export function time(value: string | Date | null | undefined): string {
  if (!value) return '—';
  return new Date(value).toLocaleTimeString('fr-FR', { timeZone: TZ, hour: '2-digit', minute: '2-digit' });
}

/** Référence lisible : groupes de 4 caractères (20 chiffres → 5 groupes). */
export const spacedReference = (reference: string) => reference.replace(/(.{4})(?=.)/g, '$1 ');

export const roleLabel: Record<Role, string> = { ADMIN: 'Administrateur', SUPERVISOR: 'Superviseur', HOSTESS: 'Hôtesse', RAF: 'RAF (responsable administratif et financier)' };

export type Tone = 'neutral' | 'info' | 'success' | 'warning' | 'danger';

export const resultLabel: Record<CheckResult, string> = {
  VALID: 'Utilisable', USED: 'Déjà utilisé', DEACTIVATED: 'Désactivé', EXPIRED: 'Expiré', NOT_YET_VALID: 'Pas encore utilisable',
  NOT_ALLOWED_HERE: 'Non valable ici', UNKNOWN: 'Inconnu', AMBIGUOUS: 'Référence en double', UNAVAILABLE: 'Non confirmé',
};

/** Titre du verdict affiché en grand à l'hôtesse. */
export const resultHeadline: Record<CheckResult, string> = {
  VALID: 'Bon utilisable', USED: 'Ne pas accepter : bon déjà utilisé', DEACTIVATED: 'Ne pas accepter : bon désactivé',
  EXPIRED: 'Ne pas accepter : bon expiré', NOT_YET_VALID: 'Ne pas accepter : pas encore utilisable',
  NOT_ALLOWED_HERE: 'Ne pas accepter : non valable dans ce magasin', UNKNOWN: 'Ne pas accepter : bon inconnu',
  AMBIGUOUS: 'Ne pas accepter : appelez votre superviseur', UNAVAILABLE: 'État non confirmé : appelez votre superviseur',
};

export const resultTone: Record<CheckResult, Tone> = {
  VALID: 'success', USED: 'danger', DEACTIVATED: 'danger', EXPIRED: 'danger', NOT_YET_VALID: 'warning', NOT_ALLOWED_HERE: 'danger',
  UNKNOWN: 'danger', AMBIGUOUS: 'danger', UNAVAILABLE: 'warning',
};

export const redemptionLabel: Record<Redemption['status'], string> = {
  PENDING: 'En cours', DONE: 'Brûlé', REFUSED: 'Refusé (non utilisable ici)', FAILED: 'Échec (non brûlé)', UNCERTAIN: 'Non confirmé',
};
export const redemptionTone: Record<Redemption['status'], Tone> = { PENDING: 'warning', DONE: 'success', REFUSED: 'danger', FAILED: 'danger', UNCERTAIN: 'danger' };

export const severityLabel: Record<Severity, string> = { HIGH: 'Grave', MEDIUM: 'À surveiller', LOW: 'Information' };
export const severityTone: Record<Severity, Tone> = { HIGH: 'danger', MEDIUM: 'warning', LOW: 'info' };

export const anomalyKindLabel: Record<AnomalyKind, string> = {
  REUSE_ATTEMPT: 'Tentative de réutilisation',
  BLOCKED_PRESENTED: 'Bon désactivé présenté',
  MULTI_STORE_CHECK: 'Vérifié dans plusieurs magasins',
  REPEATED_CHECK: 'Vérifications répétées',
  UNKNOWN_BURST: 'Série de références inconnues',
  DUPLICATE_REFERENCE: 'Référence en double chez ASTEN',
  USED_AFTER_CHECK: 'Utilisé en caisse ASTEN après vérification',
  USED_NP_REOPENED: 'Bon utilisé rouvert chez ASTEN',
  USED_NP_CHANGED: 'Utilisation modifiée chez ASTEN',
  EXPIRY_CHANGED: 'Date de fin modifiée chez ASTEN',
  USED_AFTER_EXPIRY: 'Utilisé après sa date de fin',
  NOT_ALLOWED_PRESENTED: 'Bon présenté hors de ses magasins',
  REDEEM_REFUSED: 'Brûlage refusé',
  REDEEM_UNCONFIRMED: 'Brûlage non confirmé',
};

/** Conduite à tenir proposée au superviseur pour chaque type d'anomalie. */
export const anomalyAdvice: Record<AnomalyKind, string> = {
  REUSE_ATTEMPT: 'Vérifier que le bon a bien été refusé ; identifier le porteur ; signaler si récidive.',
  BLOCKED_PRESENTED: 'Bon déclaré perdu ou volé : le refuser, relever l’identité du porteur si possible, prévenir la sécurité.',
  MULTI_STORE_CHECK: 'Vérifier auprès des magasins concernés si le bon a été accepté ; s’il circule encore, le désactiver.',
  REPEATED_CHECK: 'S’assurer qu’il ne s’agit pas d’essais répétés ou d’une copie du bon.',
  UNKNOWN_BURST: 'Contrôler les bons présentés (faux bons ?) et la formation de l’hôtesse à la saisie.',
  DUPLICATE_REFERENCE: 'Signaler la référence à ASTEN : le bon ne peut pas être contrôlé avec certitude.',
  USED_AFTER_CHECK: 'Vérifier si le magasin a accepté le bon lors de la vérification : si oui, il a été utilisé deux fois.',
  USED_NP_REOPENED: 'Reclôturer le bon chez ASTEN avec son utilisation d’origine, puis signaler à ASTEN.',
  USED_NP_CHANGED: 'Réutilisation probable (synchronisation entre serveurs ASTEN) : signaler à ASTEN et au magasin.',
  EXPIRY_CHANGED: 'Vérifier qui a modifié la date de fin chez ASTEN et pourquoi.',
  USED_AFTER_EXPIRY: 'Vérifier ce passage en caisse auprès du magasin concerné.',
  NOT_ALLOWED_PRESENTED: 'Bon réservé à d’autres magasins : s’assurer qu’il a été refusé et rappeler la règle au client.',
  REDEEM_REFUSED: 'Le bon n’a pas été brûlé : s’assurer qu’il a été refusé, et vérifier pourquoi un brûlage a été tenté.',
  REDEEM_UNCONFIRMED: 'Relire le bon chez ASTEN (bouton « Relire ») : s’il n’est pas clôturé au nom du magasin, le désactiver ou le faire clôturer.',
};

const actionLabels: Record<string, string> = {
  'auth.login': 'Connexion',
  'auth.logout': 'Déconnexion',
  'auth.lock': 'Verrouillage du compte',
  'auth.password.change': 'Changement de mot de passe',
  'access.denied': 'Accès refusé',
  'user.bootstrap': 'Création de l’administrateur initial',
  'user.create': 'Création de compte',
  'user.update': 'Modification de compte',
  'user.password.reset': 'Réinitialisation de mot de passe',
  'user.unlock': 'Déverrouillage de compte',
  'store.import': 'Import de magasins (CSV)',
  'user.import': 'Import de comptes (CSV)',
  'store.create': 'Création de magasin',
  'store.update': 'Modification de magasin',
  'store.activate': 'Activation de magasin',
  'store.deactivate': 'Désactivation de magasin',
  'verification.export': 'Export des vérifications (CSV)',
  'voucher.refresh': 'Relecture d’un bon chez ASTEN',
  'voucher.deactivate': 'Désactivation d’un bon chez ASTEN',
  'voucher.redeem': 'Bon brûlé',
  'finance.report': 'Récapitulatif financier PDF',
  'anomaly.detected': 'Anomalie détectée',
  'anomaly.resolve': 'Anomalie classée',
  'anomaly.deactivate': 'Anomalie : bon désactivé chez ASTEN',
  'anomaly.reclose': 'Anomalie : bon reclôturé chez ASTEN',
  'audit.export': 'Export du journal',
  'ui.audit.view': 'Consultation du journal',
};
export const actionLabel = (action: string) => actionLabels[action] ?? action;

export type Permission = 'verify' | 'supervise' | 'anomalies' | 'finance' | 'stores.manage' | 'users.manage' | 'audit.read';

const grants: Record<Role, Permission[]> = {
  ADMIN: ['verify', 'supervise', 'anomalies', 'finance', 'stores.manage', 'users.manage', 'audit.read'],
  SUPERVISOR: ['verify', 'supervise', 'anomalies'],
  HOSTESS: ['verify'],
  RAF: ['verify', 'finance'],
};

export const can = (user: Pick<User, 'role'> | null | undefined, permission: Permission) => !!user && grants[user.role].includes(permission);
