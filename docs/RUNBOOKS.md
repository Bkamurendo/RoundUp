# Operations runbooks

For the ops team running the pilot. Each runbook says how to notice the problem, what is safe to
do, and what never to do.

**Ground rules for every incident**

- **We never hold customer money.** We record instructions and partner confirmations. Fixing an
  incident never means moving money ourselves: the wallet, fund manager or custodian does that,
  and we record what they report.
- **Never edit balances or the ledger.** Balances come from the ledger, which is append-only.
  The database rejects changes. A correction is a new, reviewed adjustment journal shipped as
  code, never a manual SQL update.
- **Every action in the console needs a reason and is audited.** Write a reason someone else
  will understand later, e.g. "EcoCash outage 09:10–10:40, confirmed by partner, retrying".
- **Retrying is safe.** Every partner call carries an idempotency key, and every webhook is
  de-duplicated by its event id. Retrying a debit or order never charges anyone twice.
- **Escalate to compliance** if a customer's money may be wrong or late beyond the stated service
  level. **[confirm]** when the regulator or partners must be told, and by whom.

**Where to look**

| What                                                         | Where                                                                        |
| ------------------------------------------------------------ | ---------------------------------------------------------------------------- |
| Work queues, partner queues, recent batches                  | Console → Overview                                                           |
| Weekly sweep batches: debits by status, retries, fund orders | Console → Sweeps → batch                                                     |
| Reconciliation reports and breaks                            | Console → Reconciliation                                                     |
| Withdrawals whose payout failed                              | Console → Withdrawals                                                        |
| Who did what                                                 | Console → Audit log                                                          |
| API health                                                   | `GET /v1/health`                                                             |
| Logs                                                         | API logs, which are masked (no PINs, OTPs, tokens, full phone or ID numbers) |

Schedules (Harare time, configurable):

- **Weekly sweep:** `SWEEP_CRON`, default Fridays 09:00.
- **Reconciliation:** `RECON_CRON`, default daily 06:30.
- **Failed debits:** retried once after `DEBIT_RETRY_HOURS` (default 24 h).

---

## 1. Failed or stuck weekly sweep

**Normal life of a batch:** OPEN (planning) → DEBITING (collecting from wallets) → ORDERING
(one subscription to the fund) → ALLOCATED (units shared out) → CLOSED. A 100,000-user batch
closed in about 17 minutes in the load test (`docs/LOAD_TEST.md`).

**Signs**

- The batch is not CLOSED by midday Friday, or no batch exists for this week.
- The Overview shows failed partner calls, or the batch shows debits stuck in SENT.
- A fund order is REJECTED.

**Steps**

1. **No batch this week:** the scheduler did not run, e.g. the API was down at 09:00. Open
   Sweeps and press **Run this week's sweep**. It is idempotent: running it twice never creates
   a second batch or a second debit for anyone.
2. **Batch stuck in OPEN:** planning was interrupted. Run the sweep again; it resumes with the
   users not yet planned.
3. **Stuck in DEBITING.** The order waits until no debit is in flight (PENDING or SENT).
   - **PENDING:** the calls haven't reached the wallet. Check Overview → Partner queues. If the
     wallet is down, follow **runbook 2**.
   - **SENT for hours:** the wallet hasn't reported the result. On the Reconciliation page,
     press **Run reconciliation**. It asks the wallet for each stale debit (older than
     `RECON_STALE_HOURS`) and applies the answer. Debits still pending appear as
     `STALE_DEBIT` breaks: chase the partner.
4. **Failed debits are expected** (insufficient funds, mandate cancelled). Each is retried once
   after 24 h, then its round-ups roll over to next week. The batch can close without them. If the
   partner confirms the cause is fixed, press **Retry now** on the debit (reason required).
5. **Stuck in ORDERING with a REJECTED order.** The collected money is at the fund's collection
   account and stays "in transit" for those users. No units are allocated.
   - Ask the fund manager why the order was rejected.
   - Once they confirm it can be accepted, press **Re-submit** on the order (reason required). The
     batch then allocates and closes.
   - Never re-submit without the fund manager's confirmation.
6. **Stuck in ALLOCATED or ORDERING after the order was CONFIRMED:** allocation stopped part-way
   (e.g. a restart). Allocation is resumable: run reconciliation, which finishes incomplete
   allocations (`resumedAllocations` in the report). Users are never allocated twice.
7. Users whose debit failed get an SMS automatically. For delays affecting many users, agree a
   message with the product owner.

**Never:** instruct debits to a different account, change debit amounts, or create fund orders
outside the platform.

---

## 2. Partner outage (wallet, fund manager, KYC, SMS)

**How the platform behaves:**

- **Calls to partners** (debits, fund orders, redemptions) wait in the outbox and retry with
  backoff for about 1.5 hours (10 attempts). After that they are marked failed (dead letters):
  nothing is lost.
- **Webhooks we couldn't process** are retried 5 times, then marked failed; partners also
  re-send.
- **Pending debit and order results** are checked by the daily reconciliation.

**Signs**

- **Overview → Partner queues:** the waiting count grows and the oldest waiting call is getting
  older; failed counts appear.
- **Users:** linking, withdrawing or verifying fails with "The provider is unavailable, try
  again" (`PARTNER_UNAVAILABLE`).
- **SMS provider down:** sign-in codes don't arrive (OTP requests fail with an error), and
  notification rows show FAILED.

**Steps**

