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
