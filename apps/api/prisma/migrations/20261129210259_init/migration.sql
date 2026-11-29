-- CreateEnum
CREATE TYPE "UserStatus" AS ENUM ('ACTIVE', 'SUSPENDED', 'CLOSED');

-- CreateEnum
CREATE TYPE "ConsentType" AS ENUM ('TERMS', 'RISK', 'DATA', 'TXN_READ', 'DEBIT_MANDATE');

-- CreateEnum
CREATE TYPE "KycStatus" AS ENUM ('NOT_STARTED', 'SUBMITTED', 'APPROVED', 'REJECTED', 'NEEDS_REVIEW');

-- CreateEnum
CREATE TYPE "SourceType" AS ENUM ('WALLET', 'BANK');

-- CreateEnum
CREATE TYPE "SourceStatus" AS ENUM ('PENDING_CONSENT', 'ACTIVE', 'REVOKED');

-- CreateEnum
CREATE TYPE "RoundUpStatus" AS ENUM ('PENDING', 'SWEPT', 'CANCELLED', 'ROLLED_OVER');

-- CreateEnum
CREATE TYPE "SweepBatchStatus" AS ENUM ('OPEN', 'DEBITING', 'ORDERING', 'ALLOCATED', 'CLOSED');

-- CreateEnum
CREATE TYPE "DebitInstructionStatus" AS ENUM ('PENDING', 'SENT', 'SUCCEEDED', 'FAILED', 'RETRY_SCHEDULED', 'ROLLED_OVER');

-- CreateEnum
CREATE TYPE "FundOrderType" AS ENUM ('SUBSCRIPTION', 'REDEMPTION');

-- CreateEnum
CREATE TYPE "FundOrderStatus" AS ENUM ('CREATED', 'SUBMITTED', 'CONFIRMED', 'REJECTED');

-- CreateEnum
CREATE TYPE "WithdrawalStatus" AS ENUM ('REQUESTED', 'ORDER_SUBMITTED', 'UNITS_REDEEMED', 'PAID', 'FAILED');

-- CreateEnum
CREATE TYPE "NotificationChannel" AS ENUM ('SMS', 'PUSH');

-- CreateEnum
CREATE TYPE "NotificationStatus" AS ENUM ('QUEUED', 'SENT', 'FAILED');

-- CreateEnum
CREATE TYPE "TicketStatus" AS ENUM ('OPEN', 'IN_PROGRESS', 'RESOLVED', 'CLOSED');

-- CreateEnum
CREATE TYPE "AmlAlertStatus" AS ENUM ('OPEN', 'ESCALATED', 'DISMISSED', 'REPORTED');

-- CreateEnum
CREATE TYPE "ActorType" AS ENUM ('USER', 'ADMIN', 'SYSTEM');

-- CreateEnum
CREATE TYPE "LedgerOwnerType" AS ENUM ('USER', 'SYSTEM');

-- CreateEnum
CREATE TYPE "LedgerAsset" AS ENUM ('USD_CENTS', 'FUND_UNITS');

-- CreateEnum
CREATE TYPE "InviteStatus" AS ENUM ('INVITED', 'ACCEPTED', 'EXPIRED', 'REVOKED');

