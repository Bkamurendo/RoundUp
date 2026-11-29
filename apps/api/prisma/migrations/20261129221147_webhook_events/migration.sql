-- CreateEnum
CREATE TYPE "WebhookSource" AS ENUM ('WALLET', 'FUND', 'KYC');

-- CreateEnum
CREATE TYPE "WebhookStatus" AS ENUM ('RECEIVED', 'PROCESSED', 'IGNORED', 'FAILED');

-- Ledger accounts: system accounts now use the nil UUID as owner, so (owner_type, owner_id, code)
-- uniqueness is a plain unique index the Prisma schema can express (the hand-written
-- NULLS NOT DISTINCT index is not representable in Prisma and would be dropped by later diffs).
DROP INDEX "ledger_accounts_owner_code_key";
ALTER TABLE "ledger_accounts" DROP CONSTRAINT "ledger_accounts_owner_check";
UPDATE "ledger_accounts" SET "owner_id" = '00000000-0000-0000-0000-000000000000' WHERE "owner_id" IS NULL;
ALTER TABLE "ledger_accounts" ALTER COLUMN "owner_id" SET NOT NULL;
ALTER TABLE "ledger_accounts" ADD CONSTRAINT "ledger_accounts_owner_check"
  CHECK (("owner_type" = 'SYSTEM') = ("owner_id" = '00000000-0000-0000-0000-000000000000'));
CREATE UNIQUE INDEX "ledger_accounts_owner_type_owner_id_code_key"
  ON "ledger_accounts" ("owner_type", "owner_id", "code");

-- CreateTable
CREATE TABLE "webhook_events" (
    "id" UUID NOT NULL,
    "source" "WebhookSource" NOT NULL,
    "provider" TEXT NOT NULL,
    "event_id" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "event" JSONB NOT NULL,
    "status" "WebhookStatus" NOT NULL DEFAULT 'RECEIVED',
    "outcome" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "last_error" TEXT,
    "received_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "processed_at" TIMESTAMPTZ,

    CONSTRAINT "webhook_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "webhook_events_status_received_at_idx" ON "webhook_events"("status", "received_at");

-- CreateIndex
CREATE UNIQUE INDEX "webhook_events_source_provider_event_id_key" ON "webhook_events"("source", "provider", "event_id");
