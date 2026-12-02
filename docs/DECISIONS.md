# Architecture & Product Decisions

Format: date — decision — reason. Items marked **[confirm]** fill a gap in the specs and need a
product/compliance owner to confirm.

## 2026-11-29

1. **TypeScript 6.0, not 7.x.** typescript-eslint supports TypeScript below 6.1; TS 7 (native) breaks linting.
2. **Workspace packages are compiled** (`tsc` → `dist`, CommonJS via `module: nodenext`). Turbo runs
   `^build` before test/typecheck/lint. Works the same for Nest (node), Next and Vitest, with no
   bundler-specific source aliasing.
3. **Vitest for every package**, including the NestJS API (via `unplugin-swc` for decorator
   metadata). One runner, one coverage tool.
4. **`pnpm dev` = infra via Docker Compose (falls back to native Postgres/Redis) + apps in watch mode
   on the host.** `pnpm dev:docker` runs the whole stack in containers. Reason: Docker Hub
   rate limits in cloud sessions; faster watch loops on the host.
5. **Expo mobile app is not scaffolded until M9.** M0's compose stack doesn't include it, and an
   Expo install adds ~300 MB to every CI run before it's needed.
6. **Domain money types:** cash is `bigint` cents; fund units are `bigint` **micro-units**
   (1e-6 units), so ledger sums and allocation remainders are exact integers; prices are
   validated 8 dp strings, used only through `decimal.js`. Persistence (M2) maps these to
   `bigint` / `numeric(24,6)` / `numeric(24,8)`.
7. **Weekly cap applies at accrual, to round-ups only** (after the multiplier). A round-up that
   would exceed the cap is truncated to the remaining allowance. Fixed top-ups are not counted
   against the weekly cap; the KYC tier monthly limit caps the total debit at sweep. **[confirm]**
8. **Tier limit priority at sweep:** round-ups are debited before the top-up; round-ups above the
   tier allowance stay pending and roll over; top-ups never roll over. **[confirm]**
9. **Rolled-over round-ups don't count against the next week's cap** (the cap counts only round-ups
   accrued that week). **[confirm]**
10. **Only `kind = PAYMENT` outgoing USD transactions are eligible.** `TRANSFER` (incl. P2P sends to
    other people) is excluded, as well as payments whose counterparty is the user's own linked
    source. PRD says "only outgoing USD payments". **[confirm]**
11. **ZiG stays excluded even if `ACCEPT_ZWG_TRANSACTIONS=true`**, because the conversion rule (Q5)
    is undecided. The flag is reserved for when Q5 is answered.
12. **Debit success journal releases only the round-up portion** of the pending memo. A top-up never
    had a memo entry. (The DATA_MODEL example assumes the full US$3.55 was pending.)
13. **Unit allocation tie-break:** equal amounts → ascending `userId`, for deterministic results.
14. **Withdrawal amount → units rounds up** to the next micro-unit (the payout covers the requested
    amount); callers cap at units held. **Valuation rounds down** (never overstate a balance).
15. **State machine additions** not in ARCHITECTURE.md's diagram:
    - `KycCase`: `NEEDS_REVIEW → APPROVED | REJECTED` (ops review). Rejected KYC is terminal
      (resubmission = new case).
    - `SweepBatch`: `OPEN | DEBITING → CLOSED` (nothing to debit / no successful debits).
    - `Withdrawal`: `FAILED` reachable from any non-terminal state.

    **[confirm]**

16. **Minimum investing tier is configurable** (`minInvestTier`, default 1). The PRD says "APPROVED
    (or the configured lower tier allows it)"; the tier table says tier 1 can invest.
17. **Business week = ISO week in Africa/Harare** (`2026-W48`), used as `SweepBatch.week_key`.

## 2026-11-29 — M2

18. **Prisma 7.10** (the npm `latest` tag points at an 8.0 release candidate) with the
    `@prisma/adapter-pg` driver adapter. The generated client lives in `apps/api/src/generated`
    (git-ignored; `postinstall` regenerates it).
19. **Ledger and audit invariants are also enforced in the database:** a `DEFERRABLE INITIALLY
DEFERRED` constraint trigger rejects any transaction leaving a journal unbalanced per asset;
    triggers make `journal_entries` and `audit_logs` append-only; entry asset must match the
    account asset. Revoking UPDATE/DELETE grants from the app DB role is a deployment task (M10).
