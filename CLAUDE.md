# CLAUDE.md — Round-Up Investing Platform

Read this file first, then the documents in `docs/` in this order:
`PRD.md` → `ARCHITECTURE.md` → `DATA_MODEL.md` → `API.md` → `INTEGRATIONS.md` → `COMPLIANCE_SECURITY.md` → `MILESTONES.md` → `OPEN_QUESTIONS.md`.

## What we are building

A mobile-first platform for Zimbabwe that turns small, scattered value into investments in a licensed
US-dollar money market fund.

- **Phase 1 (build now):** round-ups. Each eligible wallet or bank payment is rounded up to the next
  US dollar. The difference accrues as a pending round-up and is swept weekly into the fund.
- **Phase 2 (design for, do not build):** loyalty points → fund units or exchange-bought shares.
- **Phase 3 (design for, do not build):** unused airtime/data → fund units.

The platform is a **technology and distribution layer**. Licensed partners (wallet/bank, fund manager,
custodian) hold and move all customer money. **Our systems never hold customer money.** We record
instructions, confirmations and balances mirrored from partners.

Working name: `roundup-platform`. The brand name is not decided — keep it configurable
(`APP_NAME` env var), never hard-code it.

## Non-negotiable rules

1. **Money is never a float.** Store cash as integer US cents (`bigint`). Store fund units as
   `numeric(24,6)`. Use a decimal library (e.g. `decimal.js`) for any unit/price maths.
2. **Double-entry ledger.** Every balance change is a balanced journal entry (see `DATA_MODEL.md`).
   Balances are derived from ledger entries, never edited directly.
3. **Idempotency everywhere money moves.** Every outbound partner request carries an idempotency key;
   every inbound webhook is deduplicated by partner event ID.
4. **No custody.** Never create a flow where funds settle into an account controlled by us.
5. **No guaranteed returns, no referral payouts.** Do not build any feature that promises a fixed return
   or pays users for recruiting others. Display returns only as historical, labelled "not guaranteed".
6. **Partners behind adapters.** All partner calls go through interfaces in `INTEGRATIONS.md`.
   Ship working **mock adapters** first; real partner APIs are not yet available.
7. **Audit everything.** Money, KYC, admin and consent actions write to an append-only audit log.
8. **Secrets and personal data:** never log PINs, OTPs, full ID numbers, tokens or full phone numbers.
   Mask in logs. Encrypt sensitive fields at rest.
9. **Ask, don't guess, on regulated behaviour.** If a requirement in `OPEN_QUESTIONS.md` blocks you,
   implement behind a config flag with the safest default and leave a `// OPEN-QUESTION:` comment.

## Tech stack (default — change only with a written reason in `docs/DECISIONS.md`)

- **Language:** TypeScript (strict) everywhere, Node.js LTS
- **Monorepo:** pnpm workspaces + Turborepo
- **API:** NestJS (REST, OpenAPI generated from code)
- **Database:** PostgreSQL 16, Prisma ORM, migrations committed
- **Jobs/queues:** Redis + BullMQ (batch sweeps, retries, reconciliation)
- **Mobile app:** React Native (Expo), Android first
- **Admin console:** Next.js (internal ops: users, KYC review, batches, reconciliation, audit)
- **Channels later:** USSD and WhatsApp gateways (interfaces only in Phase 1)
- **Testing:** Vitest/Jest for unit, Supertest for API, Testcontainers for Postgres/Redis
- **Local dev:** Docker Compose (postgres, redis, api, admin, mock-partners)

## Repository layout (target)

```
apps/
  api/            NestJS backend
  admin/          Next.js ops console
  mobile/         Expo React Native app
  mock-partners/  Simulated wallet, fund manager, KYC and SMS services (HTTP + webhooks)
packages/
  domain/         Pure business logic: round-up rules, ledger, money/units maths (no I/O)
  adapters/       Partner adapter interfaces + mock and (later) real implementations
  shared/         Types, validation schemas (zod), constants
  config/         eslint, tsconfig, prettier presets
docs/             Specs (this pack)
```

## Commands (create these)

- `pnpm install`
- `pnpm dev` — run everything via Docker Compose + watch mode
- `pnpm test` — all tests
- `pnpm lint` / `pnpm typecheck`
- `pnpm db:migrate` / `pnpm db:seed`

## Cloud sessions (Claude Code on the web)

- Docker Hub rate-limits anonymous pulls here, so Docker Compose / Testcontainers images may fail to pull.
  Use the native services instead: run `scripts/dev-services.sh` (starts PostgreSQL 16 + Redis 7,
  creates role/db `roundup`/`roundup`, matching `.env.example`).
- Testcontainers-based tests should fall back to `DATABASE_URL` / `REDIS_URL` when Docker is unavailable.

## Working style

- Follow `MILESTONES.md` in order. Finish a milestone (tests green, docs updated) before the next.
- Put business rules in `packages/domain` with exhaustive unit tests (round-up edge cases, ledger balance).
- Small, reviewable commits with clear messages.
- Record architecture decisions in `docs/DECISIONS.md` (date, decision, reason).
- Update `docs/API.md` if endpoints change.

## Definition of done (every milestone)

- Lint, typecheck and tests pass in CI
- New money logic has unit tests, including failure and retry paths
- Ledger invariants hold (sum of every journal = 0)
- No secrets or personal data in logs or fixtures
- Docs updated
