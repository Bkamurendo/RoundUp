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
