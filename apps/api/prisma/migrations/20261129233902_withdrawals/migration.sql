-- AlterTable
ALTER TABLE "withdrawals" ADD COLUMN     "payout_cents" BIGINT,
ADD COLUMN     "requested_all" BOOLEAN NOT NULL DEFAULT false;


ALTER TABLE "withdrawals" ADD CONSTRAINT "withdrawals_payout_check" CHECK ("payout_cents" IS NULL OR "payout_cents" >= 0);
