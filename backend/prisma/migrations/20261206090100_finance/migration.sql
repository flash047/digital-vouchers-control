-- Type de montant du bon brûlé : seul le montant en FCFA (0) entre dans le chiffre d'affaires.
ALTER TABLE "Redemption" ADD COLUMN "amountType" INTEGER;

-- Une hôtesse et un RAF sont toujours rattachés à un magasin.
ALTER TABLE "User" DROP CONSTRAINT "User_hostess_store";
ALTER TABLE "User" ADD CONSTRAINT "User_store_required" CHECK ("role" NOT IN ('HOSTESS', 'RAF') OR "storeId" IS NOT NULL);

-- Tableau de bord financier : bons brûlés d'un magasin par date de clôture.
CREATE INDEX "Redemption_storeId_status_closureAt_idx" ON "Redemption"("storeId", "status", "closureAt");
