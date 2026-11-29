# Data Model

All money in integer US cents (`bigint`, suffix `_cents`). Units in `numeric(24,6)`. Prices in
`numeric(24,8)` (US$ per unit). Timestamps `timestamptz` (UTC); business dates in Africa/Harare.

## Core entities

| Entity | Key fields |
| --- | --- |
| `User` | id, phone (encrypted + hash for lookup), name, dob, status (ACTIVE/SUSPENDED/CLOSED), kyc_tier, pin_hash, created_at |
| `Consent` | id, user_id, type (TERMS/RISK/DATA/TXN_READ/DEBIT_MANDATE), version, partner_ref, granted_at, revoked_at |
| `KycCase` | id, user_id, status, provider_ref, id_number (encrypted), result_reason, reviewed_by |
| `PaymentSource` | id, user_id, type (WALLET/BANK), provider (ECOCASH/ONEMONEY/INNBUCKS/BANK_X), masked_account, currency, consent_id, mandate_id, status |
| `RoundUpSettings` | user_id, multiplier (1–5), weekly_cap_cents, topup_cents, paused, updated_at |
| `PartnerTransactionEvent` | id, partner, partner_event_id (unique per partner), source_id, raw (jsonb), received_at, processed_at |
| `RoundUp` | id, user_id, source_id, txn_event_id, txn_amount_cents, roundup_cents, multiplier, status (PENDING/SWEPT/CANCELLED/ROLLED_OVER), sweep_batch_id |
| `SweepBatch` | id, week_key (unique, e.g. 2026-W48), status, scheduled_for, totals |
| `DebitInstruction` | id, batch_id, user_id, source_id, amount_cents, idempotency_key (unique), status, partner_ref, failure_reason, attempts |
| `Fund` | id, name, manager, licence_no, custodian, currency (USD), active |
| `FundPrice` | fund_id, price_date, price_per_unit, source |
| `FundOrder` | id, fund_id, type (SUBSCRIPTION/REDEMPTION), amount_cents, units, price, status, partner_ref, idempotency_key |
| `UnitAllocation` | id, fund_order_id, user_id, amount_cents, units |
| `Withdrawal` | id, user_id, destination_source_id, amount_cents, units, status, fund_order_id, paid_at |
| `Goal` | id, user_id, name, target_cents |
| `Notification` | id, user_id, channel, template, status |
| `SupportTicket` | id, user_id, category, status, opened_at, first_response_at, resolved_at |
| `AmlAlert` | id, user_id, rule, details, status, reviewed_by |
| `AuditLog` | id, actor_type (USER/ADMIN/SYSTEM), actor_id, action, entity, entity_id, before, after, ip, at (append-only) |
| `Employer`, `EmployerInvite` | employer name, admin users, invite code, phone hash, status |

## Ledger

Two tables: `LedgerAccount` (id, owner_type, owner_id, code, asset: USD_CENTS | FUND_UNITS) and
`JournalEntry` (id, journal_id, account_id, amount (signed), asset, created_at, ref_type, ref_id).

**Invariant:** for each `journal_id` and asset, the sum of amounts = 0. Enforce in domain code and
with a DB check (deferred constraint or verification job + test).

### Account codes (per user unless noted)

| Code | Asset | Meaning |
| --- | --- | --- |
| `PENDING_ROUNDUPS` | USD_CENTS | Committed but not yet debited (memo) |
| `COMMITMENTS_CONTRA` (system) | USD_CENTS | Offset for pending memo entries |
| `IN_TRANSIT_TO_FUND` | USD_CENTS | Debited from user, not yet converted to units |
| `FUND_UNITS_HELD` | FUND_UNITS | Units owned by user (mirror of fund register) |
| `FUND_UNITS_ISSUED` (system) | FUND_UNITS | Contra for units issued/redeemed |
| `EXTERNAL_USER_FUNDS` (system) | USD_CENTS | Money outside, at partner |

### Example postings

- Round-up accrued US$0.40: PENDING_ROUNDUPS +40 / COMMITMENTS_CONTRA −40
- Debit succeeded US$3.55: reverse pending (−355/+355), then IN_TRANSIT_TO_FUND +355 / EXTERNAL_USER_FUNDS −355
- Units allocated 3.512345 at confirmed price: IN_TRANSIT_TO_FUND −355 / EXTERNAL_USER_FUNDS +355 (cash leg)
  and FUND_UNITS_HELD +3.512345 / FUND_UNITS_ISSUED −3.512345 (units leg)

## Unit allocation rounding

Allocate `floor(user_amount / total_amount × units_issued, 6 dp)` to each user; the remainder
(≤ number_of_users × 0.000001 units) goes to users in descending order of amount, one micro-unit each,
until allocated units sum exactly to units issued. Unit-test this.

## Indexes and constraints

- Unique: (partner, partner_event_id), idempotency_key on DebitInstruction and FundOrder, SweepBatch.week_key
- RoundUp.txn_event_id unique (one round-up per transaction)
- Index RoundUp(user_id, status), DebitInstruction(batch_id, status)
