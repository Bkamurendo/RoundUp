# Monitoring and alerting

The platform pages ops itself. There's no need to watch the console to notice a stuck sweep or a
partner outage.

## How it works

- **Alert rules live in the API** (`apps/api/src/monitoring/alerts.service.ts`), evaluated from
  the database. The same rules feed four places:
  1. **Notifications:** every `ALERT_CRON` (default every 5 minutes), the API posts changes to
     `ALERT_WEBHOOK_URL`:
     - **FIRING** when a rule starts;
     - **STILL_FIRING** every `ALERT_REPEAT_HOURS` (default 4) while it lasts;
     - **RESOLVED** when it clears.

     The JSON body has a `text` field, so Slack and Teams incoming webhooks work as they are. The
     structured `alerts` array suits paging tools. State is kept in `ops_alerts`, so restarts
     don't re-page. A failed delivery is retried on the next run. Without a webhook URL, alerts
     are only logged.

  2. **Prometheus:** `GET /metrics` exposes `roundup_alert_active{code,severity}` (1 while
     firing). The endpoint is off unless `METRICS_TOKEN` is set, and requires
     `Authorization: Bearer <token>`.
  3. **Admin console:** the Overview lists active alerts with their runbook (API:
     `GET /admin/v1/ops/alerts`).
  4. **Rules file:** `ops/prometheus/alerts.yml` adds API-level alerts (instance down, error rate,
     latency, partner queue growth). Use either Prometheus or the webhook for the platform alerts,
     not both, to avoid double pages.
- **Logs:** set `LOG_FORMAT=json` in staging and production for one JSON object per line.
  Personal data is masked before logging (CLAUDE.md rule 8).
- **Alert content:** only counts, ages and internal ids, never names, phone numbers or amounts per
  person. Alerts go to chat tools.

## Alert rules

| Code                     | Severity | Fires when                                                                                                                                                                                                             | Runbook               |
| ------------------------ | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------- |
| `SWEEP_MISSING`          | critical | An hour after `SWEEP_CRON`, no batch exists for the week (and someone was linked before then)                                                                                                                          | RUNBOOKS §1           |
| `SWEEP_STUCK`            | critical | `ALERT_SWEEP_HOURS` (6) after the sweep, the batch is still planning, has debits in flight, an unconfirmed fund order, or a partly allocated order. Waiting only for scheduled 24 h retries is normal and doesn't fire | RUNBOOKS §1           |
| `OUTBOX_DEAD_LETTERS`    | critical | A partner call gave up after 10 attempts                                                                                                                                                                               | RUNBOOKS §2           |
| `OUTBOX_BACKLOG`         | warning  | A partner call has been due for `ALERT_BACKLOG_MINUTES` (15) and not sent                                                                                                                                              | RUNBOOKS §2           |
| `WEBHOOK_DEAD_LETTERS`   | critical | A partner webhook failed processing 5 times                                                                                                                                                                            | RUNBOOKS §2           |
| `WEBHOOK_BACKLOG`        | warning  | A webhook has been waiting for processing for 15+ minutes                                                                                                                                                              | RUNBOOKS §2           |
| `STALE_PARTNER_REQUESTS` | warning  | A debit or fund order has had no partner result for `RECON_STALE_HOURS` (24)                                                                                                                                           | RUNBOOKS §3           |
| `RECON_BREAKS_OPEN`      | warning  | Any open reconciliation break                                                                                                                                                                                          | RUNBOOKS §3           |
| `RECON_NOT_RUN`          | warning  | No reconciliation for `ALERT_RECON_MAX_AGE_HOURS` (26)                                                                                                                                                                 | RUNBOOKS §3           |
| `PAYOUTS_FAILED`         | critical | A withdrawal payout failed after units were redeemed (the user's money is with the fund)                                                                                                                               | Console → Withdrawals |
| `WITHDRAWALS_DELAYED`    | warning  | A withdrawal is unpaid after `ALERT_WITHDRAWAL_HOURS` (48)                                                                                                                                                             | Console → Withdrawals |
| `TICKETS_OVERDUE`        | warning  | A complaint hasn't been acknowledged within 24 h                                                                                                                                                                       | Console → Tickets     |
| `KYC_REVIEW_OVERDUE`     | warning  | A KYC case has waited for manual review for 48+ hours                                                                                                                                                                  | Console → KYC         |
| `APP_CRASHES`            | warning  | More than `ALERT_CRASHES_PER_HOUR` (20) app crashes in the last hour                                                                                                                                                   | Console → App errors  |

## Metrics

| Metric                                  | Labels                               | Meaning                                                     |
| --------------------------------------- | ------------------------------------ | ----------------------------------------------------------- |
| `roundup_alert_active`                  | `code`, `severity`                   | 1 while the rule fires                                      |
| `roundup_queue_messages`                | `queue` (outbox, webhooks), `status` | Partner calls and webhooks waiting or failed                |
| `roundup_http_request_duration_seconds` | `method`, `route`, `status`          | Request latency (route templates, never raw paths with ids) |
| `roundup_process_*`, `roundup_nodejs_*` |                                      | CPU, memory, event loop lag, garbage collection             |

## App errors

The mobile app reports crashes and screens that fail to render to `POST /v1/client-errors`,
scrubbed of personal data on the phone and again on the server. Console → **App errors** groups
them by cause, with counts, affected installs, app versions and the latest stack trace. Reports
are deleted after 90 days (daily housekeeping job).

## Backups and the restore drill

`scripts/backup.sh` (`docs/RUNBOOKS.md` §4):

- **backup:** `pg_dump` encrypted with [age](https://age-encryption.org) for a public key. The
  backup host can't decrypt its own backups. The private key is kept offline or in the secret
  manager, never on the backup host.
- **drill:** decrypts a backup, restores it into a scratch database and checks:
  - every journal balances;
  - no failed migrations;
  - the append-only triggers and the balanced-journal check are present.

  It reports the restore time and the data-loss window (time since the last audit entry), then
  drops the scratch database. It exits non-zero on any failure, including a tampered file or the
  wrong key.

Run `backup` on a schedule from the hosting platform (at least daily; **[confirm]** the retention
period and region, Q8). Run `drill` before the pilot and then quarterly, and record the results.

## Setup checklist (staging and production)

1. `LOG_FORMAT=json`; ship logs to the log store.
2. `ALERT_WEBHOOK_URL` pointing at the ops channel or paging tool.
3. Optionally `METRICS_TOKEN`, with Prometheus scraping `/metrics` using it (job `roundup-api`) and
   `ops/prometheus/alerts.yml` loaded.
4. An uptime check on `GET /v1/health` from outside the hosting network.
5. Daily `scripts/backup.sh backup`, and a first `drill`.
6. Workers (`WORKERS_ENABLED=true`) on at least one instance: the alert check runs there.
