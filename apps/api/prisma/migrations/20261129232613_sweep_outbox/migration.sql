-- CreateEnum
CREATE TYPE "OutboxStatus" AS ENUM ('PENDING', 'SENT', 'FAILED');

-- AlterTable
ALTER TABLE "debit_instructions" ADD COLUMN     "fund_order_id" UUID;

-- AlterTable
ALTER TABLE "roundups" ADD COLUMN     "debit_instruction_id" UUID;

-- CreateTable
CREATE TABLE "outbox_messages" (
    "id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "ref_id" UUID NOT NULL,
    "payload" JSONB NOT NULL DEFAULT '{}',
    "status" "OutboxStatus" NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "next_attempt_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_error" TEXT,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "sent_at" TIMESTAMPTZ,

    CONSTRAINT "outbox_messages_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "outbox_messages_status_next_attempt_at_idx" ON "outbox_messages"("status", "next_attempt_at");

-- CreateIndex
CREATE INDEX "debit_instructions_fund_order_id_idx" ON "debit_instructions"("fund_order_id");

-- CreateIndex
CREATE INDEX "roundups_debit_instruction_id_idx" ON "roundups"("debit_instruction_id");

-- AddForeignKey
ALTER TABLE "roundups" ADD CONSTRAINT "roundups_debit_instruction_id_fkey" FOREIGN KEY ("debit_instruction_id") REFERENCES "debit_instructions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "debit_instructions" ADD CONSTRAINT "debit_instructions_fund_order_id_fkey" FOREIGN KEY ("fund_order_id") REFERENCES "fund_orders"("id") ON DELETE SET NULL ON UPDATE CASCADE;