1. Confirm with the partner and note the start time. Don't restart the API repeatedly: the
   retries are already running.
2. **During the outage**, by partner:
   - **Wallet down on sweep day:** planning still runs; the debits wait. The batch stays in
     DEBITING and invests once the debits complete. Nobody is debited twice.
   - **Fund manager down:** the subscription waits. Users see their last known value. Withdrawals
     wait in REQUESTED.
   - **KYC provider down:** users can submit; their case stays "being checked" until results
     arrive.
   - **SMS down:** users can't sign in on a new device. Post a status message on the agreed
     channels.
3. **When the partner is back:**
   1. On Overview, if anything is failed, press **Retry all failed** with a reason. This puts
      dead-lettered calls and webhooks back in the queue (`POST /admin/v1/ops/requeue`, OPS
      role, audited).
   2. On Reconciliation, press **Run reconciliation** for today. It resolves debits and orders
      whose results were missed.
   3. Check the current sweep batch with **runbook 1**.
   4. Watch the waiting count fall to 0.
4. Record the incident: times, affected flows and actions taken (the audit log has the console
   actions).

**Never:** ask users to pay the fund directly, or mark a debit successful without the partner's
confirmation.

---

## 3. Reconciliation break

Reconciliation runs daily (`RECON_CRON`). It compares our fund orders with the fund manager's
statement, and checks requests still waiting for a partner result. Each difference is a **break**
on the Reconciliation page, and the Overview counts open breaks.

| Break                 | Meaning                                                            | First action                                                                                                           |
| --------------------- | ------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------- |
| `AMOUNT_MISMATCH`     | Same order, different cash amount                                  | Compare with the fund statement line. If the fund is wrong, ask them to correct it; if we are, escalate to engineering |
| `UNITS_MISMATCH`      | Same order, different units                                        | As above; units affect every user in that batch                                                                        |
| `MISSING_AT_PARTNER`  | We have a confirmed order the fund doesn't list                    | Ask the fund manager. Possible lost order or a statement cut-off; re-run tomorrow before escalating                    |
| `MISSING_ON_PLATFORM` | The fund lists an order we don't have                              | Ask the fund manager which order it is. Never create one by hand: escalate                                             |
| `STATUS_MISMATCH`     | Status differs (e.g. we have it confirmed, they have it rejected)  | Get the fund's written status; escalate                                                                                |
| `TYPE_MISMATCH`       | Subscription vs redemption differ                                  | Escalate immediately (likely a partner data error)                                                                     |
| `STALE_DEBIT`         | A debit has had no result for longer than `RECON_STALE_HOURS`      | Chase the wallet partner with the partner reference                                                                    |
| `STALE_ORDER`         | A fund order has had no result for longer than `RECON_STALE_HOURS` | Chase the fund manager with the partner reference                                                                      |

**Steps**

1. Open the break. It shows expected (ours) and actual (partner) values and the partner
   reference.
2. Check the partner's statement or portal for that reference. Gather evidence (statement line,
   partner email) and note where it is stored.
3. Decide:
   - **Partner error:** ask them to correct it. The next run will show the break gone. Resolve
     the old break with a reason quoting their confirmation.
   - **Timing** (statement cut-off, late webhook): re-run reconciliation the next day. Resolve
     once it matches.
   - **Our error:** escalate to engineering. A correction is a reviewed adjustment journal,
     never a manual edit. Resolve the break only after the correction is deployed, and reference
     it.
4. If customer balances were wrong or late, tell compliance. They decide on customer contact and
   any reporting. **[confirm]** reporting duties with the fund manager and counsel.
5. Breaks open for more than 2 working days are reviewed in the weekly ops meeting.

**Never:** resolve a break just to clear the queue: the reason is audited. Never adjust a user's
balance directly.

---

## 4. Deploy and database duties

- **Migrations run as the schema owner.** The API connects as the least-privilege runtime role.
  After every `pnpm db:migrate`, run `scripts/db-app-role.sh` (it re-grants privileges on new
  tables). The runtime role cannot update or delete the audit log or the ledger, and cannot
  change the schema.
- **Backups** use `scripts/backup.sh backup`. It is age-encrypted to a public key, so the backup
  host can't read its own backups; the private key is kept elsewhere. **[confirm]** the
  provider, region (Q8) and retention period.
- **Restore drill** before the pilot, then quarterly: `scripts/backup.sh drill` (see
  `docs/MONITORING.md`). It restores into a scratch database, checks that every journal
  balances, that migrations are complete and that the append-only protections are in place,
  reports the restore time and data-loss window, then drops the scratch database. Record the
  output.
- **Alerts** reach ops through `ALERT_WEBHOOK_URL`; each alert names its runbook section
  (`docs/MONITORING.md`).
- **Secrets:** `DATA_ENCRYPTION_KEY`, the JWT secrets and `WEBHOOK_SHARED_SECRET` live in the
  secret manager, never in the repository; CI scans for secrets. Losing `DATA_ENCRYPTION_KEY`
  makes phone and ID numbers unreadable: keep an escrowed copy.

## Contacts

**[confirm]** Fill in before the pilot:

| Role                    | Name | How to reach |
| ----------------------- | ---- | ------------ |
| Ops on call             |      |              |
| Engineering on call     |      |              |
| Compliance officer      |      |              |
| Wallet partner support  |      |              |
| Fund manager operations |      |              |
| SMS provider support    |      |              |
