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

### Open items for the product owner

- M5's "example week (US$3.55)" isn't defined in the PRD; please supply the transactions.
- Confirm the **[confirm]** decisions in `DECISIONS.md` (#7–#10, #15).
