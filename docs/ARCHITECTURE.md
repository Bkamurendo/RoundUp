# Architecture

## Components

| Component | Responsibility |
| --- | --- |
| `apps/mobile` | User app: onboarding, linking, settings, balance, withdrawals, help |
| `apps/api` | REST API, auth, business workflows, webhooks, job scheduling |
| Workers (in `apps/api`, BullMQ) | Transaction ingestion, weekly sweep, fund orders, price updates, reconciliation, notifications |
| `apps/admin` | Internal ops/compliance console |
| `packages/domain` | Pure logic: round-up calculation, caps, ledger posting, unit allocation |
| `packages/adapters` | Interfaces + mock/real implementations for partners |
| `apps/mock-partners` | Simulated partner APIs and webhooks for dev and tests |
| PostgreSQL | System of record (ledger, users, orders, audit) |
| Redis | Queues, rate limiting, OTP throttling |

## Key flows

### A. Transaction ingestion → pending round-up
1. Wallet/bank partner sends a transaction webhook (or we poll, depending on partner).
2. API verifies signature, stores raw event (dedupe on `partner_event_id`).
3. Domain decides eligibility and computes round-up (multiplier, pause, caps).
4. Ledger posts: `user:pending_roundups` ↑ / `system:roundup_commitments` ↓ (memo entries —
   no money has moved yet).
5. Reversal events cancel the matching pending round-up if not swept.

### B. Weekly sweep (Friday, Africa/Harare)
1. Scheduler creates a `SweepBatch` (one per week, unique on week key — idempotent).
2. For each user: total = pending + top-up, capped; skip if < minimum (roll over).
3. Create `DebitInstruction` per user with idempotency key `sweep:{batchId}:{userId}`;
   send via wallet adapter → partner debits user and pays into the **fund's collection account**.
4. Debit confirmations (webhook/poll) mark instructions `SUCCEEDED` / `FAILED`.
5. When all instructions are final (or cut-off time reached), create one `FundOrder` (SUBSCRIPTION)
   for the sum of successful debits.
6. Fund adapter confirms units issued and price → allocate units to users pro rata (domain), post ledger.
7. Notify users.

### C. Withdrawal
1. User requests amount + destination; PIN verified; amount ≤ redeemable value.
2. Create `FundOrder` (REDEMPTION) for the user's units; fund pays out directly to the user's wallet/bank.
3. Payout confirmation → ledger posts, status `PAID`; failures go to ops queue.

### D. Daily jobs
- Fetch fund price (NAV per unit) → `FundPrice`.
- Reconcile: our debit/payout/order records vs partner statements → `ReconciliationReport`, breaks flagged.
- AML rule evaluation on new activity.

## Money movement principle

```
User wallet/bank ──(partner debit)──► Fund collection account (custodian) ──► Fund units
Fund (custodian) ──(redemption payout)──► User wallet/bank
```
Our platform only sends instructions and records results. No platform-owned bank account sits in the path.

## State machines

- `DebitInstruction`: PENDING → SENT → SUCCEEDED | FAILED → (RETRY_SCHEDULED → SENT) | ROLLED_OVER
- `FundOrder`: CREATED → SUBMITTED → CONFIRMED | REJECTED
- `Withdrawal`: REQUESTED → ORDER_SUBMITTED → UNITS_REDEEMED → PAID | FAILED
- `KycCase`: NOT_STARTED → SUBMITTED → APPROVED | REJECTED | NEEDS_REVIEW
- `SweepBatch`: OPEN → DEBITING → ORDERING → ALLOCATED → CLOSED

Implement transitions in the domain layer; reject illegal transitions.

## Reliability

- Outbox pattern for outbound partner calls (write intent + outbox row in one DB transaction).
- Retries with exponential backoff; dead-letter queue visible in admin.
- All webhooks: signature check, timestamp tolerance, dedupe, respond fast and process async.

## Security

- JWT access tokens (short-lived) + refresh tokens bound to device; PIN for sensitive actions.
- Admin console behind SSO/2FA, role-based permissions, IP allowlist option.
- Field-level encryption for ID numbers, ID images references, phone numbers.
- Rate limits on OTP, login, PIN attempts (lock after 5 failures).

## Environments

`local` (Docker Compose + mock partners) → `staging` (mocks or partner sandboxes) → `production`.
Config via env vars (`.env.example`). Adapter selection per partner via env (`WALLET_ADAPTER=mock|ecocash|...`).

## Future phases (design hooks only)

- `ValueSource` abstraction: `PAYMENT_ROUNDUP` (Phase 1), `LOYALTY_POINTS` (Phase 2), `AIRTIME` (Phase 3).
  Each source produces pending contributions that flow into the same sweep and ledger.
- Channel abstraction so USSD/WhatsApp can call the same application services as the mobile app.