20. **Sign-up happens at OTP verification:** the first verified phone creates the user (KYC tier 0)
    and default round-up settings. Same response for registered and unknown numbers.
21. **OTP:** 6 digits, keyed-hash stored in Redis only (TTL 5 min), single use, 5 wrong attempts
    invalidate it, 3 requests / 15 min per phone and 20 per IP (configurable).
22. **Refresh tokens are opaque random values**, stored hashed, bound to the device that signed in,
    rotated on every use. Re-use of a rotated token revokes the whole token family and is audited.
    A sign-in from a new device sends a security SMS.
23. **PIN:** argon2id; repeated/sequential PINs rejected; 5 consecutive failures lock the PIN
    (SMS + audit). Unlocking is a recovery/ops flow, not built yet. **[confirm]** recovery method
    (e.g. OTP + KYC re-check).
24. **X-PIN-Token** is a 5-minute JWT, reusable within its lifetime. **[confirm]** whether each
    sensitive action should require a fresh PIN (single-use token).
25. **Consents:** current document versions come from env (`TERMS_VERSION`, …); only the current
    version can be accepted; re-accepting is a no-op; publishing a new version makes `/me` report
    the consent as out of date.
26. **Field encryption:** AES-256-GCM with HKDF-derived sub-keys; phone lookup via HMAC-SHA256.
    Outside production a placeholder `DATA_ENCRYPTION_KEY` is stretched with SHA-256; production
    requires a real 32-byte base64 key.
27. **Validation and OpenAPI from the same zod schemas** (`packages/shared/src/api.ts`); request
    bodies in OpenAPI come from `z.toJSONSchema`. `docs/openapi.json` is committed and CI fails if
    it is stale.
28. **NotificationAdapter + mock pulled forward from M3**, because OTP sign-up needs SMS.
29. **API dev server uses the Nest CLI (tsc)**, not tsx: esbuild doesn't emit decorator
    metadata, which Nest's dependency injection needs.
30. **API tests use a real Postgres + Redis:** `TEST_DATABASE_URL`/`TEST_REDIS_URL` (CI service
    containers), else Testcontainers, else local `roundup_test` / Redis db 15. Schema is reset
    and migrated each run.

## 2026-11-29 — M3

31. **Webhook signature:** `X-Signature` = hex HMAC-SHA256 over `${X-Timestamp}.${X-Event-Id}.${rawBody}`
    with the shared secret; ±5 min timestamp tolerance. The event id and timestamp are inside the
    MAC so they can't be swapped for a replay. Real partners' schemes will be mapped inside
    their adapters' `parseWebhook`.
32. **Two levels of dedupe:** `webhook_events` is unique on (source, provider, event id), so
    redeliveries are acknowledged with `"status": "duplicate"` and dropped. Partner transactions are
    unique on (partner, partnerEventId), so the same transaction re-sent under a new event id is
    stored once (`DUPLICATE_TRANSACTION`).
33. **Intake vs processing:** the endpoint verifies, stores the raw and normalised event, enqueues
    (BullMQ, job id = event id) and returns 200. A worker processes with 5 attempts and exponential
    backoff; exhausted events are marked `FAILED` and kept as dead letters. A sweep every 60 s
    re-queues events left in `RECEIVED` (e.g. Redis briefly down). `WORKERS_ENABLED` lets API-only
    replicas skip workers.
34. **Event types without a handler yet** (debit results, fund orders/payouts/prices, KYC results)
    are stored as `IGNORED / NO_HANDLER_YET` so they can be replayed when M4/M6 add handlers.
    Unknown types are `IGNORED / UNKNOWN_TYPE`, not errors.
35. **Transactions for sources we don't know** are still stored (`source_id` NULL,
    `STORED_UNKNOWN_SOURCE`) rather than dropped, so nothing is lost if a webhook arrives before
    the link is confirmed.
36. **Mock adapters are HTTP clients of `apps/mock-partners`** (`MockPartners*Adapter`), exercising
    the same code path real partner adapters will. `NOTIFICATION_ADAPTER=mock` now delivers to the
    mock SMS inbox (`GET /mock/sms`) so OTPs can be read in local dev; `memory` is used in tests.
