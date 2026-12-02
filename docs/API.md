# API (v1) — initial contract

Base path `/v1`. JSON. Auth: `Authorization: Bearer <access token>` unless marked public.
Sensitive actions also require header `X-PIN-Token` (short-lived token from PIN verification).
All POSTs that create money movement accept `Idempotency-Key`. Errors: `{ "error": { "code", "message" } }`.
Amounts in responses: `amountCents` (integer) and `amountDisplay` (string, e.g. "US$3.55").

## Auth and profile
| Method | Path | Notes |
| --- | --- | --- |
| POST | /auth/otp/request | public; phone; rate-limited |
| POST | /auth/otp/verify | public; returns access + refresh tokens |
| POST | /auth/pin | set PIN (first time) |
| POST | /auth/pin/verify | returns X-PIN-Token |
| POST | /auth/refresh | rotate tokens |
| GET | /me | profile, KYC tier, limits |
| POST | /me/consents | accept terms/risk/data consent versions |
| GET | /me/export | all data held about the user, JSON (ID number masked) |
| POST | /me/close | close the account (PIN): needs zero units and nothing in flight; unlinks all sources |
| PUT | /me/push-token | register this device's push token (informational notifications) |
| DELETE | /me/push-token | stop push to this device (sign-out) |
| POST | /client-errors | app crash report (public, rate-limited, scrubbed) |

## KYC
| POST | /kyc | submit details + document upload references |
| GET | /kyc | status |
| POST | /kyc/uploads | presigned upload URL for ID/selfie |

## Payment sources
| GET | /sources | list |
| POST | /sources | start linking (provider, account) → returns partner consent URL/flow ID |
| POST | /sources/{id}/confirm | complete link after partner consent; the holder name must match the KYC name (422 `NAME_MISMATCH`) |
| DELETE | /sources/{id} | unlink (PIN) |

## Round-ups and settings
| GET | /roundups?status=&cursor= | list |
| GET | /roundups/summary | this week pending, cap remaining, next sweep date |
| GET | /settings/roundup | |
| PUT | /settings/roundup | multiplier, weeklyCapCents, topupCents, paused |

## Portfolio
| GET | /portfolio | units, latest price, value, invested, gain/loss |
| GET | /activity?cursor= | unified timeline |
| GET | /fund | fund details, licence, custodian, historical returns (labelled), fee disclosure |
| GET/POST/PUT/DELETE | /goals | savings goals |

## Withdrawals
| POST | /withdrawals | amountCents or all=true, destinationSourceId (PIN, Idempotency-Key) |
| GET | /withdrawals/{id} | status |

## Support
| POST | /support/tickets | category, message |
| GET | /support/tickets | |

## Partner webhooks (public, signature-verified)
| POST | /webhooks/wallet/{provider} | transaction events, debit results, consent events |
| POST | /webhooks/fund/{fundId} | order confirmations, prices, payout results |
| POST | /webhooks/kyc/{provider} | KYC results |

## Admin (`/admin/v1`, admin auth + role)
Users, KYC queue/decisions, batches (list, detail, retry with reason), reconciliation reports,
AML alerts, audit log, tickets. Every admin write is audited.
Ops queues: `GET /ops/queues` (waiting/failed partner calls and webhooks), `POST /ops/requeue`
(OPS; reason) retries everything that failed after an outage. `GET /ops/alerts`: alerts firing now, with runbooks. `GET /app-errors`, `GET /app-errors/{fingerprint}`: app
crash reports grouped by cause. `GET /pilot?days=`: pilot success metrics (aggregates only;
`docs/PILOT_METRICS.md`).

## Monitoring
`GET /metrics` (no `/v1` prefix): Prometheus metrics; disabled unless `METRICS_TOKEN` is set,
then requires `Authorization: Bearer <token>`. See `docs/MONITORING.md`.

## Generated reference

The authoritative, code-generated OpenAPI document is `docs/openapi.json`
(`pnpm --filter @roundup/api openapi`; CI fails if it is stale). In non-production
environments the API also serves Swagger UI at `/docs`.

## Admin console

`/admin/v1/*` requires a console session: `POST /admin/v1/auth/session` with email, personal
token and a 6-digit authenticator code (create admins with
`pnpm --filter @roundup/api admin:create --email … --name … --role OPS|COMPLIANCE|ADMIN|READ_ONLY`).
The Next.js console (`apps/admin`, port 3000) signs in the same way; set `ADMIN_API_URL` to the API.
