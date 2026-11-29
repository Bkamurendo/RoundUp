-- AlterTable
ALTER TABLE "partner_transaction_events" ADD COLUMN     "occurred_at" TIMESTAMPTZ,
ADD COLUMN     "outcome" TEXT;


-- Lookup of a reversal's original transaction, and of reversals that arrive before their original.
CREATE INDEX "partner_transaction_events_reverses_idx"
  ON "partner_transaction_events" ("partner", ((raw ->> 'reversesEventId')))
  WHERE raw ->> 'reversesEventId' IS NOT NULL;