37. **Mock test-data rules:** wallet accounts ending in `99` → debit `INSUFFICIENT_FUNDS`; KYC ID
    numbers ending in `0` → REJECTED, `9` → NEEDS_REVIEW; fund NAV starts at US$1.00000000 on
    2026-01-01 and drifts up 0.5–2.5 bp/day (deterministic). The mock never stores ID numbers.
38. **System ledger accounts use the nil UUID as owner** instead of NULL, so uniqueness of
    (owner_type, owner_id, code) is a Prisma-managed unique index. The earlier hand-written
    `NULLS NOT DISTINCT` index was silently dropped by the next generated migration (caught by
    the DB-constraints test). CI now fails on schema/migration drift
    (`prisma migrate diff --exit-code`). Always review generated migrations.

## 2026-11-29 — M4

39. **Tier 1 vs tier 2 by what is submitted:** name + DOB + ID number only → tier 1 check; with an
    ID image + selfie → tier 2. `KycAdapter.submit` takes `idImageRef`/`selfieRef` as optional (a
    small change to the INTEGRATIONS.md interface). A tier 1 user can upgrade by submitting
    documents. **[confirm]** with the KYC partner.
40. **Rejection keeps any tier already held** (e.g. a failed tier 2 upgrade leaves tier 1). A first
    rejection leaves tier 0, which blocks linking. Rejected cases are terminal; the user may submit
    a new case. **[confirm]**
41. **Linking gate:** `kycTier ≥ MIN_INVEST_TIER` (default 1) **and** current terms, risk and data
    consents accepted. Checked on start and again on confirm (KYC can change in between).
42. **Under-18s are rejected at KYC submission** (DOB is first collected there), checked against
    the Harare business date; the attempt is audited.
43. **Uploads:** `POST /v1/kyc/uploads` returns a presigned PUT URL (HMAC-signed, 10 min, bound to
    the content type). Object keys are stored encrypted; each upload is single-use and owned by
    the uploader. The mock object store stands in for real storage (Q8).
44. **Interim admin auth:** personal bearer tokens (`rua_…`, sha-256 hashed, shown once by
    `pnpm --filter @roundup/api admin:create`) with roles OPS / COMPLIANCE / ADMIN / READ_ONLY.
    Routes live under `/admin/v1`. M8 replaces token login with SSO + 2FA; the role checks stay.
45. **Admin views are masked by default** (name initials, ID last 2 digits, birth year only).
    `POST /admin/v1/kyc/:id/unmask` needs a reason (≥ 10 chars) and is audited. READ_ONLY can
    view the queue but not unmask or decide.
46. **Name-on-account check:** the mock partner offers none, so sources are marked
    `nameCheck = UNVERIFIED` for later review (COMPLIANCE_SECURITY.md "else flag for review").
47. **Simple AML rules now** (full engine in M8): more than `AML_MAX_ACTIVE_SOURCES` (3) active
    sources → `MANY_SOURCES`; same national ID on another account → `DUPLICATE_IDENTITY`; same
    account active for another user → `SHARED_ACCOUNT`. These alert but don't block. Open alerts
    are deduplicated per user and rule.
48. **Unlink** (PIN) revokes at the partner first; if the partner call fails nothing changes
    locally (502). It then revokes the source and its TXN_READ/DEBIT_MANDATE consents and cancels
    PENDING/ROLLED_OVER round-ups with ledger reversals, in one transaction. A partner-side
    revocation webhook does the same locally (`SOURCE_REVOKED_BY_PARTNER`).
49. **KYC results that arrive before the case is saved** (fast providers) fail the job, and the
    queue retries with backoff; nothing is lost.
50. **Test isolation:** every test app gets its own BullMQ prefix and every mock-partners instance
    its own seed, because test files share one Postgres/Redis.

## 2026-11-29 — M5

51. **Provisional "example week" (US$3.55).** The PRD names it but doesn't list it, so the M5
    acceptance test defines one: bread 2.60, kombi 1.00, groceries 12.30, ZESA 9.20, tuckshop
    3.55, pharmacy 7.15, hardware 13.65 → 0.40 + 0 + 0.70 + 0.80 + 0.45 + 0.85 + 0.35 = **US$3.55**.
    Mixed in and excluded: a reversed fuel payment, ZiG payment, incoming salary, fee,
    transfer to own wallet, P2P transfer and a duplicate delivery. **[confirm]** or supply the
    intended week.
