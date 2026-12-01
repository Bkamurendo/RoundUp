# Build Plan (do in order)

Each milestone ends with: tests green, lint/typecheck clean, docs updated, short summary in
`docs/PROGRESS.md`.

## M0 — Foundations
- pnpm + Turborepo monorepo, TS strict, eslint/prettier, shared configs
- Docker Compose: postgres, redis, api, admin, mock-partners
- CI (GitHub Actions): install, lint, typecheck, test
- `.env.example` wired; config validation at startup (zod)
**Done when:** `pnpm dev` starts all services; `pnpm test` runs a sample test in each package.

## M1 — Domain core (`packages/domain`)
- Money (cents) and Units/Price (decimal) value types
- Round-up calculator: eligibility, multiplier, weekly cap, pause, reversal, dedupe
- Ledger: accounts, balanced journal posting, balance derivation
- Unit allocation with exact remainder handling
- State machines for DebitInstruction, FundOrder, Withdrawal, KycCase, SweepBatch
**Done when:** ≥ 95% coverage on domain; all PRD round-up examples pass; property test: random journals always sum to 0.

## M2 — Database and API skeleton
- Prisma schema from `DATA_MODEL.md`, migrations, seed (test users, fund, prices)
- NestJS modules: auth (OTP, PIN, JWT), users, consents, audit log
- OpenAPI docs generated
**Done when:** a user can sign up via OTP, set PIN, accept consents; audit entries written.

## M3 — Adapters and mock partners
- Interfaces in `packages/adapters`; mock implementations
- `apps/mock-partners` with signed webhooks and scenario endpoints
- Webhook endpoints with signature verification + dedupe + queue processing
**Done when:** integration test: mock wallet emits transactions → stored once each, duplicates ignored.

## M4 — KYC and payment sources
- KYC submission, tiers, limits; admin review queue
- Link/unlink source with consent + mandate
**Done when:** tier rules enforced; rejected KYC cannot link a source.

## M5 — Round-up ingestion
- Transaction events → round-ups (domain) → ledger memo postings
- Settings endpoints; summary endpoint
**Done when:** end-to-end test reproduces the example week (US$3.55) from the PRD.

## M6 — Weekly sweep and investment
- Scheduler, SweepBatch, DebitInstructions via outbox, retries, roll-over
- FundOrder subscription, confirmation, unit allocation, ledger postings, notifications
**Done when:** re-running a batch never double-debits; failures roll over; units allocated sum exactly to units issued.

## M7 — Portfolio, activity, withdrawals
- Portfolio valuation from latest price; activity timeline; goals
- Withdrawal flow with redemption + payout confirmation
**Done when:** withdraw-all leaves zero units and correct ledger; partial failure visible to ops.

## M8 — Reconciliation, AML, admin console
- Daily reconciliation vs mock statements; breaks report
- AML rules + alerts queue
- Next.js admin: users, KYC, batches (retry with reason), reconciliation, AML, audit, tickets; RBAC
**Done when:** an injected mismatch in mock statements appears as a break in admin.

## M9 — Mobile app (Expo, Android)
- Onboarding (OTP, PIN, KYC capture, consents), link source, settings, home/portfolio, activity,
  withdrawals, goals, help, fund info with risk disclosure
- Offline-tolerant, low-data design; works on low-end Android
**Done when:** full journey works against local stack with mock partners.

## M10 — Hardening
- Security review against `COMPLIANCE_SECURITY.md`, load test weekly sweep (e.g. 100k users)
- Runbooks: failed batch, partner outage, reconciliation break
- Browser end-to-end tests (admin console, mobile journey) run in CI
**Done when:** pilot-ready checklist complete.
