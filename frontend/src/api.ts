export type Role = 'ADMIN' | 'SUPERVISOR' | 'HOSTESS' | 'RAF';
export type CheckResult =
  | 'VALID' | 'USED' | 'DEACTIVATED' | 'EXPIRED' | 'NOT_YET_VALID' | 'NOT_ALLOWED_HERE' | 'UNKNOWN' | 'AMBIGUOUS' | 'UNAVAILABLE';
export type AnomalyKind =
  | 'REUSE_ATTEMPT' | 'BLOCKED_PRESENTED' | 'MULTI_STORE_CHECK' | 'REPEATED_CHECK' | 'UNKNOWN_BURST' | 'DUPLICATE_REFERENCE'
  | 'USED_AFTER_CHECK' | 'USED_NP_REOPENED' | 'USED_NP_CHANGED' | 'EXPIRY_CHANGED' | 'USED_AFTER_EXPIRY'
  | 'NOT_ALLOWED_PRESENTED' | 'REDEEM_REFUSED' | 'REDEEM_UNCONFIRMED';
export type Severity = 'HIGH' | 'MEDIUM' | 'LOW';
export type AnomalyStatus = 'OPEN' | 'RESOLVED';

export type StoreRef = { id: string; name: string; code: string | null; active: boolean };
export type CheckoutType = 'ASTEN' | 'OTHER';
export type Store = StoreRef & { city: string | null; checkoutType: CheckoutType; createdAt: string; _count?: { users: number } };
export type User = {
  id: string; email: string; fullName: string; role: Role; active: boolean; mustChangePassword: boolean;
  lastLoginAt: string | null; lockedUntil: string | null; createdAt: string; storeId: string | null; store: StoreRef | null;
};

export type VerificationResponse = {
  id: string; reference: string; checkedAt: string; result: CheckResult; label: string; acceptable: boolean; caution: boolean; message: string;
  warnings: string[]; source: 'asten' | 'cache'; store: string | null; redeemable: boolean; checkout?: 'ASTEN' | 'OTHER' | null;
  np: {
    id: string; type: number | null; typeLabel: string | null; amount: number; amountType: number; expiresAt: string | null;
    availableFrom: string | null; closureAt: string | null; closureShop: string | null; shops: string[];
  } | null;
  lastKnown: { state: string; checkedAt: string; closureAt: string | null; expiresAt: string | null } | null;
};

export type RedeemResponse = { reference: string; redeemed: true; redeemedAt: string; amount: number; amountType: number; store: string | null; storeCode: string; ticketNumber: string };

export type Verification = {
  id: string; at: string; reference: string; result: CheckResult; source: string; amount: number | null; npType: number | null;
  expiresAt: string | null; closureAt: string | null; closureShop: string | null; message: string | null; durationMs: number | null;
  user: { id: string; fullName: string }; store: { id: string; name: string } | null;
  redeemedAt?: string | null; ticketNumber?: string | null;
};

export type Anomaly = {
  id: string; subject: string; reference: string | null; kind: AnomalyKind; severity: Severity; status: AnomalyStatus; fingerprint: string;
  detail: string; expected: Record<string, unknown> | null; observed: Record<string, unknown> | null; context: Record<string, unknown> | null;
  firstSeenAt: string; lastSeenAt: string; occurrences: number; resolvedAt: string | null; resolution: string | null;
  store: { id: string; name: string } | null; resolvedBy: { fullName: string } | null;
};

export type SyncHealth = { lastSuccessAt: string | null; lastErrorAt: string | null; lastError: string | null; stale: boolean; thresholdMinutes: number };
export type AnomalySummary = { open: number; high: number; bySeverity: Record<Severity, number>; byKind: Partial<Record<AnomalyKind, number>>; sync: SyncHealth | null };

export type TrackedVoucher = {
  reference: string; npId: string | null; npType: number | null; amount: number | null; state: 'active' | 'used' | 'deactivated' | 'missing';
  closureAt: string | null; closureShop: string | null; expiresAt: string | null; availableShops: string[] | null;
  firstUseAt: string | null; firstUseShop: string | null; initialExpiresAt: string | null;
  firstCheckedAt: string; lastCheckedAt: string; lastValidCheckAt: string | null; lastValidCheckStore: string | null; syncedAt: string | null;
};
export type VoucherEvent = {
  id: string; observedAt: string; source: 'verification' | 'synchronisation' | 'controle'; state: string;
  closureAt: string | null; closureShop: string | null; expiresAt: string | null;
};
export type Redemption = {
  id: string; startedAt: string; finishedAt: string | null; reference: string; storeCode: string; amount: number | null; ticketNumber: string | null;
  status: 'PENDING' | 'DONE' | 'REFUSED' | 'FAILED' | 'UNCERTAIN'; closureAt: string | null; message: string | null;
  store: { id: string; name: string }; user: { fullName: string };
};

