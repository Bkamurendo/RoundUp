-- CreateEnum
CREATE TYPE "KycDocumentKind" AS ENUM ('ID_IMAGE', 'SELFIE');

-- CreateEnum
CREATE TYPE "AdminRole" AS ENUM ('OPS', 'COMPLIANCE', 'ADMIN', 'READ_ONLY');

-- AlterTable
ALTER TABLE "kyc_cases" ADD COLUMN     "id_number_hash" TEXT,
ADD COLUMN     "requested_tier" SMALLINT NOT NULL DEFAULT 1,
ADD COLUMN     "reviewed_at" TIMESTAMPTZ;

-- AlterTable
ALTER TABLE "payment_sources" ADD COLUMN     "account_enc" TEXT,
ADD COLUMN     "account_hash" TEXT,
ADD COLUMN     "link_flow_id" TEXT,
ADD COLUMN     "linked_at" TIMESTAMPTZ,
ADD COLUMN     "name_check" TEXT NOT NULL DEFAULT 'UNVERIFIED',
ADD COLUMN     "revoked_at" TIMESTAMPTZ;

-- CreateTable
CREATE TABLE "kyc_documents" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "kind" "KycDocumentKind" NOT NULL,
    "storage_key_enc" TEXT NOT NULL,
    "content_type" TEXT NOT NULL,
    "expires_at" TIMESTAMPTZ NOT NULL,
    "used_at" TIMESTAMPTZ,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "kyc_documents_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "admin_users" (
    "id" UUID NOT NULL,
    "email" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "role" "AdminRole" NOT NULL,
    "token_hash" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "last_used_at" TIMESTAMPTZ,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "admin_users_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "kyc_documents_user_id_idx" ON "kyc_documents"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "admin_users_email_key" ON "admin_users"("email");

-- CreateIndex
CREATE UNIQUE INDEX "admin_users_token_hash_key" ON "admin_users"("token_hash");

-- CreateIndex
CREATE INDEX "kyc_cases_id_number_hash_idx" ON "kyc_cases"("id_number_hash");

-- CreateIndex
CREATE UNIQUE INDEX "kyc_cases_provider_ref_key" ON "kyc_cases"("provider_ref");

-- CreateIndex
CREATE INDEX "payment_sources_account_hash_idx" ON "payment_sources"("account_hash");

-- AddForeignKey
ALTER TABLE "kyc_documents" ADD CONSTRAINT "kyc_documents_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Hand-written checks (CHECK constraints are not managed by Prisma and are not dropped by diffs).
ALTER TABLE "kyc_cases" ADD CONSTRAINT "kyc_cases_requested_tier_check" CHECK ("requested_tier" IN (1, 2));
ALTER TABLE "payment_sources" ADD CONSTRAINT "payment_sources_name_check_check"
  CHECK ("name_check" IN ('MATCHED', 'MISMATCHED', 'UNVERIFIED'));
