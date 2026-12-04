/**
 * Suivi des bons vérifiés, partagé par l'API (à chaque vérification) et le worker (synchronisation) :
 * dernier état connu, historique ASTEN en ajout seul, enregistrement dédupliqué des anomalies et mise en file des alertes.
 */
import { Prisma, PrismaClient } from '@prisma/client';
import { anomalyAlert, enqueueAlert, shouldNotify } from './notify';
import { Np, npAmount, npShops, npUsage, observationFingerprint, parseRposDate } from './rpos/np';
import { AnomalyDraft, DEFAULT_RULES, REOPENABLE, RuleSettings, watchAnomalies } from './rules';

export type Source = 'verification' | 'synchronisation' | 'controle' | 'brulage';

const int = (name: string, fallback: number) => {
  const value = Number(process.env[name]?.trim() || fallback);
  return Number.isFinite(value) && value > 0 ? value : fallback;
};

export function ruleSettings(): RuleSettings {
  return {
    multiStoreHours: int('RULE_MULTI_STORE_HOURS', DEFAULT_RULES.multiStoreHours),
    repeatedThreshold: int('RULE_REPEATED_CHECKS', DEFAULT_RULES.repeatedThreshold),
    unknownBurstThreshold: int('RULE_UNKNOWN_BURST', DEFAULT_RULES.unknownBurstThreshold),
    afterCheckDays: int('RULE_AFTER_CHECK_DAYS', DEFAULT_RULES.afterCheckDays),
  };
}

/**
 * Enregistre une anomalie : une seule alerte ouverte par sujet et par empreinte (index unique partiel) ; les
 * constatations suivantes incrémentent le compteur. Une divergence déjà classée (même empreinte) n'est pas rouverte,
 * sauf pour les faits qui se reproduisent (nouvelle tentative de réutilisation, bon de nouveau réutilisable).
 * Retourne l'identifiant de l'alerte si elle vient d'être créée.
 */
export async function recordAnomaly(db: PrismaClient, draft: AnomalyDraft, now: Date, storeId: string | null): Promise<bigint | null> {
  if (!REOPENABLE.has(draft.kind)) {
    const handled = await db.anomaly.findFirst({
      where: { subject: draft.subject, fingerprint: draft.fingerprint, status: 'RESOLVED' }, select: { id: true },
    });
    if (handled) return null;
  }
  const json = (value: unknown) => value === undefined ? null : JSON.stringify(value);
  const [row] = await db.$queryRaw<{ id: bigint; created: boolean }[]>`
    INSERT INTO "Anomaly" ("subject", "reference", "kind", "severity", "storeId", "fingerprint", "detail", "expected", "observed", "context", "firstSeenAt", "lastSeenAt")
    VALUES (${draft.subject}, ${draft.reference}, ${draft.kind}::"AnomalyKind", ${draft.severity}::"Severity", ${storeId}, ${draft.fingerprint}, ${draft.detail},
            ${json(draft.expected)}::jsonb, ${json(draft.observed)}::jsonb, ${json(draft.context)}::jsonb, ${now}, ${now})
    ON CONFLICT ("subject", "fingerprint") WHERE "status" = 'OPEN'
    DO UPDATE SET "lastSeenAt" = EXCLUDED."lastSeenAt", "occurrences" = "Anomaly"."occurrences" + 1, "detail" = EXCLUDED."detail",
                  "context" = COALESCE(EXCLUDED."context", "Anomaly"."context")
    RETURNING "id", (xmax = 0) AS "created"`;
  if (!row?.created) return null;
  await db.auditLog.create({
    data: {
      action: 'anomaly.detected', entityType: 'Anomaly', entityId: row.id.toString(), success: false,
      details: { kind: draft.kind, severity: draft.severity, reference: draft.reference, detail: draft.detail } as Prisma.InputJsonValue,
    },
  });
  if (shouldNotify(draft.severity)) {
    const [tracked, store] = await Promise.all([
      draft.reference ? db.trackedVoucher.findUnique({ where: { reference: draft.reference }, select: { amount: true } }) : null,
      storeId ? db.store.findUnique({ where: { id: storeId }, select: { name: true } }) : null,
    ]);
    await enqueueAlert(db, anomalyAlert(draft, { amount: tracked?.amount ?? null, storeName: store?.name ?? null, anomalyId: row.id.toString() }));
  }
  return row.id;
}

