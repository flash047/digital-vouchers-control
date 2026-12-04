-- Type de caisse du magasin : seuls les magasins sans caisse ASTEN (OTHER) brûlent les bons dans l'application.
CREATE TYPE "CheckoutType" AS ENUM ('ASTEN', 'OTHER');
ALTER TABLE "Store" ADD COLUMN "checkoutType" "CheckoutType" NOT NULL DEFAULT 'OTHER';
