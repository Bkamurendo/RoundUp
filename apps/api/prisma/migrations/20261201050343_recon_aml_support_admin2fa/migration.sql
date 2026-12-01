-- CreateEnum
CREATE TYPE "MessageAuthor" AS ENUM ('USER', 'ADMIN');

-- CreateEnum
CREATE TYPE "BreakStatus" AS ENUM ('OPEN', 'RESOLVED', 'AUTO_CLEARED');

-- AlterTable
ALTER TABLE "admin_users" ADD COLUMN     "totp_last_step" BIGINT,
ADD COLUMN     "totp_secret_enc" TEXT;

-- AlterTable
ALTER TABLE "aml_alerts" ADD COLUMN     "decided_at" TIMESTAMPTZ,
ADD COLUMN     "decision_reason" TEXT;

-- AlterTable
ALTER TABLE "fund_orders" ADD COLUMN     "confirmed_at" TIMESTAMPTZ;

-- CreateTable
CREATE TABLE "support_ticket_messages" (
    "id" UUID NOT NULL,
    "ticket_id" UUID NOT NULL,
    "author_type" "MessageAuthor" NOT NULL,
    "author_id" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "support_ticket_messages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "reconciliation_reports" (
    "id" UUID NOT NULL,
    "report_date" DATE NOT NULL,
    "scope" TEXT NOT NULL,
    "summary" JSONB NOT NULL DEFAULT '{}',
    "runs" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "reconciliation_reports_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "reconciliation_breaks" (
    "id" UUID NOT NULL,
    "report_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "break_key" TEXT NOT NULL,
    "partner_ref" TEXT,
    "entity_type" TEXT,
    "entity_id" TEXT,
    "expected" JSONB,
    "actual" JSONB,
    "status" "BreakStatus" NOT NULL DEFAULT 'OPEN',
    "resolution" TEXT,
    "resolved_by" TEXT,
    "resolved_at" TIMESTAMPTZ,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "reconciliation_breaks_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "support_ticket_messages_ticket_id_idx" ON "support_ticket_messages"("ticket_id");

-- CreateIndex
CREATE UNIQUE INDEX "reconciliation_reports_report_date_scope_key" ON "reconciliation_reports"("report_date", "scope");

-- CreateIndex
CREATE INDEX "reconciliation_breaks_status_idx" ON "reconciliation_breaks"("status");

-- CreateIndex
CREATE UNIQUE INDEX "reconciliation_breaks_report_id_break_key_key" ON "reconciliation_breaks"("report_id", "break_key");

-- CreateIndex
CREATE INDEX "aml_alerts_user_id_rule_idx" ON "aml_alerts"("user_id", "rule");

-- CreateIndex
CREATE INDEX "support_tickets_user_id_idx" ON "support_tickets"("user_id");

-- AddForeignKey
ALTER TABLE "support_ticket_messages" ADD CONSTRAINT "support_ticket_messages_ticket_id_fkey" FOREIGN KEY ("ticket_id") REFERENCES "support_tickets"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reconciliation_breaks" ADD CONSTRAINT "reconciliation_breaks_report_id_fkey" FOREIGN KEY ("report_id") REFERENCES "reconciliation_reports"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Backfill: confirmed orders get a confirmation time so reconciliation can date them.
UPDATE "fund_orders" SET "confirmed_at" = "updated_at" WHERE "status" = 'CONFIRMED' AND "confirmed_at" IS NULL;
ALTER TABLE "reconciliation_breaks" ADD CONSTRAINT "reconciliation_breaks_resolution_check"
  CHECK ("status" <> 'RESOLVED' OR ("resolution" IS NOT NULL AND "resolved_by" IS NOT NULL));