-- CreateTable
CREATE TABLE "users" (
    "id" UUID NOT NULL,
    "phone_enc" TEXT NOT NULL,
    "phone_hash" TEXT NOT NULL,
    "name" TEXT,
    "dob" DATE,
    "status" "UserStatus" NOT NULL DEFAULT 'ACTIVE',
    "kyc_tier" SMALLINT NOT NULL DEFAULT 0,
    "pin_hash" TEXT,
    "pin_failed_attempts" INTEGER NOT NULL DEFAULT 0,
    "pin_locked_at" TIMESTAMPTZ,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "devices" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "device_key" TEXT NOT NULL,
    "label" TEXT,
    "first_seen_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_seen_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "devices_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "refresh_tokens" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "device_id" UUID NOT NULL,
    "family_id" UUID NOT NULL,
    "token_hash" TEXT NOT NULL,
    "expires_at" TIMESTAMPTZ NOT NULL,
    "rotated_at" TIMESTAMPTZ,
    "revoked_at" TIMESTAMPTZ,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "refresh_tokens_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "consents" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "type" "ConsentType" NOT NULL,
    "version" TEXT NOT NULL,
    "partner_ref" TEXT,
    "granted_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revoked_at" TIMESTAMPTZ,

    CONSTRAINT "consents_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "kyc_cases" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "status" "KycStatus" NOT NULL DEFAULT 'NOT_STARTED',
    "provider_ref" TEXT,
    "id_number_enc" TEXT,
    "id_image_ref_enc" TEXT,
    "selfie_ref_enc" TEXT,
    "result_reason" TEXT,
    "reviewed_by" TEXT,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "kyc_cases_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payment_sources" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "type" "SourceType" NOT NULL,
    "provider" TEXT NOT NULL,
    "partner_ref" TEXT,
    "masked_account" TEXT NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'USD',
    "consent_id" UUID,
    "mandate_id" UUID,
    "status" "SourceStatus" NOT NULL DEFAULT 'PENDING_CONSENT',
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "payment_sources_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "roundup_settings" (
    "user_id" UUID NOT NULL,
    "multiplier" SMALLINT NOT NULL DEFAULT 1,
    "weekly_cap_cents" BIGINT NOT NULL DEFAULT 2000,
    "topup_cents" BIGINT NOT NULL DEFAULT 0,
    "paused" BOOLEAN NOT NULL DEFAULT false,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "roundup_settings_pkey" PRIMARY KEY ("user_id")
);

