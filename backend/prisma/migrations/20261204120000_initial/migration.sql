-- CreateEnum
CREATE TYPE "Role" AS ENUM ('ADMIN', 'SUPERVISOR', 'HOSTESS');

-- CreateEnum
CREATE TYPE "CheckResult" AS ENUM ('VALID', 'USED', 'DEACTIVATED', 'EXPIRED', 'NOT_YET_VALID', 'NOT_ALLOWED_HERE', 'UNKNOWN', 'AMBIGUOUS', 'UNAVAILABLE');

-- CreateEnum
CREATE TYPE "AnomalyKind" AS ENUM ('REUSE_ATTEMPT', 'BLOCKED_PRESENTED', 'MULTI_STORE_CHECK', 'REPEATED_CHECK', 'UNKNOWN_BURST', 'DUPLICATE_REFERENCE', 'USED_AFTER_CHECK', 'USED_NP_REOPENED', 'USED_NP_CHANGED', 'EXPIRY_CHANGED', 'USED_AFTER_EXPIRY');

-- CreateEnum
CREATE TYPE "Severity" AS ENUM ('HIGH', 'MEDIUM', 'LOW');

-- CreateEnum
CREATE TYPE "AnomalyStatus" AS ENUM ('OPEN', 'RESOLVED');

-- CreateEnum
CREATE TYPE "NotificationStatus" AS ENUM ('PENDING', 'SENT', 'FAILED', 'SKIPPED');