export type VoucherSheet = {
  reference: string; tracked: TrackedVoucher | null; events: VoucherEvent[]; verifications: Verification[]; anomalies: Anomaly[]; canDeactivate: boolean;
  redemptions: Redemption[];
};

export type Dashboard = {
  scope: { storeId: string; storeName: string | null } | null;
  today: Partial<Record<CheckResult, number>>;
  validAmountToday: number;
  redeemedToday: { count: number; amount: number };
  daily: { day: string; total: number; valid: number; refused: number }[];
  anomalies: Partial<Record<Severity, number>>;
  recentAnomalies: (Pick<Anomaly, 'id' | 'kind' | 'severity' | 'reference' | 'detail' | 'lastSeenAt' | 'occurrences'> & { store: { name: string } | null })[];
  stores: { storeId: string | null; name: string; total: number; refused: number }[];
  sync: SyncHealth | null;
};

export type AuditEntry = {
  id: string; at: string; userId: string | null; userEmail: string | null; user: { fullName: string } | null;
  action: string; entityType: string | null; entityId: string | null; success: boolean; method: string | null;
  path: string | null; statusCode: number | null; durationMs: number | null; ip: string | null; userAgent: string | null;
  details: Record<string, unknown> | null;
};
export type AlertNotification = {
  id: string; kind: 'anomaly' | 'sync.down' | 'sync.up'; channel: 'email' | 'webhook' | 'none'; subject: string;
  status: 'PENDING' | 'SENT' | 'FAILED' | 'SKIPPED'; attempts: number; lastError: string | null; createdAt: string; sentAt: string | null;
};
export type Page<T> = { items: T[]; total: number; page: number; pageSize: number };

export class ApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

export const SESSION_EXPIRED = 'dvc:session-expired';

export async function api<T>(path: string, options: { method?: string; body?: unknown } = {}): Promise<T> {
  const method = options.method ?? (options.body === undefined ? 'GET' : 'POST');
  let response: Response;
  try {
    response = await fetch(`/api/${path}`, {
      method,
      credentials: 'same-origin',
      headers: {
        Accept: 'application/json',
        ...(method !== 'GET' ? { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' } : {}),
      },
      body: options.body === undefined ? (method !== 'GET' ? '{}' : undefined) : JSON.stringify(options.body),
    });
  } catch {
    throw new ApiError('Serveur injoignable. Vérifiez votre connexion.', 0);
  }
  if (response.status === 401 && !path.startsWith('auth/login')) window.dispatchEvent(new Event(SESSION_EXPIRED));
  if (!response.ok) {
    const error = await response.json().catch(() => ({}));
    const message = Array.isArray(error.message) ? error.message.join(' ') : error.message;
    throw new ApiError(typeof message === 'string' && message ? message : `Erreur HTTP ${response.status}`, response.status);
  }
  if (response.status === 204) return undefined as T;
  return response.json();
}

export function query(params: Record<string, string | number | boolean | undefined | null>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== '') search.set(key, String(value));
  }
  const text = search.toString();
  return text ? `?${text}` : '';
}

export type FinanceBurn = {
  id: string; reference: string; ticketNumber: string | null; closureAt: string | null; amount: number | null; amountType: number | null;
  userId: string; userName: string; storeId: string; storeName: string; storeCode: string;
};
export type FinanceGroup = { id: string; name: string; count: number; amount: number };
export type FinanceSummary = {
  scope: { id: string; name: string; code: string } | null;
  period: { from: string; to: string; days: number };
  previous: { from: string; to: string; amount: number; count: number };
  totals: { amount: number; count: number; average: number };
  variation: number | null;
  daily: { day: string; count: number; amount: number }[];
  byUser: FinanceGroup[];
  byStore: FinanceGroup[];
  otherUnits: number;
  items: FinanceBurn[];
  itemsTotal: number;
  uncertain: FinanceBurn[];
};

export type CensusCounts = { total: number; valid: number; used: number; deactivated: number; expired: number; notYetValid: number };
export type AstenCensus = {
  census: (CensusCounts & { at: string; notYetUnknown?: boolean; byType: (CensusCounts & { npType: number })[] }) | null;
  error: string | null;
  redeemedInApp: number;
  types: number[];
};