52. **Weekly cap maximum per tier** (PRD "max set by KYC tier", values unspecified): provisional
    defaults US$25 (tier 0–1) and US$250 (tier 2), configurable via
    `TIER1_WEEKLY_CAP_MAX_CENTS` / `TIER2_WEEKLY_CAP_MAX_CENTS`. **[confirm]**
53. **A round-up belongs to the business week (ISO week, Africa/Harare) in which the transaction
    occurred**, not when it was received. The weekly cap counts PENDING + SWEPT + ROLLED_OVER
    round-ups of that week; cancelled ones free cap space again.
54. **Per-user serialisation:** ingestion takes a Postgres advisory lock per user inside the
    transaction, so concurrent webhooks can't overshoot the cap (tested with 30 concurrent
    deliveries).
55. **Reversals in either order:** a reversal cancels the original's un-swept round-up. If the
    reversal arrives first, the original is skipped (`SKIPPED_ALREADY_REVERSED`). A reversal of an
    already-swept round-up is recorded (`REVERSAL_ALREADY_SWEPT`) and nothing changes; netting
    against a future sweep is an open product question for M6. **[confirm]**
56. **Only transactions after linking count** (`SKIPPED_BEFORE_LINK`): consent applies from the
    link time, not to history.
57. **Every transaction records its decision** (`partner_transaction_events.outcome`, e.g.
    `ROUNDUP_CREATED`, `SKIPPED_WHOLE_DOLLAR`) for support and audit. Ingestion is idempotent and
    re-run on every delivery, so a crash between storing and deciding can't lose a round-up.
58. **Mock partner ids are random, scenario choices seeded.** A restarted mock reused refs from
    its seed and collided with stored references (a real bug found in the live check). Ids are
    now always fresh; transaction mixes stay reproducible from the seed.

## 2026-11-29 — M6

59. **One debit per user per batch, from the primary source** (earliest linked active source),
    covering round-ups from all of the user's sources plus the top-up. Matches the
    `sweep:{batchId}:{userId}` key in ARCHITECTURE.md. **[confirm]** (alternative: one debit per
    source).
60. **Round-ups are never split across debits:** they are taken whole, oldest first, while they fit
    the KYC monthly allowance; the rest roll over (strict order, so a later small one doesn't
    jump the queue). The top-up fills what's left. "Invested this month" counts every debit
    instructed in the Harare business month that hasn't rolled over.
61. **Paused users are not debited;** their round-ups roll over. Pause means no money moves.
    **[confirm]**
62. **Retry attempts use their own idempotency key** (`…:retry1`). A retry is a new debit at the
    partner, while re-sending the same attempt (e.g. after a timeout) reuses that attempt's key,
    so the partner never debits twice. One retry after `DEBIT_RETRY_HOURS`, then roll over (round-ups
    back to the pool, user notified).
63. **Ordering cut-off = no debit in flight.** When no debit is PENDING/SENT, successful,
    not-yet-ordered debits become one subscription order. Debits waiting for their 24 h retry
    don't hold up everyone else's investment; if a retry succeeds, a second ("late") order
    follows in the same batch (`SweepBatch` gained `ALLOCATED → ORDERING`). The batch closes when
    every debit is final and every order is confirmed.
64. **Transactional outbox** for partner calls (debits, subscriptions): written in the same
    transaction as the intent and dispatched with a lease (`FOR UPDATE SKIP LOCKED`) and backoff.
    Dead letters after 10 attempts. Partner results arriving before we recorded the request are
    retried by the webhook queue.
65. **Fund order rejection is left to ops** (M8 console): the order is REJECTED and audited, the
    batch stays ORDERING, and the ledger keeps the money IN_TRANSIT_TO_FUND (it sits at the fund's
    collection account, never with us). **[confirm]** the operational procedure with the fund
    manager.
66. **Round-ups inside an in-flight debit are frozen:** reversals (`REVERSAL_IN_SWEEP`) and unlink
    cancellations skip them, so the ledger can't release more than was debited. Netting is still
    #55.
67. **Scheduler:** a BullMQ job scheduler fires `SWEEP_CRON` in `TZ_BUSINESS` (Friday 09:00 Harare).
    The batch is unique per business week, so duplicate or concurrent runs are harmless (tested).
    Ops can trigger or resume via `POST /admin/v1/sweeps/run`.