-- CreateTable
CREATE TABLE "Store" (
    "id" TEXT NOT NULL,
    "code" TEXT,
    "name" TEXT NOT NULL,
    "city" TEXT,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Store_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "User" (
    "id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "fullName" TEXT NOT NULL,
    "role" "Role" NOT NULL,
    "passwordHash" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "mustChangePassword" BOOLEAN NOT NULL DEFAULT false,
    "failedLogins" INTEGER NOT NULL DEFAULT 0,
    "lockedUntil" TIMESTAMP(3),
    "lastLoginAt" TIMESTAMP(3),
    "storeId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "User_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Session" (
    "id" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "ip" TEXT,
    "userAgent" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Session_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AuditLog" (
    "id" BIGSERIAL NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "userId" TEXT,
    "userEmail" TEXT,
    "action" TEXT NOT NULL,
    "entityType" TEXT,
    "entityId" TEXT,
    "success" BOOLEAN NOT NULL DEFAULT true,
    "method" TEXT,
    "path" TEXT,
    "statusCode" INTEGER,
    "durationMs" INTEGER,
    "ip" TEXT,
    "userAgent" TEXT,
    "details" JSONB,

    CONSTRAINT "AuditLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Verification" (
    "id" BIGSERIAL NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "userId" TEXT NOT NULL,
    "storeId" TEXT,
    "reference" TEXT NOT NULL,
    "result" "CheckResult" NOT NULL,
    "source" TEXT NOT NULL,
    "npId" TEXT,
    "npType" INTEGER,
    "amount" INTEGER,
    "amountType" INTEGER,
    "expiresAt" TIMESTAMP(3),
    "availableFrom" TIMESTAMP(3),
    "closureAt" TIMESTAMP(3),
    "closureShop" TEXT,
    "availableShops" JSONB,
    "message" TEXT,
    "durationMs" INTEGER,
    "ip" TEXT,

    CONSTRAINT "Verification_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TrackedVoucher" (
    "reference" TEXT NOT NULL,
    "npId" TEXT,
    "npType" INTEGER,
    "amount" INTEGER,
    "state" TEXT NOT NULL,
    "closureAt" TIMESTAMP(3),
    "closureShop" TEXT,
    "expiresAt" TIMESTAMP(3),
    "availableShops" JSONB,
    "firstUseAt" TIMESTAMP(3),
    "firstUseShop" TEXT,
    "initialExpiresAt" TIMESTAMP(3),
    "fingerprint" TEXT,
    "firstCheckedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastCheckedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastCheckStoreId" TEXT,
    "lastValidCheckAt" TIMESTAMP(3),
    "lastValidCheckStore" TEXT,
    "lastValidCheckStoreId" TEXT,
    "syncedAt" TIMESTAMP(3),

    CONSTRAINT "TrackedVoucher_pkey" PRIMARY KEY ("reference")
);

-- CreateTable
CREATE TABLE "VoucherEvent" (
    "id" BIGSERIAL NOT NULL,
    "reference" TEXT NOT NULL,
    "observedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "source" TEXT NOT NULL,
    "state" TEXT NOT NULL,
    "closureAt" TIMESTAMP(3),
    "closureShop" TEXT,
    "expiresAt" TIMESTAMP(3),

    CONSTRAINT "VoucherEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Anomaly" (
    "id" BIGSERIAL NOT NULL,
    "subject" TEXT NOT NULL,
    "reference" TEXT,
    "kind" "AnomalyKind" NOT NULL,
    "severity" "Severity" NOT NULL,
    "status" "AnomalyStatus" NOT NULL DEFAULT 'OPEN',
    "storeId" TEXT,
    "fingerprint" TEXT NOT NULL,
    "detail" TEXT NOT NULL,
    "expected" JSONB,
    "observed" JSONB,
    "context" JSONB,
    "firstSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "occurrences" INTEGER NOT NULL DEFAULT 1,
    "resolvedAt" TIMESTAMP(3),
    "resolvedById" TEXT,
    "resolution" TEXT,

    CONSTRAINT "Anomaly_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Notification" (
    "id" BIGSERIAL NOT NULL,
    "kind" TEXT NOT NULL,
    "channel" TEXT NOT NULL,
    "subject" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "status" "NotificationStatus" NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextAttempt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "sentAt" TIMESTAMP(3),

    CONSTRAINT "Notification_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SyncState" (
    "key" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SyncState_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "AstenObject" (
    "id" TEXT NOT NULL,
    "resource" TEXT NOT NULL,
    "reference" TEXT,
    "data" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AstenObject_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AstenFault" (
    "reference" TEXT NOT NULL,

    CONSTRAINT "AstenFault_pkey" PRIMARY KEY ("reference")
);

-- CreateIndex
CREATE UNIQUE INDEX "Store_code_key" ON "Store"("code");

-- CreateIndex
CREATE UNIQUE INDEX "Store_name_key" ON "Store"("name");

-- CreateIndex
CREATE UNIQUE INDEX "User_email_key" ON "User"("email");

-- CreateIndex
CREATE UNIQUE INDEX "Session_tokenHash_key" ON "Session"("tokenHash");

-- CreateIndex
CREATE INDEX "Session_userId_idx" ON "Session"("userId");

-- CreateIndex
CREATE INDEX "Session_expiresAt_idx" ON "Session"("expiresAt");

-- CreateIndex
CREATE INDEX "AuditLog_at_idx" ON "AuditLog"("at");

-- CreateIndex
CREATE INDEX "AuditLog_userId_at_idx" ON "AuditLog"("userId", "at");

-- CreateIndex
CREATE INDEX "AuditLog_action_at_idx" ON "AuditLog"("action", "at");

-- CreateIndex
CREATE INDEX "AuditLog_entityType_entityId_idx" ON "AuditLog"("entityType", "entityId");

-- CreateIndex
CREATE INDEX "Verification_reference_at_idx" ON "Verification"("reference", "at");

-- CreateIndex
CREATE INDEX "Verification_storeId_at_idx" ON "Verification"("storeId", "at");

-- CreateIndex
CREATE INDEX "Verification_userId_at_idx" ON "Verification"("userId", "at");

-- CreateIndex
CREATE INDEX "Verification_at_idx" ON "Verification"("at");

-- CreateIndex
CREATE INDEX "Verification_result_at_idx" ON "Verification"("result", "at");

-- CreateIndex
CREATE INDEX "TrackedVoucher_lastCheckedAt_idx" ON "TrackedVoucher"("lastCheckedAt");

-- CreateIndex
CREATE INDEX "TrackedVoucher_syncedAt_idx" ON "TrackedVoucher"("syncedAt");

-- CreateIndex
CREATE INDEX "VoucherEvent_reference_observedAt_idx" ON "VoucherEvent"("reference", "observedAt");

-- CreateIndex
CREATE INDEX "Anomaly_status_firstSeenAt_idx" ON "Anomaly"("status", "firstSeenAt");

-- CreateIndex
CREATE INDEX "Anomaly_reference_idx" ON "Anomaly"("reference");

-- CreateIndex
CREATE INDEX "Anomaly_storeId_status_idx" ON "Anomaly"("storeId", "status");

-- CreateIndex
CREATE INDEX "Notification_status_nextAttempt_idx" ON "Notification"("status", "nextAttempt");

-- CreateIndex
CREATE INDEX "AstenObject_resource_reference_idx" ON "AstenObject"("resource", "reference");

-- AddForeignKey
ALTER TABLE "User" ADD CONSTRAINT "User_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Session" ADD CONSTRAINT "Session_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuditLog" ADD CONSTRAINT "AuditLog_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Verification" ADD CONSTRAINT "Verification_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Verification" ADD CONSTRAINT "Verification_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VoucherEvent" ADD CONSTRAINT "VoucherEvent_reference_fkey" FOREIGN KEY ("reference") REFERENCES "TrackedVoucher"("reference") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Anomaly" ADD CONSTRAINT "Anomaly_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Anomaly" ADD CONSTRAINT "Anomaly_resolvedById_fkey" FOREIGN KEY ("resolvedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- ---------------------------------------------------------------------------
-- Protections en base (ne dépendent pas du code de l'application)
-- ---------------------------------------------------------------------------

-- Une seule alerte ouverte par sujet et par état observé.
CREATE UNIQUE INDEX "Anomaly_open_key" ON "Anomaly"("subject", "fingerprint") WHERE "status" = 'OPEN';

-- Tables en ajout seul : journal d'activité, vérifications (preuve du contrôle), historique ASTEN des bons.
CREATE FUNCTION "append_only"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'La table % est en ajout seul (% interdit).', TG_TABLE_NAME, TG_OP USING ERRCODE = 'check_violation';
END;
$$;

CREATE TRIGGER "AuditLog_append_only" BEFORE UPDATE OR DELETE ON "AuditLog" FOR EACH ROW EXECUTE FUNCTION "append_only"();
CREATE TRIGGER "AuditLog_no_truncate" BEFORE TRUNCATE ON "AuditLog" FOR EACH STATEMENT EXECUTE FUNCTION "append_only"();
CREATE TRIGGER "Verification_append_only" BEFORE UPDATE OR DELETE ON "Verification" FOR EACH ROW EXECUTE FUNCTION "append_only"();
CREATE TRIGGER "Verification_no_truncate" BEFORE TRUNCATE ON "Verification" FOR EACH STATEMENT EXECUTE FUNCTION "append_only"();
CREATE TRIGGER "VoucherEvent_append_only" BEFORE UPDATE OR DELETE ON "VoucherEvent" FOR EACH ROW EXECUTE FUNCTION "append_only"();
CREATE TRIGGER "VoucherEvent_no_truncate" BEFORE TRUNCATE ON "VoucherEvent" FOR EACH STATEMENT EXECUTE FUNCTION "append_only"();

-- La première utilisation constatée d'un bon ne change plus jamais : c'est la référence de détection des réutilisations.
CREATE FUNCTION "first_use_immutable"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD."firstUseAt" IS NOT NULL AND (NEW."firstUseAt" IS DISTINCT FROM OLD."firstUseAt" OR NEW."firstUseShop" IS DISTINCT FROM OLD."firstUseShop") THEN
    RAISE EXCEPTION 'Bon % : la première utilisation constatée est immuable', OLD."reference" USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "TrackedVoucher_first_use_immutable" BEFORE UPDATE OF "firstUseAt", "firstUseShop" ON "TrackedVoucher"
  FOR EACH ROW EXECUTE FUNCTION "first_use_immutable"();

-- Une hôtesse est toujours rattachée à un magasin.
ALTER TABLE "User" ADD CONSTRAINT "User_hostess_store" CHECK ("role" <> 'HOSTESS' OR "storeId" IS NOT NULL);
