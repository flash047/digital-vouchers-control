-- CreateEnum
CREATE TYPE "RedemptionStatus" AS ENUM ('PENDING', 'DONE', 'REFUSED', 'FAILED', 'UNCERTAIN');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "AnomalyKind" ADD VALUE 'NOT_ALLOWED_PRESENTED';
ALTER TYPE "AnomalyKind" ADD VALUE 'REDEEM_REFUSED';
ALTER TYPE "AnomalyKind" ADD VALUE 'REDEEM_UNCONFIRMED';

-- AlterTable
ALTER TABLE "TrackedVoucher" ADD COLUMN     "lastValidCheckShop" TEXT;

-- CreateTable
CREATE TABLE "Redemption" (
    "id" BIGSERIAL NOT NULL,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),
    "userId" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "storeCode" TEXT NOT NULL,
    "reference" TEXT NOT NULL,
    "npId" TEXT,
    "amount" INTEGER,
    "status" "RedemptionStatus" NOT NULL DEFAULT 'PENDING',
    "closureAt" TIMESTAMP(3),
    "message" TEXT,
    "ip" TEXT,

    CONSTRAINT "Redemption_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Redemption_reference_idx" ON "Redemption"("reference");

-- CreateIndex
CREATE INDEX "Redemption_storeId_startedAt_idx" ON "Redemption"("storeId", "startedAt");

-- CreateIndex
CREATE INDEX "Redemption_userId_startedAt_idx" ON "Redemption"("userId", "startedAt");

-- AddForeignKey
ALTER TABLE "Redemption" ADD CONSTRAINT "Redemption_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Redemption" ADD CONSTRAINT "Redemption_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Un seul brûlage en cours ou réussi par bon : deux hôtesses ne peuvent pas brûler le même bon.
CREATE UNIQUE INDEX "Redemption_active_key" ON "Redemption"("reference") WHERE "status" IN ('PENDING', 'DONE');

-- Preuve des brûlages : jamais supprimée ; seul un brûlage « en cours » peut changer d'état, et seulement d'état.
CREATE FUNCTION "redemption_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP <> 'UPDATE' THEN
    RAISE EXCEPTION 'Table % en ajout seul : % interdit', TG_TABLE_NAME, TG_OP;
  END IF;
  IF OLD."status" <> 'PENDING' THEN
    RAISE EXCEPTION 'Brûlage % terminé : il ne peut plus être modifié', OLD."id";
  END IF;
  IF (NEW."userId", NEW."storeId", NEW."storeCode", NEW."reference", NEW."startedAt") IS DISTINCT FROM
     (OLD."userId", OLD."storeId", OLD."storeCode", OLD."reference", OLD."startedAt") THEN
    RAISE EXCEPTION 'Brûlage %: seuls l''état et le résultat peuvent changer', OLD."id";
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "Redemption_guard" BEFORE UPDATE OR DELETE ON "Redemption" FOR EACH ROW EXECUTE FUNCTION "redemption_guard"();
CREATE TRIGGER "Redemption_no_truncate" BEFORE TRUNCATE ON "Redemption" FOR EACH STATEMENT EXECUTE FUNCTION "redemption_guard"();
