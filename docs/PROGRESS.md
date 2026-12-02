# Progress

## M0 — Foundations ✅ (2026-11-29)

- pnpm workspaces + Turborepo; strict TS presets, ESLint (flat) + Prettier in `packages/config`.
- `packages/shared`: zod env schema mirroring `.env.example`, validated at API start. Rejects
  placeholder secrets in production, and error messages never echo values. Phone/ID masking helpers.
- `apps/api`: NestJS with `/v1/health`, config module, Supertest test.
- `apps/admin`: Next.js app-router shell (brand from `APP_NAME`).
- `apps/mock-partners`: Fastify shell with `/health` (behaviour in M3).
- `packages/adapters`: placeholder (interfaces in M3).
- `docker-compose.yml` (postgres, redis, api, admin, mock-partners) + `docker/Dockerfile.dev`.
- `pnpm dev` (`scripts/dev.sh`): compose infra, or native services as fallback, plus watch mode.
- GitHub Actions CI: format check, lint, typecheck, tests + coverage, build, `pnpm audit`.
- Deferred: Expo app scaffold → M9 (see DECISIONS #5). `db:migrate`/`db:seed` are stubs until M2.

## M1 — Domain core ✅ (2026-11-29)

`packages/domain` (pure, no I/O):

- `money.ts`: bigint cents, parse/format without floats.
- `units.ts`: micro-unit units, 8 dp prices, valuation (round down), units-for-amount (round up).
- `roundup.ts`: eligibility, multiplier, weekly cap, pause, dedupe, own-account transfers, ZiG,
  reversal decisions, settings validation.
- `sweep.ts`: per-user sweep plan (minimum, tier limit, roll-over), idempotency key, debit retry
  policy (retry once after 24h, then roll over).
- `ledger.ts`: account chart, balanced journal creation (per-asset), balance derivation, posting
  templates for accrue / cancel / debit / allocate / redeem.
- `allocation.ts`: pro-rata units with exact micro-unit remainder distribution.
- `state-machines.ts`: DebitInstruction, FundOrder, Withdrawal, KycCase, SweepBatch.
- `calendar.ts`, `kyc.ts`: Harare business dates / ISO week keys; tiers, monthly allowance, 18+.

Tests: 133 domain tests, coverage 100% lines / 99.5% branches. They include every PRD round-up
example, and fast-check properties: random journals always sum to 0; allocations always sum
exactly to units issued; redemption never under-pays.

## M2 — Database and API skeleton ✅ (2026-11-29)

- **Prisma schema** for every entity in DATA_MODEL.md (users, devices, refresh tokens, consents,
  KYC, sources, round-ups, sweeps, debit instructions, fund/prices/orders, allocations,
  withdrawals, ledger, goals, notifications, tickets, AML, audit; employer tables were later removed, #97). Initial migration
  committed, with hand-written DB constraints: balanced journals checked at commit, append-only
  ledger and audit log, asset and amount checks.
- **Seed** (`pnpm db:seed`, idempotent): mock fund, 30 days of prices, system ledger accounts, three
  test users with fictional numbers, and no PINs.
- **Auth:** `POST /v1/auth/otp/request`, `/otp/verify` (sign-up/sign-in), `/refresh`, `/pin`,
  `/pin/verify`. Rate limits, single-use OTPs, device-bound rotating refresh tokens with reuse
  detection, argon2id PINs with lock after 5 failures, new-device and PIN-lock SMS alerts.
- **Users/consents:** `GET /v1/me` (masked phone, tier, limits, consent status) and
  `POST /v1/me/consents` (current versions only, idempotent).
- **Audit log:** sign-up, sign-in, PIN set/lock, consent grants, refresh-token reuse. Entries pass
  through `redact()`, so no PINs, OTPs, tokens or full phone numbers are stored.
- **Personal data:** phone encrypted at rest (AES-256-GCM) with an HMAC lookup hash.
- **OpenAPI:** Swagger UI at `/docs` (non-production); `docs/openapi.json` generated from code and
  checked in CI.
- Errors use `{ error: { code, message } }` throughout.

Tests: API 58 (5 files, real Postgres + Redis), shared 10, adapters 3, plus the existing domain
suite. The M2 acceptance test (`apps/api/test/onboarding.int.test.ts`) signs up via OTP, sets a
PIN, accepts consents, and checks that audit entries were written without secrets.

Known gaps:

- In local dev, OTPs go to the in-memory mock SMS adapter and can't be read yet. The
  mock-partners SMS inbox arrives in M3; until then sign-up is exercised by the tests.
- PIN unlock/recovery and PIN change are not built (see DECISIONS #23).

## M3 — Adapters and mock partners ✅ (2026-11-29)

- **`packages/adapters`:** `WalletAdapter`, `FundAdapter`, `KycAdapter`, `NotificationAdapter`
  interfaces (per INTEGRATIONS.md), HTTP `MockPartners*` implementations, and shared webhook signing
  and verification.
- **`apps/mock-partners`:**
  - wallet: link/consent/mandate, revoke, polling transactions, idempotent debits with result
    webhooks;
  - fund: daily NAV, subscriptions and redemptions with confirmation and payout webhooks, statements;
  - KYC: rule-based results;
  - SMS inbox.
    Webhooks are HMAC-signed with retries and a delivery log. Scenario endpoints:
    `/mock/wallet/sources/:ref/transactions` (realistic mix: reversals, ZiG, fees, incoming,
    duplicate deliveries and re-sent transactions), `/mock/scenarios/debit-failure`,
    `fund-rejection`, `payout-failure`, `statement-mismatch`, `/mock/config`, `/mock/reset`,
    `/mock/deliveries`. Deterministic from a seed.
- **API:** `POST /v1/webhooks/wallet/:provider`, `/fund/:fundId`, `/kyc/:provider`. They verify the
  signature and timestamp, store the raw payload, dedupe by event id, enqueue to BullMQ and respond
  fast. The worker stores partner transactions once each; unknown types are stored and ignored;
  stuck events are recovered.
- Local dev: OTPs readable at `GET http://localhost:4100/mock/sms?to=%2B263…`.
- CI: schema/migration drift check added.

Tests: adapters 9, mock-partners 20, API 67 (12 new webhook tests). M3 acceptance
(`apps/api/test/webhooks.int.test.ts`) runs the real mock-partners server: 40 generated
transactions with duplicate deliveries and re-sent transactions; all deliveries get 2xx, and each
transaction is stored exactly once. Also verified live with `pnpm dev`.

## M4 — KYC and payment sources ✅ (2026-11-29)

- **KYC:**
  - `POST /v1/kyc/uploads` (presigned upload URL), `POST /v1/kyc` (tier 1: ID number; tier 2:
    - ID image + selfie), `GET /v1/kyc` (status, tier, monthly limit).
  - 18+ check; one open case at a time; ID number encrypted plus a keyed hash for
    duplicate-identity alerts.
  - Provider results arrive by webhook: state machine, tier update, audit, SMS.
- **Admin review queue** (interim token auth with roles): `GET /admin/v1/kyc/queue` (masked),
  `POST /admin/v1/kyc/:id/unmask` (reason, audited), `POST /admin/v1/kyc/:id/decision`
  (NEEDS_REVIEW only, audited).
- **Payment sources:** `POST /v1/sources` (partner consent flow), `POST /v1/sources/:id/confirm`
  (stores TXN_READ consent + DEBIT_MANDATE refs), `GET /v1/sources` (masked),
  `DELETE /v1/sources/:id` (PIN; revokes at partner; cancels pending round-ups with ledger
  reversals). Partner consent-revoked webhook handled. Account encrypted with a duplicate hash.
- **Tier rules:** linking requires `kycTier ≥ MIN_INVEST_TIER` and current consents; monthly
  limits per tier exposed (US$100 / US$1,000). Enforced at sweep in M6 via `planSweep`.
- `LedgerService` persists domain journals (DB re-checks balance at commit).
- Simple AML alerts: MANY_SOURCES, DUPLICATE_IDENTITY, SHARED_ACCOUNT.

Tests: API 90 (+22: KYC, admin queue, sources), mock-partners 23, shared 12. M4 acceptance
(`apps/api/test/kyc-sources.int.test.ts`): a user whose KYC is rejected cannot link a source;
tier 0 blocked, tier 1 allowed, `MIN_INVEST_TIER=2` blocks tier 1. Verified live with `pnpm dev`.

Known gaps:

- Reviewers can't view the uploaded images yet (presigned download for the admin console in M8).
- The weekly-cap maximum per tier is not defined in the specs; it is needed for the M5 settings
  endpoint.

## M5 — Round-up ingestion ✅ (2026-11-29)

- Webhook transactions → domain `decideRoundUp` → `RoundUp` row + ledger memo posting
  (PENDING_ROUNDUPS / COMMITMENTS_CONTRA) in one transaction, serialised per user. Reversals
  cancel un-swept round-ups with a ledger reversal, in either arrival order. Each transaction
  stores its decision.
- `GET /v1/roundups?status=&cursor=&limit=` (newest first, cursor pagination),
  `GET /v1/roundups/summary` (this week's pending, cap remaining, total pending, top-up,
  next-sweep estimate and date from `SWEEP_CRON` in Harare time),
  `GET/PUT /v1/settings/roundup` (multiplier ≤ MAX_MULTIPLIER, cap ≤ tier maximum, top-up 0 or
  US$1–50, pause; audited, with the applicable limits returned).

Tests: API 99 (+9), mock-partners 23. M5 acceptance (`apps/api/test/roundups.int.test.ts`):
the example week accrues exactly **US$3.55** pending (6 round-ups); every excluded transaction
type is skipped with its reason; ledger balance equals pending. Also covered: multiplier + cap +
reversal freeing cap, pause/resume, 30 concurrent deliveries never exceeding the cap,
pre-link transactions, settings validation, pagination. Verified live with `pnpm dev`:
20 generated transactions → 12 round-ups, US$7.50.

## M6 — Weekly sweep and investment ✅ (2026-11-29)

- **Weekly sweep:** a BullMQ job scheduler (`SWEEP_CRON`, Harare) creates one `SweepBatch` per
  business week and plans each user with domain `planUserSweep`: whole round-ups oldest first +
  top-up, US$1 minimum, KYC monthly allowance, pause → debit instruction or roll-over.
- **Debits via the transactional outbox,** to the fund collection account (no custody).
  Results by webhook: success marks round-ups SWEPT and posts the debit journal; failure retries
  once after 24 h with a new key, then rolls over; the user is notified.
- **Fund subscription per batch** once no debit is in flight (late orders for retried debits).
  The confirmation webhook allocates units exactly (domain `allocateUnits`), posts unit
  allocations, records the fund price, notifies users and closes the batch. A rejected order is
  audited and left for ops.
- **Admin:** `GET /admin/v1/sweeps`, `GET /admin/v1/sweeps/:id`, `POST /admin/v1/sweeps/run`
  (OPS, audited).
- Round-ups inside an in-flight debit are protected from reversal/unlink cancellation.

Tests: domain 143 (+10, incl. a `planUserSweep` property test), API 109 (+10 sweep tests on a
dedicated database, because the sweep acts on all users). M6 acceptance
(`apps/api/test/sweep.int.test.ts`):

- Three users are swept and invested in one order; allocated units equal units issued exactly;
  the ledger is fully balanced.
- Re-running the batch twice, re-dispatching the outbox and re-delivering every debit webhook
  leaves exactly one partner debit per user.
- A failed debit is retried with a new key, rolls over, and is swept the next week.
- A late order follows a successful retry.
- Also covered: minimum roll-over, tier limit (whole round-ups), pause, fund rejection,
  concurrent runs, scheduler registration and the admin endpoints.

Verified live with `pnpm dev`: US$1.90 of round-ups + US$1.65 top-up → one US$3.55 debit →
3.532312 units allocated, SMS sent, pending back to zero.

## M7 — Portfolio, activity, withdrawals ✅ (2026-11-29)

- `GET /v1/portfolio`: units, redeemable and pending-withdrawal units, latest price, value, net
  invested, gain/loss (labelled), in transit, pending round-ups, risk disclosure.
- `GET /v1/fund`: name, manager, licence number, custodian, latest price, 30/90/365-day
  historical returns (labelled, not guaranteed), documents link, withdrawal service level.
- `GET /v1/activity`: merged timeline with cursor pagination.
- `GET/POST/PUT/DELETE /v1/goals`: display-only progress against portfolio value.
- **Withdrawals:**
  - `POST /v1/withdrawals` (PIN + Idempotency-Key; amount or all), `GET /v1/withdrawals/:id`.
  - Flow: redemption via the outbox → fund confirmation (ledger units leg) → payout paid or failed.
  - A rejected redemption releases the units.
  - Ops: `GET /admin/v1/withdrawals?status=` flags payouts that failed after redemption.
- Fund webhooks are routed by order type (subscription → sweep, redemption → withdrawals).
- Mock partners: fund-rejection scenario now applies to redemptions too.

Tests: API 121 (+12), mock-partners 24. M7 acceptance (`apps/api/test/withdrawals.int.test.ts`):
withdraw-all of 15.212346 units → PAID, ledger holding exactly 0, all journals balanced; a payout
failing after redemption is listed for ops with `needsOpsAction`. Also covered: partial amounts,
over-balance and concurrent requests, idempotency replay and reuse, PIN/key/destination checks,
rejected redemption, the AML rule, portfolio, fund info, activity, goals. Verified live with
`pnpm dev`: sweep bought 6.069606 units for US$6.10; withdraw-all paid US$6.09; holding 0.

## M8 — Reconciliation, AML, admin console ✅ (2026-12-01)

- **Reconciliation:** daily job (06:30 Harare) plus an on-demand run. It compares the fund
  statement with our confirmed orders and checks stale debits/orders with partners, applying
  final results. Breaks have an ops workflow (resolve with reason; auto-clear on re-run).
- **AML:** all COMPLIANCE_SECURITY.md rules, including sanctions/PEP screening from KYC.
  Compliance queue with decisions and STR export (reason + audit).
- **Admin API:**
  - two-factor sign-in (token + TOTP), optional IP allowlist, `/admin/v1/me`, overview;
  - users (search/detail masked, audited unmask) and audit log viewer;
  - AML queue, reconciliation reports/breaks, tickets;
  - batch retry/resubmit; withdrawals needing ops.
- **Support:** user tickets and the ops reply/resolve flow with an SLA flag.
- **Admin console (Next.js):** login (token + authenticator code) and pages for overview, users,
  KYC review, batches, reconciliation, withdrawals, AML, tickets and audit log. Actions are shown
  per role.
- **Admin account creation:** `admin:create` now enrols an authenticator (prints an `otpauth://`
  URI once).

Tests: API 136 (+15: reconciliation, AML rules and queue, admin 2FA, users/audit/tickets, batch
ops actions), mock-partners 24. M8 acceptance:

- API level (`apps/api/test/admin-recon-aml.int.test.ts`): clean statement → no breaks; injected
  +7c mismatch → AMOUNT_MISMATCH break on the admin reconciliation page; resolved with reason
  (audited, stays resolved on re-run); a ghost order → MISSING_AT_PARTNER → AUTO_CLEARED once
  fixed.
- In the browser (`pnpm --filter @roundup/admin e2e`): real stack, user swept and invested,
  +9c mismatch injected at the mock fund, ops signs in with token + authenticator code and runs
  reconciliation from the page → the AMOUNT_MISMATCH row (ours 410c, fund 419c) is shown with a
  Resolve action.

Bug found by the parallel suite and fixed: concurrent first use of a ledger account (DECISIONS #87).

## M9 — Mobile app (Expo, Android) ✅ (2026-12-01)

- `apps/mobile`: Expo SDK 58 + Expo Router.
- **Onboarding:** phone + OTP, PIN, terms/risk/data consents, KYC (tier 1, or tier 2 with ID
  photo + selfie through presigned uploads), waiting for verification, link wallet.
- **Home:** value, units, net invested, gain/loss labelled not guaranteed, this week's
  round-ups, next sweep.
- **Other tabs:** activity (paged), goals, settings (multiplier, weekly limit, top-up, pause,
  linked accounts with PIN-protected unlink, sign out), help (tickets).
- **Withdraw:** amount or everything, PIN + idempotency key, live status.
- **About the fund:** manager, licence, custodian, labelled historical returns, risk disclosure.
- **Low data, low-end phones:** see `apps/mobile/README.md` and DECISIONS #92.
- **API:** opt-in CORS for the web build; the fund's dealing price wins for the day.

Tests: mobile unit tests 10. M9 acceptance (`pnpm --filter @roundup/mobile e2e`): the full
journey in a phone-sized browser against a fresh local stack with mock partners. Sign up → PIN →
consents → KYC → link → US$1.10 of round-ups shown → sweep invests US$4.10 (4.079469 units,
shown as US$4.09) → withdraw everything with PIN → paid US$4.09 → activity shows it → holding 0.
Passed on repeated runs.

Not yet verified on a physical Android device (no emulator in this environment); see DECISIONS #96.

## M10 — Hardening ✅ (2026-12-01)

- **Employer channel dropped:** this is a personal product (DECISIONS #97). Its unused tables are
  removed.
- **Security review:** `docs/SECURITY_REVIEW.md` checks every requirement in
  `COMPLIANCE_SECURITY.md`. Gaps fixed:
  - the KYC name is matched against the payment source holder;
  - data export and account closure (API and app);
  - fee disclosure;
  - API and console security headers;
  - a least-privilege runtime DB role that cannot rewrite the audit log or ledger;
  - gitleaks secret scanning in CI.
- **Load test** (`pnpm --filter @roundup/api load:sweep`): 100,000 users swept, invested and
  allocated with every invariant holding (`docs/LOAD_TEST.md`). The sweep was rebuilt to get
  there: continuous outbox, parallel planning, O(1) readiness checks, chunked and resumable
  allocation, bulk ledger writes, missing indexes (DECISIONS #104).
- **Runbooks:** `docs/RUNBOOKS.md` (failed sweep, partner outage, reconciliation break, deploy
  and database duties). New console support: partner queue health and an audited "retry all
  failed" (DECISIONS #105).
- **CI:** a new job runs the admin and mobile browser tests; screenshots are uploaded.

Pilot-ready checklist: see "Follow-ups" in `docs/SECURITY_REVIEW.md`. Two items block the pilot
and are operational:

1. run the API as the runtime DB role;
2. a first restore drill.

## After M10 — pilot readiness (2026-12-01)

- **Monitoring and alerting** (`docs/MONITORING.md`):
  - 13 alert rules: sweep, partner queues, reconciliation, payouts and withdrawals, complaints,
    KYC reviews;
  - posted to a Slack/Teams/pager webhook, with FIRING, reminders and RESOLVED;
  - Prometheus `/metrics` and rules; active alerts on the console overview;
  - JSON logs.
- **Backups:** `scripts/backup.sh`. Backups are age-encrypted to a public key; a restore drill
  checks ledger integrity, migrations and the append-only protections. It was tested here,
  including with a tampered file and the wrong key.
- **Partner conformance kit** (`packages/conformance`, `docs/PARTNER_INTEGRATION.md`):
  - wallet and fund suites, run against the mock in CI, and against a partner sandbox with
    `CONFORMANCE_TARGET`;
  - the list of questions for partners.
- **Android release work:**
  - **Push notifications:** informational messages go by push, with no amounts on the lock
    screen; security messages always go by SMS; SMS is the fallback.
  - **Crash reporting:** self-hosted, scrubbed, grouped in the console, with an alert on
    spikes.
  - **Store builds:** EAS build profiles and a trimmed Android manifest.
  - **`docs/RELEASE_ANDROID.md`:** Play setup, the data safety answers and the device test
    checklist.
- **Pilot metrics** (`docs/PILOT_METRICS.md`): the PRD's six success metrics in the console.
  They are aggregates only, computed from existing data and tested against hand-calculated
  numbers:
  - onboarding funnel and retention by sign-up month;
  - weekly sweep average;
  - withdrawals paid within 1 working day;
  - cost per sweep transaction;
  - complaints per 1,000 users.
- **Not done:** production container images and a deploy pipeline. They need the hosting
  decision (Q8); Docker isn't available in this environment.

### Open items for the product owner

- Confirm the **[confirm]** decisions in `DECISIONS.md` (#7–#10, #15, #23, #24, #39, #40, #51, #52, #55, #59, #61, #65, #74, #79, #96, #98–#100).
- Fill in the contacts table in `docs/RUNBOOKS.md`; confirm incident reporting duties.
- Weekly round-up cap maximum per KYC tier — provisional US$25 / US$250 (DECISIONS #52).
- The example week used by the M5 test is provisional (DECISIONS #51).