68. **Allocation dust:** if a user's share is under one micro-unit, only the cash leg is posted
    (no zero-unit holding). Unrealistic at a US$1 minimum, but handled.

## 2026-11-29 — M7

69. **One fund in Phase 1:** `FUND_ID` if set, else the earliest active fund. Sweeps, portfolio,
    fund info and withdrawals all use it.
70. **Portfolio figures:** units = ledger `FUND_UNITS_HELD`; value = units × latest stored price,
    rounded down; **net invested** = cents that bought units − cents paid out by redemptions;
    gain/loss = value − net invested, labelled "not guaranteed". Pending withdrawals reserve units
    (`redeemableUnits` excludes them).
71. **Historical returns** come from stored daily prices: for 30/90/365 days, the latest price at
    least that old vs the latest price; null when there's no history. Always labelled historical,
    with the risk disclosure (CLAUDE.md rule 5).
72. **Withdrawals:**
    - **Request:** PIN plus a required `Idempotency-Key` (scoped per user). A replay returns the
      original; the same key for a different request → 422.
    - **Amount → units:** rounded up to cover the amount, capped at redeemable units. Withdraw-all
      takes every redeemable unit.
    - **Minimum:** `MIN_WITHDRAWAL_CENTS` (US$1), except withdraw-all.
    - **Destination:** the user's own active linked source only (tier rule).
    - **Concurrency:** units are reserved under a per-user lock, so concurrent requests can't
      over-redeem (tested).
