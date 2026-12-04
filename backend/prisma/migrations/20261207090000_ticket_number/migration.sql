-- Numéro du ticket de caisse saisi avant de brûler un bon.
ALTER TABLE "Redemption" ADD COLUMN "ticketNumber" TEXT;
CREATE INDEX "Redemption_storeId_ticketNumber_idx" ON "Redemption"("storeId", "ticketNumber");

-- Obligatoire pour tout nouveau brûlage (les brûlages antérieurs, sans ticket, restent valables : NOT VALID).
ALTER TABLE "Redemption" ADD CONSTRAINT "Redemption_ticket_required"
  CHECK ("ticketNumber" IS NOT NULL AND length(btrim("ticketNumber")) > 0) NOT VALID;
