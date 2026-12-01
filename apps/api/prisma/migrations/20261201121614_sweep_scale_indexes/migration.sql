-- CreateIndex
CREATE INDEX "debit_instructions_user_id_created_at_idx" ON "debit_instructions"("user_id", "created_at");

-- CreateIndex
CREATE INDEX "debit_instructions_partner_ref_idx" ON "debit_instructions"("partner_ref");

-- CreateIndex
CREATE INDEX "fund_orders_fund_id_partner_ref_idx" ON "fund_orders"("fund_id", "partner_ref");

-- CreateIndex
CREATE INDEX "refresh_tokens_user_id_idx" ON "refresh_tokens"("user_id");

-- CreateIndex
CREATE INDEX "unit_allocations_user_id_idx" ON "unit_allocations"("user_id");