73. **No custody on the way out:** the redemption asks the fund to pay the user's linked account
    directly. The ledger posts the units leg when the fund confirms; the payout is recorded on
    the withdrawal (`payoutCents` = fund's confirmed amount).
74. **Failure handling:**
    - **Redemption rejected:** the withdrawal FAILs and the reserved units are released (nothing
      was redeemed).
    - **Payout failed after redemption:** the withdrawal FAILs with `needsOpsAction` in
      `GET /admin/v1/withdrawals`; the fund owes the user that payout. Ops procedure TBD with the
      fund. **[confirm]**
75. **Investor register:** redemptions use the omnibus investor reference (Q3 default).
76. **AML:** withdrawing more than 80% of holdings within 7 days of buying units raises
    `LARGE_WITHDRAWAL_AFTER_INVESTMENT` (alert only).
77. **Goals are display-only:** progress = portfolio value / target, capped at 100%; at most
    10 goals per user.
78. **Activity timeline** merges round-ups, sweep debits, units bought and withdrawals, newest
    first, with a timestamp + id cursor.

## 2026-12-01 — M8

79. **Admin sign-in = personal token + TOTP code → 8 h session.** This is the second factor that
    COMPLIANCE_SECURITY.md requires now.
    - **Codes:** RFC 6238 authenticator codes, ±1 step of clock drift, never accepted twice.
    - **Lockout:** after 5 failed attempts in 15 minutes; failures are audited.
    - **Revocation:** sessions are JWTs, but the role and active flag are re-read on every request,
      so revocation is immediate. Raw tokens no longer work on the API.
    - **Console:** keeps the session in an httpOnly, SameSite=strict cookie.
    - **SSO** replaces the token step once the organisation's IdP is chosen. **[confirm]** which IdP.
    - **Optional `ADMIN_IP_ALLOWLIST`.**
80. **Reconciliation is two daily reports** (`RECON_CRON`, 06:30 Harare):
    - **FUND_ORDERS:** the fund statement for the previous business date vs the orders we recorded
      as confirmed that day (new `fund_orders.confirmed_at`). Matched by partner reference on type,
      status, amount and units. Breaks: MISSING_AT_PARTNER, MISSING_ON_PLATFORM, AMOUNT/UNITS/
      STATUS/TYPE_MISMATCH.
    - **PENDING_REQUESTS:** debits/orders without a result after `RECON_STALE_HOURS` are checked
      with the partner. A final answer is applied (self-healing a lost webhook); otherwise
      STALE_DEBIT / STALE_ORDER.
      Re-running a date updates its report: breaks that no longer occur become AUTO_CLEARED, and
      RESOLVED breaks keep their resolution. Ops can run any date from the console. Resolving needs a
      reason and is audited.
81. **The mock fund dates confirmations and statements on the Harare business date** (as a
    Zimbabwean fund would), so statement dates line up with our business dates.
82. **AML rules now complete** (alerts only, deduplicated while open; thresholds configurable):
    - `TIER_LIMIT_EXCEEDED`: a sweep was capped or blocked by the tier limit (the block itself is
      `planUserSweep`).
    - `FREQUENT_LINK_CHANGES`: more than 4 link/unlink actions in 30 days.
    - `TOPUP_ABOVE_NORM`: top-up ≥ 5× the user's average weekly round-ups and ≥ US$20.
    - `PEP_MATCH`: approved, flagged for enhanced due diligence.
    - `SANCTIONS_MATCH`: never auto-approved; the case is held as NEEDS_REVIEW.
    - Existing: MANY_SOURCES, DUPLICATE_IDENTITY, SHARED_ACCOUNT, LARGE_WITHDRAWAL_AFTER_INVESTMENT.
      Mock KYC: ID ending 8 → PEP hit, 7 → sanctions hit.
83. **AML decisions:** COMPLIANCE only. OPEN → ESCALATED / DISMISSED / REPORTED; ESCALATED →
    DISMISSED / REPORTED; final decisions are final. Every decision needs a reason. The STR export
    (unmasked identity, sources, debits, withdrawals, related alerts) needs a reason and is audited.
84. **Role matrix** (enforced by the API; the console only shows allowed actions):
    - READ_ONLY: view queues, batches, reconciliation, AML.
    - OPS: KYC decisions, unmask, sweep run/retry/resubmit, reconciliation run/resolve, tickets,
      audit log; not AML.
    - COMPLIANCE: KYC decisions, unmask, AML queue/decisions/export, reconciliation resolve, audit log.
    - ADMIN: everything.
85. **Batch ops actions:** "retry now" for a debit waiting for its 24 h retry; "re-submit" a
    rejected fund subscription (new order and idempotency key, same debits). Both need a reason
    and are audited. Superseded orders no longer block the batch from closing.
86. **Support:** `POST/GET /v1/support/tickets`. Ops replies set `first_response_at`; the
    acknowledgement SLA (1 working day) is tracked as 24 h and overdue tickets are flagged.
87. **Ledger accounts are created with `INSERT … ON CONFLICT DO NOTHING`.** Prisma's upsert raced
    when two transactions used a system account for the first time at once. Found by the full
    parallel suite: it also made a webhook job retry, and the retry mislabelled its transaction
    as a duplicate.
88. **Admin console** (Next.js 16, server components + server actions): the API is called
    server-side only; unmask/export results are shown once in the page, never put in URLs. The
    browser E2E (`pnpm --filter @roundup/admin e2e`) runs the acceptance flow on its own database
    and ports. It isn't in CI yet (needs a built stack and a browser), so it's planned for M10.

## 2026-12-01 — M9

89. **Expo SDK 58 with Expo Router** (`src/app`), built from the official blank TypeScript
    template and `expo install` versions. Isolated pnpm installs work (SDK 54+); no Metro monorepo
    config is needed. `docs.expo.dev` was added to the cloud environment's allowlist so the
    versioned docs could be followed.
90. **Onboarding is a strict sequence** decided by one pure function (`nextStep`): PIN →
    consents → KYC (→ waiting) → link wallet → home. Routes are split by sign-in state with
    `Stack.Protected`. The tabs layout redirects to the next missing step.
91. **Tokens:** the refresh token is bound to a per-install device id. 401 → a single shared
    refresh → retry; a failed refresh signs the user out. Android stores tokens in the keystore
    (expo-secure-store); the web build (tests only) uses session storage.
92. **Low data / low-end phones:**
    - **Weight:** text-only tab bar, no custom fonts or images, per-route bundles.
    - **Requests:** one per screen open/refresh, with timeouts.
    - **Offline:** the last good copy of Home/Activity/Fund is shown with its time.
    - **Uploads:** KYC photos at 50% JPEG quality.
93. **Linking UX with mock partners:** the mock's consent URL is a non-routable `.invalid` host,
    so the app doesn't open it; real partners' consent pages open in the system browser.
94. **CORS is opt-in on the API** (`CORS_ORIGINS`), only for the web build used in tests and
    demos. Native apps don't need it.
95. **Fund prices:** the price the fund actually dealt at (subscriptions and redemptions)
    replaces any earlier price stored for that day. Found by the M9 journey test: Home valued a
    holding at a seeded price (US$4.08) while the fund paid US$4.09. The journey test now checks
    the value shown equals the payout.
96. **The M9 acceptance test runs on the web build** (react-native-web, same code) because no
    Android emulator is available here. It uses a phone viewport against a fresh stack. On-device
    checks of the Android build (camera for KYC, keystore, back button) are still to do. **[confirm]**
    who runs the device test pass before the pilot.
97. **No employer channel (2026-12-01).** This is a personal product: one person, their own wallet
    and their own money. The starter spec's employer pilot channel (HR admins inviting staff,
    aggregate dashboards) was only a way to acquire users, and it would have added company
    accounts and an extra party with access to participation data. Removed from PRD §10 and M10,
    and the unused `employers`, `employer_admins` and `employer_invites` tables are dropped by
    migration `drop_employer_channel`. People download the app and sign up themselves. If a pilot
    cohort needs tracking later, a plain invite or campaign code on sign-up is enough.