export type ObserveOptions = {
  source: Source;
  now: Date;
  /** Vérification en magasin (crée le suivi au besoin, met à jour la dernière vérification). */
  check?: { storeId: string | null; storeName: string | null; storeCode?: string | null; valid: boolean };
  settings?: RuleSettings;
};

/**
 * Applique l'état ASTEN d'un bon (np = null : introuvable) : met à jour le suivi, historise tout nouvel état et lève
 * les anomalies de surveillance. Sans vérification, seuls les bons déjà suivis sont traités.
 * Retourne false si rien n'a changé (l'appelant met alors seulement à jour la date de synchronisation, en groupe).
 */
export async function observe(db: PrismaClient, reference: string, np: Np | null, options: ObserveOptions): Promise<boolean> {
  const { now, source, check } = options;
  const tracked = await db.trackedVoucher.findUnique({ where: { reference } });
  if (!tracked && (!check || !np)) return false;
  const usage = np ? npUsage(np, deactivationShopName()) : null;
  const expiresAt = np ? parseRposDate(np.expiration_date) : null;
  const fingerprint = observationFingerprint(usage, expiresAt);

  // Premier passage : l'état observé devient la référence (date de fin, première utilisation).
  const known = {
    reference,
    firstUseAt: tracked?.firstUseAt ?? null,
    firstUseShop: tracked?.firstUseShop ?? null,
    initialExpiresAt: tracked ? tracked.initialExpiresAt : expiresAt,
    lastValidCheckAt: tracked?.lastValidCheckAt ?? null,
    lastValidCheckStore: tracked?.lastValidCheckStore ?? null,
    lastValidCheckShop: tracked?.lastValidCheckShop ?? null,
    // Vérification « utilisable » en cours (ou bon brûlé) : elle devient la dernière vérification de référence.
    ...(check?.valid ? { lastValidCheckAt: now, lastValidCheckStore: check.storeName, lastValidCheckShop: check.storeCode ?? null } : {}),
  };
  const anomalies = watchAnomalies(known, usage ? { usage, expiresAt } : null, options.settings ?? ruleSettings());
  if (tracked && fingerprint === tracked.fingerprint && !anomalies.length && !check) return false;

  const firstUse = !known.firstUseAt && usage?.state === 'used' ? { firstUseAt: usage.at, firstUseShop: usage.shop } : {};
  const state = usage?.state ?? 'missing';
  const npData = np ? {
    npId: np.id, amount: npAmount(np), closureAt: usage?.at ?? null, closureShop: usage?.shop ?? null, expiresAt,
    availableShops: npShops(np) as Prisma.InputJsonValue,
  } : {};
  const checkData = check ? {
    lastCheckedAt: now, lastCheckStoreId: check.storeId,
    ...(check.valid ? { lastValidCheckAt: now, lastValidCheckStore: check.storeName, lastValidCheckStoreId: check.storeId, lastValidCheckShop: check.storeCode ?? null } : {}),
  } : { syncedAt: now };

  await db.trackedVoucher.upsert({
    where: { reference },
    create: {
      reference, state, fingerprint, initialExpiresAt: expiresAt, firstCheckedAt: now, ...npData, ...firstUse, ...checkData,
      npType: np ? Number(typeof np.np_type === 'object' ? np.np_type.value : np.np_type) : null,
    },
    update: {
      state, fingerprint, ...npData, ...firstUse, ...checkData,
      ...(tracked && !tracked.initialExpiresAt && expiresAt ? { initialExpiresAt: expiresAt } : {}),
    },
  });
  if (!tracked || fingerprint !== tracked.fingerprint) {
    await db.voucherEvent.create({
      data: { reference, observedAt: now, source, state, closureAt: usage?.at ?? null, closureShop: usage?.shop ?? null, expiresAt },
    });
  }
  for (const anomaly of anomalies) {
    const storeId = anomaly.kind === 'USED_AFTER_CHECK' ? tracked?.lastValidCheckStoreId ?? null : check?.storeId ?? tracked?.lastCheckStoreId ?? null;
    await recordAnomaly(db, anomaly, now, storeId);
  }
  return true;
}

export const deactivationShopName = () => process.env.ASTEN_DEACTIVATION_SHOP?.trim() || 'LOY';