-- CreateTable
CREATE TABLE "partner_transaction_events" (
    "id" UUID NOT NULL,
    "partner" TEXT NOT NULL,
    "partner_event_id" TEXT NOT NULL,
    "source_id" UUID,
    "raw" JSONB NOT NULL,
    "received_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "processed_at" TIMESTAMPTZ,

    CONSTRAINT "partner_transaction_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "roundups" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "source_id" UUID NOT NULL,
    "txn_event_id" UUID NOT NULL,
    "txn_amount_cents" BIGINT NOT NULL,
    "roundup_cents" BIGINT NOT NULL,
    "multiplier" SMALLINT NOT NULL,
    "week_key" TEXT NOT NULL,
    "status" "RoundUpStatus" NOT NULL DEFAULT 'PENDING',
    "sweep_batch_id" UUID,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "roundups_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sweep_batches" (
    "id" UUID NOT NULL,
    "week_key" TEXT NOT NULL,
    "status" "SweepBatchStatus" NOT NULL DEFAULT 'OPEN',
    "scheduled_for" TIMESTAMPTZ NOT NULL,
    "totals" JSONB NOT NULL DEFAULT '{}',
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "sweep_batches_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "debit_instructions" (
    "id" UUID NOT NULL,
    "batch_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "source_id" UUID NOT NULL,
    "amount_cents" BIGINT NOT NULL,
    "roundup_portion_cents" BIGINT NOT NULL,
    "idempotency_key" TEXT NOT NULL,
    "status" "DebitInstructionStatus" NOT NULL DEFAULT 'PENDING',
    "partner_ref" TEXT,
    "failure_reason" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "retry_at" TIMESTAMPTZ,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "debit_instructions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "funds" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "manager" TEXT NOT NULL,
    "licence_no" TEXT NOT NULL,
    "custodian" TEXT NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'USD',
    "active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "funds_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "fund_prices" (
    "fund_id" UUID NOT NULL,
    "price_date" DATE NOT NULL,
    "price_per_unit" DECIMAL(24,8) NOT NULL,
    "source" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "fund_prices_pkey" PRIMARY KEY ("fund_id","price_date")
);

-- CreateTable
CREATE TABLE "fund_orders" (
    "id" UUID NOT NULL,
    "fund_id" UUID NOT NULL,
    "sweep_batch_id" UUID,
    "type" "FundOrderType" NOT NULL,
    "amount_cents" BIGINT NOT NULL,
    "units" DECIMAL(24,6),
    "price" DECIMAL(24,8),
    "status" "FundOrderStatus" NOT NULL DEFAULT 'CREATED',
    "partner_ref" TEXT,
    "idempotency_key" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "fund_orders_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "unit_allocations" (
    "id" UUID NOT NULL,
    "fund_order_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "amount_cents" BIGINT NOT NULL,
    "units" DECIMAL(24,6) NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "unit_allocations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "withdrawals" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "destination_source_id" UUID NOT NULL,
    "amount_cents" BIGINT NOT NULL,
    "units" DECIMAL(24,6),
    "status" "WithdrawalStatus" NOT NULL DEFAULT 'REQUESTED',
    "fund_order_id" UUID,
    "idempotency_key" TEXT NOT NULL,
    "failure_reason" TEXT,
    "paid_at" TIMESTAMPTZ,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "withdrawals_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ledger_accounts" (
    "id" UUID NOT NULL,
    "owner_type" "LedgerOwnerType" NOT NULL,
    "owner_id" UUID,
    "code" TEXT NOT NULL,
    "asset" "LedgerAsset" NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ledger_accounts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "journal_entries" (
    "id" UUID NOT NULL,
    "journal_id" UUID NOT NULL,
    "account_id" UUID NOT NULL,
    "amount" BIGINT NOT NULL,
    "asset" "LedgerAsset" NOT NULL,
    "ref_type" TEXT NOT NULL,
    "ref_id" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "journal_entries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "goals" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "target_cents" BIGINT NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "goals_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notifications" (
    "id" UUID NOT NULL,
    "user_id" UUID,
    "channel" "NotificationChannel" NOT NULL,
    "template" TEXT NOT NULL,
    "status" "NotificationStatus" NOT NULL DEFAULT 'QUEUED',
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "sent_at" TIMESTAMPTZ,

    CONSTRAINT "notifications_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "support_tickets" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "category" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "status" "TicketStatus" NOT NULL DEFAULT 'OPEN',
    "opened_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "first_response_at" TIMESTAMPTZ,
    "resolved_at" TIMESTAMPTZ,

    CONSTRAINT "support_tickets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "aml_alerts" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "rule" TEXT NOT NULL,
    "details" JSONB NOT NULL,
    "status" "AmlAlertStatus" NOT NULL DEFAULT 'OPEN',
    "reviewed_by" TEXT,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "aml_alerts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "audit_logs" (
    "id" BIGSERIAL NOT NULL,
    "actor_type" "ActorType" NOT NULL,
    "actor_id" TEXT,
    "action" TEXT NOT NULL,
    "entity" TEXT NOT NULL,
    "entity_id" TEXT,
    "before" JSONB,
    "after" JSONB,
    "ip" TEXT,
    "at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "audit_logs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "employers" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "employers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "employer_admins" (
    "id" UUID NOT NULL,
    "employer_id" UUID NOT NULL,
    "email" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "employer_admins_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "employer_invites" (
    "id" UUID NOT NULL,
    "employer_id" UUID NOT NULL,
    "invite_code" TEXT NOT NULL,
    "phone_hash" TEXT NOT NULL,
    "status" "InviteStatus" NOT NULL DEFAULT 'INVITED',
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "accepted_at" TIMESTAMPTZ,

    CONSTRAINT "employer_invites_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "users_phone_hash_key" ON "users"("phone_hash");

-- CreateIndex
CREATE UNIQUE INDEX "devices_user_id_device_key_key" ON "devices"("user_id", "device_key");

-- CreateIndex
CREATE UNIQUE INDEX "refresh_tokens_token_hash_key" ON "refresh_tokens"("token_hash");

-- CreateIndex
CREATE INDEX "refresh_tokens_family_id_idx" ON "refresh_tokens"("family_id");

-- CreateIndex
CREATE INDEX "consents_user_id_type_idx" ON "consents"("user_id", "type");

-- CreateIndex
CREATE INDEX "kyc_cases_user_id_idx" ON "kyc_cases"("user_id");

-- CreateIndex
CREATE INDEX "kyc_cases_status_idx" ON "kyc_cases"("status");

-- CreateIndex
CREATE INDEX "payment_sources_user_id_status_idx" ON "payment_sources"("user_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "payment_sources_provider_partner_ref_key" ON "payment_sources"("provider", "partner_ref");

-- CreateIndex
CREATE UNIQUE INDEX "partner_transaction_events_partner_partner_event_id_key" ON "partner_transaction_events"("partner", "partner_event_id");

-- CreateIndex
CREATE UNIQUE INDEX "roundups_txn_event_id_key" ON "roundups"("txn_event_id");

-- CreateIndex
CREATE INDEX "roundups_user_id_status_idx" ON "roundups"("user_id", "status");

-- CreateIndex
CREATE INDEX "roundups_user_id_week_key_idx" ON "roundups"("user_id", "week_key");

-- CreateIndex
CREATE UNIQUE INDEX "sweep_batches_week_key_key" ON "sweep_batches"("week_key");

-- CreateIndex
CREATE UNIQUE INDEX "debit_instructions_idempotency_key_key" ON "debit_instructions"("idempotency_key");

-- CreateIndex
CREATE INDEX "debit_instructions_batch_id_status_idx" ON "debit_instructions"("batch_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "debit_instructions_batch_id_user_id_key" ON "debit_instructions"("batch_id", "user_id");

-- CreateIndex
CREATE UNIQUE INDEX "fund_orders_idempotency_key_key" ON "fund_orders"("idempotency_key");

-- CreateIndex
CREATE UNIQUE INDEX "unit_allocations_fund_order_id_user_id_key" ON "unit_allocations"("fund_order_id", "user_id");

-- CreateIndex
CREATE UNIQUE INDEX "withdrawals_fund_order_id_key" ON "withdrawals"("fund_order_id");

-- CreateIndex
CREATE UNIQUE INDEX "withdrawals_idempotency_key_key" ON "withdrawals"("idempotency_key");

-- CreateIndex
CREATE INDEX "withdrawals_user_id_status_idx" ON "withdrawals"("user_id", "status");

-- CreateIndex
CREATE INDEX "journal_entries_journal_id_idx" ON "journal_entries"("journal_id");

-- CreateIndex
CREATE INDEX "journal_entries_account_id_idx" ON "journal_entries"("account_id");

-- CreateIndex
CREATE INDEX "journal_entries_ref_type_ref_id_idx" ON "journal_entries"("ref_type", "ref_id");

-- CreateIndex
CREATE INDEX "goals_user_id_idx" ON "goals"("user_id");

-- CreateIndex
CREATE INDEX "notifications_user_id_idx" ON "notifications"("user_id");

-- CreateIndex
CREATE INDEX "support_tickets_status_idx" ON "support_tickets"("status");

-- CreateIndex
CREATE INDEX "aml_alerts_status_idx" ON "aml_alerts"("status");

-- CreateIndex
CREATE INDEX "audit_logs_entity_entity_id_idx" ON "audit_logs"("entity", "entity_id");

-- CreateIndex
CREATE INDEX "audit_logs_actor_type_actor_id_idx" ON "audit_logs"("actor_type", "actor_id");

-- CreateIndex
CREATE INDEX "audit_logs_at_idx" ON "audit_logs"("at");

-- CreateIndex
CREATE UNIQUE INDEX "employer_admins_email_key" ON "employer_admins"("email");

-- CreateIndex
CREATE UNIQUE INDEX "employer_invites_invite_code_key" ON "employer_invites"("invite_code");

-- CreateIndex
CREATE UNIQUE INDEX "employer_invites_employer_id_phone_hash_key" ON "employer_invites"("employer_id", "phone_hash");

-- AddForeignKey
ALTER TABLE "devices" ADD CONSTRAINT "devices_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "refresh_tokens" ADD CONSTRAINT "refresh_tokens_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "refresh_tokens" ADD CONSTRAINT "refresh_tokens_device_id_fkey" FOREIGN KEY ("device_id") REFERENCES "devices"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "consents" ADD CONSTRAINT "consents_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "kyc_cases" ADD CONSTRAINT "kyc_cases_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_sources" ADD CONSTRAINT "payment_sources_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_sources" ADD CONSTRAINT "payment_sources_consent_id_fkey" FOREIGN KEY ("consent_id") REFERENCES "consents"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_sources" ADD CONSTRAINT "payment_sources_mandate_id_fkey" FOREIGN KEY ("mandate_id") REFERENCES "consents"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "roundup_settings" ADD CONSTRAINT "roundup_settings_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "partner_transaction_events" ADD CONSTRAINT "partner_transaction_events_source_id_fkey" FOREIGN KEY ("source_id") REFERENCES "payment_sources"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "roundups" ADD CONSTRAINT "roundups_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "roundups" ADD CONSTRAINT "roundups_source_id_fkey" FOREIGN KEY ("source_id") REFERENCES "payment_sources"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "roundups" ADD CONSTRAINT "roundups_txn_event_id_fkey" FOREIGN KEY ("txn_event_id") REFERENCES "partner_transaction_events"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "roundups" ADD CONSTRAINT "roundups_sweep_batch_id_fkey" FOREIGN KEY ("sweep_batch_id") REFERENCES "sweep_batches"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "debit_instructions" ADD CONSTRAINT "debit_instructions_batch_id_fkey" FOREIGN KEY ("batch_id") REFERENCES "sweep_batches"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "debit_instructions" ADD CONSTRAINT "debit_instructions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "debit_instructions" ADD CONSTRAINT "debit_instructions_source_id_fkey" FOREIGN KEY ("source_id") REFERENCES "payment_sources"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fund_prices" ADD CONSTRAINT "fund_prices_fund_id_fkey" FOREIGN KEY ("fund_id") REFERENCES "funds"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fund_orders" ADD CONSTRAINT "fund_orders_fund_id_fkey" FOREIGN KEY ("fund_id") REFERENCES "funds"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fund_orders" ADD CONSTRAINT "fund_orders_sweep_batch_id_fkey" FOREIGN KEY ("sweep_batch_id") REFERENCES "sweep_batches"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "unit_allocations" ADD CONSTRAINT "unit_allocations_fund_order_id_fkey" FOREIGN KEY ("fund_order_id") REFERENCES "fund_orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "unit_allocations" ADD CONSTRAINT "unit_allocations_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "withdrawals" ADD CONSTRAINT "withdrawals_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "withdrawals" ADD CONSTRAINT "withdrawals_destination_source_id_fkey" FOREIGN KEY ("destination_source_id") REFERENCES "payment_sources"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "withdrawals" ADD CONSTRAINT "withdrawals_fund_order_id_fkey" FOREIGN KEY ("fund_order_id") REFERENCES "fund_orders"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "journal_entries" ADD CONSTRAINT "journal_entries_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "ledger_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "goals" ADD CONSTRAINT "goals_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "support_tickets" ADD CONSTRAINT "support_tickets_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "aml_alerts" ADD CONSTRAINT "aml_alerts_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "employer_admins" ADD CONSTRAINT "employer_admins_employer_id_fkey" FOREIGN KEY ("employer_id") REFERENCES "employers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "employer_invites" ADD CONSTRAINT "employer_invites_employer_id_fkey" FOREIGN KEY ("employer_id") REFERENCES "employers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ============================================================================
-- Hand-written constraints (not expressible in Prisma schema)
-- ============================================================================

-- One ledger account per (owner_type, owner_id, code); system accounts have NULL owner_id.
CREATE UNIQUE INDEX "ledger_accounts_owner_code_key"
  ON "ledger_accounts" ("owner_type", "owner_id", "code") NULLS NOT DISTINCT;

-- Owner type must agree with owner_id presence.
ALTER TABLE "ledger_accounts" ADD CONSTRAINT "ledger_accounts_owner_check"
  CHECK (("owner_type" = 'SYSTEM' AND "owner_id" IS NULL) OR ("owner_type" = 'USER' AND "owner_id" IS NOT NULL));

-- Journal entries are non-zero and their asset matches the account's asset.
ALTER TABLE "journal_entries" ADD CONSTRAINT "journal_entries_amount_nonzero" CHECK ("amount" <> 0);

CREATE FUNCTION journal_entry_asset_matches() RETURNS trigger AS $$
BEGIN
  IF NEW.asset <> (SELECT asset FROM ledger_accounts WHERE id = NEW.account_id) THEN
    RAISE EXCEPTION 'journal entry asset % does not match account asset', NEW.asset;
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;

CREATE TRIGGER journal_entries_asset_matches
  BEFORE INSERT ON "journal_entries"
  FOR EACH ROW EXECUTE FUNCTION journal_entry_asset_matches();

-- Double-entry invariant: at COMMIT, every journal sums to zero per asset.
CREATE FUNCTION journal_must_balance() RETURNS trigger AS $$
DECLARE
  unbalanced RECORD;
BEGIN
  SELECT asset, SUM(amount) AS total INTO unbalanced
    FROM journal_entries
   WHERE journal_id = NEW.journal_id
   GROUP BY asset
  HAVING SUM(amount) <> 0
   LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'journal % is unbalanced: % sums to %', NEW.journal_id, unbalanced.asset, unbalanced.total;
  END IF;
  RETURN NULL;
END $$ LANGUAGE plpgsql;

CREATE CONSTRAINT TRIGGER journal_entries_balanced
  AFTER INSERT ON "journal_entries"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION journal_must_balance();

-- Ledger and audit log are append-only.
CREATE FUNCTION reject_mutation() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION '% is append-only: % not allowed', TG_TABLE_NAME, TG_OP;
END $$ LANGUAGE plpgsql;

CREATE TRIGGER journal_entries_append_only
  BEFORE UPDATE OR DELETE ON "journal_entries"
  FOR EACH ROW EXECUTE FUNCTION reject_mutation();

CREATE TRIGGER audit_logs_append_only
  BEFORE UPDATE OR DELETE ON "audit_logs"
  FOR EACH ROW EXECUTE FUNCTION reject_mutation();

-- Value sanity checks.
ALTER TABLE "users" ADD CONSTRAINT "users_kyc_tier_check" CHECK ("kyc_tier" BETWEEN 0 AND 2);
ALTER TABLE "roundup_settings" ADD CONSTRAINT "roundup_settings_multiplier_check" CHECK ("multiplier" >= 1);
ALTER TABLE "roundup_settings" ADD CONSTRAINT "roundup_settings_amounts_check" CHECK ("weekly_cap_cents" >= 0 AND "topup_cents" >= 0);
ALTER TABLE "roundups" ADD CONSTRAINT "roundups_amounts_check" CHECK ("txn_amount_cents" > 0 AND "roundup_cents" > 0);
ALTER TABLE "debit_instructions" ADD CONSTRAINT "debit_instructions_amount_check" CHECK ("amount_cents" > 0 AND "roundup_portion_cents" BETWEEN 0 AND "amount_cents");
ALTER TABLE "fund_orders" ADD CONSTRAINT "fund_orders_amount_check" CHECK ("amount_cents" >= 0);
ALTER TABLE "unit_allocations" ADD CONSTRAINT "unit_allocations_check" CHECK ("amount_cents" > 0 AND "units" >= 0);
ALTER TABLE "withdrawals" ADD CONSTRAINT "withdrawals_amount_check" CHECK ("amount_cents" > 0);
ALTER TABLE "fund_prices" ADD CONSTRAINT "fund_prices_positive_check" CHECK ("price_per_unit" > 0);