98. **Name match on payment sources (2026-12-01).** Found by the M10 security review: the
    `name_check` column was never set. The wallet adapter now returns the holder's name if the
    partner shares it, compared with the KYC name ignoring case, accents, punctuation and word
    order; a missing middle name is allowed if at least two words agree. A mismatch is refused
    and the partner link revoked, with an AML alert. No name from the partner → linked and flagged
    for review (`COMPLIANCE_SECURITY.md`: "else flag for review"). **[confirm]** the rule with the
    wallet partners, and whether a mismatch should go to manual review instead of being refused.
99. **Account closure and data export (2026-12-01).** `GET /v1/me/export` returns everything we
    hold (ID number masked, as the file may be stored insecurely). `POST /v1/me/close` (PIN)
    needs zero units and no collection or withdrawal in flight, so no money is left with the fund
    that the user can no longer reach. It unlinks every source at the partner, revokes sessions and
    blocks sign-in with the same phone. Nothing is erased yet: financial records must be kept, and
    the retention period for personal data is an open question. **[confirm]** retention period
    and whether a closed account may be reopened.
100.  **Fee disclosure (2026-12-01).** Config text `FEE_DISCLOSURE`, shown before the first
      investment (link screen), in Settings and on the fund screen. The default makes no claim
      about a platform fee. **[confirm]** wording once Q6 (transfer fees) and Q9 (revenue model)
      are answered.
101.  **Security headers (2026-12-01).** Written as a small middleware instead of adding helmet:
      a JSON API needs only a few headers. Responses are `no-store` because they carry personal and
      financial data. HSTS only in staging/production, where TLS terminates in front of the API.
102.  **Least-privilege runtime DB role (2026-12-01).** Migrations run as the schema owner; the API
      connects as a separate role with no UPDATE/DELETE/TRUNCATE on `audit_logs` and
      `journal_entries`, no DDL (so it cannot disable the append-only triggers) and no access to
      `_prisma_migrations`. Grants live in a SQL function from a migration, so tests exercise them;
      `scripts/db-app-role.sh` creates or refreshes the role after each deploy. Local dev and tests
      still connect as the owner (simpler), and a test runs the checks as the runtime role.
103.  **CI runs secret scanning and the browser tests (2026-12-01).** gitleaks (pinned image)
      scans full history. The admin and mobile end-to-end tests run in their own job after the
      main checks, with Playwright installed in CI only (pinned to the version used here);
      screenshots are uploaded as an artifact.
104.  **Weekly sweep at 100,000 users (2026-12-01).** The load test (`docs/LOAD_TEST.md`) found
      the sweep would not finish at scale. Changes:
      - **Outbox:** drains continuously instead of 50 messages per 5-second poll (about 2.5 h for
        100k debits), with `OUTBOX_CONCURRENCY` calls in parallel.
      - **Planning:** `SWEEP_PLAN_CONCURRENCY` users at once.
      - **Order readiness:** "anything still in flight?" is an indexed probe, not a load of every
        debit after each debit result (quadratic).
      - **Allocation:** after the fund confirms, units are allocated in chunks of 2,000 users per
        transaction (one transaction would exceed the transaction time limit). It is resumable: the
        split is computed from the stored order, so a retry or the daily reconciliation finishes
        where it stopped without double-posting.
      - **Ledger:** writes journals in bulk (`postMany`).
      - **Indexes:** missing ones added (debit lookups by partner reference and by user/month).
        Pool size and concurrencies are config (`DATABASE_POOL_SIZE`, `OUTBOX_*`, `WEBHOOK_CONCURRENCY`,
        `NOTIFY_CONCURRENCY`).
