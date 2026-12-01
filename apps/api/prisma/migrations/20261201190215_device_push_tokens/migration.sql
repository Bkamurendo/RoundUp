-- AlterTable
ALTER TABLE "devices" ADD COLUMN     "push_token_enc" TEXT,
ADD COLUMN     "push_token_hash" TEXT,
ADD COLUMN     "push_updated_at" TIMESTAMPTZ;

-- CreateIndex
CREATE INDEX "devices_push_token_hash_idx" ON "devices"("push_token_hash");

