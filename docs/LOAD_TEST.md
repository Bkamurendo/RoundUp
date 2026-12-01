# Weekly sweep load test (M10)

**Question:** can one weekly sweep collect, invest and allocate for 100,000 users correctly and
in reasonable time?

**Answer:** yes. A batch of 100,000 users closed **about 17 minutes** after the sweep started,
with every money invariant holding. Getting there needed several changes to the sweep
(DECISIONS #104); the first attempt would have taken hours.

## How to run

```bash
scripts/dev-services.sh                                  # Postgres 16 + Redis 7
LOAD_USERS=100000 pnpm --filter @roundup/api load:sweep  # ~20 min; LOAD_USERS=1000 for a quick check
```

The test (`apps/api/load/sweep.load.ts`) uses the isolated test database, which is reset on every
run, and writes `apps/api/load-result-<users>.json`. It is not part of `pnpm test` or CI.

1. It generates the users in bulk with SQL. Each user has:
   - a KYC tier-1 profile and an encrypted phone number;
   - an active mock wallet with a debit mandate;
   - three pending round-ups of 40–99 cents, with their ledger accruals.
2. It runs the real weekly sweep (`SweepService.runWeeklySweep`) against the in-process mock
   partners, which answer over HTTP and send signed webhooks back:
   - **Wallet:** confirms each debit 200 ms after the request.
   - **Fund:** confirms the order 500 ms after the request.
3. It waits for the batch to close, then checks the invariants.

## Results (final run)

| Phase                                                                   | Time from sweep start |
| ----------------------------------------------------------------------- | --------------------- |
| Planning (100,000 debit instructions, round-ups linked, outbox written) | 14 min 32 s           |
| Debits sent to the wallet and settled (overlaps planning)               | +6 s after planning   |
| Fund order placed and confirmed                                         | +4 s                  |
| Units allocated to 100,000 users, ledger posted, SMS sent; batch CLOSED | +1 min 57 s           |
| **Total**                                                               | **16 min 39 s**       |

| Invariant                                   | Result                                   |
| ------------------------------------------- | ---------------------------------------- |
| Users debited / partner debit requests      | 100,000 / 100,000 (exactly one per user) |
| Amount debited = pending round-ups          | US$208,502.81 = US$208,502.81            |
| Fund orders                                 | 1 subscription for the whole batch       |
| Units issued = units allocated              | 207,458.757207 = 207,458.757207          |
| Unbalanced journals                         | 0                                        |
| Left in "pending round-ups" or "in transit" | 0                                        |
| Round-ups not swept / users without units   | 0 / 0                                    |
| "Invested" SMS sent                         | 100,000                                  |

**Environment:**

- **Machine:** a 4 vCPU / 16 GB cloud container, with PostgreSQL 16 and Redis 7 on the same
  machine.
- **One Node.js process** runs the API (workers included), the mock partners and the test harness
  together, and it was the bottleneck (one core fully used). Production runs the API on its own
  instances, so expect equal or better times there.

## What the load test found and fixed

| Run (100k users unless stated)                            | Total        | Bottleneck                                                                                                        |
| --------------------------------------------------------- | ------------ | ----------------------------------------------------------------------------------------------------------------- |
| Original code, 1,000 users                                | 103 s        | Outbox sent 50 calls per 5-second poll: about **2.5 hours** of debit calls at 100k                                |
| After outbox, planning and allocation fixes, 10,000 users | 119 s        | Planning got slower per user as data grew: missing indexes (debit lookups by partner reference and by user/month) |
| First 100k run                                            | 29 min       | Every debit result queued on the batch lock; the mock partner's webhook log was scanned linearly                  |
| **Final 100k run**                                        | **16.6 min** | Planning, limited by CPU in the single test process                                                               |

**Changes (all covered by the existing sweep tests, plus a new interrupted-allocation test):**

1. **Outbox:** drains continuously in batches of `OUTBOX_BATCH_SIZE`, running
   `OUTBOX_CONCURRENCY` calls in parallel. It's still safe across instances (leases with
   `SKIP LOCKED`).
2. **Planning:** runs `SWEEP_PLAN_CONCURRENCY` users in parallel. Each user's plan is its own
   transaction under that user's lock.
3. **Order readiness:**
   - "Is anything still in flight?" is an indexed probe, checked first without the batch lock.
   - It used to load every debit of the batch after every debit result: quadratic, about 10¹⁰
     row reads at 100k.
4. **Allocation:**
   - It used to be one transaction for the whole batch. That is far over Prisma's 5-second
     transaction limit at this size, so the order would never have been allocated.
   - Now it runs in chunks of 2,000 users. It is resumable: a retried webhook or the daily
     reconciliation finishes from where it stopped, and nobody is allocated twice.
5. **Ledger:** `postMany` writes journals with a constant number of statements instead of three
   queries per entry.
6. **Indexes:**
   - `debit_instructions (partner_ref)` and `(user_id, created_at)`;
   - `unit_allocations (user_id)`, `fund_orders (fund_id, partner_ref)` and
     `refresh_tokens (user_id)`.
7. **SMS:** looked up in bulk and sent with `NOTIFY_CONCURRENCY` in parallel.

## Limits and next steps

- **Real partner throughput is unknown.** The mock answers in 200–500 ms with unlimited
  concurrency. A wallet that rate-limits debits (e.g. 50 per second) would make collection take
  about 35 minutes at 100k; tune `OUTBOX_CONCURRENCY` to the partner's limit. **[confirm]** rate
  limits with each partner (OPEN_QUESTIONS Q1/Q2).
- **SMS throughput:** 100,000 messages is a provider question (rate and cost). Consider a weekly
  in-app summary instead of an SMS per user. **[confirm]** with the product owner.
- **Planning runs in one process.** Past about 250k users, split planning across instances (e.g.
  per user-id range). Collection and allocation already run in parallel.
- **Not measured:** API latency for users while a sweep runs. The sweep uses up to
  `DATABASE_POOL_SIZE` connections. Run sweeps on a worker instance separate from the
  user-facing API (`WORKERS_ENABLED=false` on API nodes).