105.  **Dead letters are visible and can be retried (2026-12-01).** A partner outage longer than
      about 1.5 h dead-letters outgoing calls, and webhooks that fail 5 times are parked. The console
      Overview shows waiting and failed counts. `POST /admin/v1/ops/requeue` (OPS, reason, audited)
      puts them back; this is safe because handlers are idempotent and partner calls reuse their
      idempotency keys (`docs/RUNBOOKS.md`).
106.  **Alerting lives in the API (2026-12-01).** The hosting and monitoring stack isn't chosen
      yet, so the platform evaluates its own alert rules (13 rules: sweep, partner queues,
      reconciliation, customer service levels) and posts to a webhook. That works with Slack,
      Teams or a pager with no other infrastructure. The same rules are exported to Prometheus
      (`/metrics`, token-protected) for when a stack exists. Rules fire only when someone must act:
      e.g. a batch waiting for its scheduled 24 h retries is normal. Alert payloads carry counts and
      ids only. **[confirm]** the ops channel or paging tool and who is on call.
107.  **Backups are encrypted with age to a public key (2026-12-01).** The machine that takes
      backups can't decrypt them; the private key is only needed for restores. The restore drill is
      a script that checks ledger integrity, so it gets run rather than skipped.
108.  **Partner conformance kit (2026-12-01).** Real partner APIs aren't available, so instead
      of guessing at adapters we wrote down, as executable suites, what the platform needs from
      any wallet or fund partner (`packages/conformance`, `docs/PARTNER_INTEGRATION.md`). Each
      partner gets a small harness for its sandbox. Missing capabilities, such as no holder name or
      no transaction webhooks, are declared and reported, not hidden. CI runs the suites against
      the mock partners so the mock stays an honest stand-in.
109.  **Push for updates, SMS for security (2026-12-01).** Informational messages go by push to
      signed-in devices and fall back to SMS when there is no working token: invested, collection
      failed, KYC result, withdrawal paid or failed. Security messages always go by SMS so they
      reach the phone number: sign-in code, new device, PIN locked, account closed. Reasons: the
      load test showed 100,000 SMS a week, and push is free. Push text shows on the lock screen,
      so it never contains amounts or balances. Tokens are stored encrypted per device; a token
      moves with the phone if another account signs in there; tokens the push service rejects are
      dropped. Android uses the Expo push service (FCM underneath); `PUSH_ADAPTER=off` returns to
      SMS only. **[confirm]** the SMS fallback for users who decline notifications (cost).
110.  **Self-hosted crash reporting (2026-12-01).** App crashes and render errors are posted to
      `POST /v1/client-errors`, instead of a third-party crash service, while the data-hosting
      region is open (Q8). The app trims reports, and the server scrubs them again (emails, phone
      and ID numbers, tokens). Install ids are stored only as keyed hashes. Reports are grouped in
      the console (App errors), raise APP_CRASHES on a spike, and are deleted after 90 days.
      Native crashes that kill the JavaScript runtime before it can report are not captured; a
      native crash SDK (e.g. Sentry) can replace this once hosting is decided.
111.  **Android release configuration (2026-12-01).** EAS build profiles `preview` (APK for device
      tests) and `production` (app bundle to the Play internal track, auto-incremented version
      code). The API address comes from EAS environments, not the repository. The manifest is
      limited to camera, internet, notifications and vibrate: the location, contacts, audio,
      overlay and legacy storage permissions that libraries add are removed. App backup is off
      (tokens and cached balances must not land in cloud backups). `docs/RELEASE_ANDROID.md`.
112.  **Pilot metrics from operational data, aggregates only (2026-12-02).** The PRD's success
      metrics are computed from the platform's own tables, with no analytics SDK in the app and
      no new tracking. Definitions are in `docs/PILOT_METRICS.md`, as executable SQL in
      `PilotMetricsService` and tested against a hand-calculated data set:
      - "active" means round-ups were collected in the previous 4 weeks;
      - "3 months" is 13 weeks;
      - "1 working day" skips weekends and configured public holidays;
      - the cost per transaction uses configured unit costs until fees are agreed.
        **[confirm]** these definitions with the product owner before the first pilot report.
