# Product Requirements — Phase 1 (Round-Ups MVP)

## Goal

Let a Zimbabwean with a mobile wallet or bank account invest spare change automatically in a licensed
US-dollar money market fund, see it grow, and withdraw it at any time.

## Users

| User | Description |
| --- | --- |
| Retail user | Adult with a mobile money wallet or bank account, Android smartphone |
| Employer admin | HR contact at a pilot employer who invites staff (pilot channel) |
| Ops staff (internal) | Reviews KYC, monitors batches, resolves failures, handles complaints |
| Compliance officer (internal) | Reviews AML alerts, exports reports |

## Phase 1 scope

### 1. Onboarding
- Sign up with phone number + OTP; set a 4–6 digit PIN (stored hashed).
- Capture name, date of birth, national ID number, ID photo and selfie (sent to KYC adapter).
- Accept terms, risk disclosure ("returns are not guaranteed; value can go down") and data consent.
- Must be 18+. Under-18 sign-ups are rejected.
- KYC tiers limit monthly investment (see `COMPLIANCE_SECURITY.md`).

**Acceptance:** a user cannot link a payment source or invest until KYC status is `APPROVED` (or the
configured lower tier allows it); every consent is stored with version and timestamp.

### 2. Link a payment source
- Link one or more sources: mobile wallet (e.g. EcoCash, OneMoney, InnBucks) or bank account.
- User grants (a) transaction-read consent and (b) a debit mandate for weekly sweeps, via the
  partner's consent flow.
- User can unlink a source; pending round-ups from it are cancelled.

**Acceptance:** linking requires partner-confirmed consent; mandate and consent IDs are stored.

### 3. Round-up rules
- Only **outgoing USD payments** from linked sources are eligible in Phase 1.
- Round-up = next whole dollar minus amount. Whole-dollar payments → 0.
  - US$2.60 → US$0.40; US$1.00 → US$0.00; US$12.30 → US$0.70
- **Multiplier:** user chooses ×1 (default) to ×5.
- **Weekly cap:** user-set, default US$20, max set by KYC tier.
- **Fixed top-up:** optional weekly amount (US$1–US$50).
- **Pause/resume** anytime. While paused, no new round-ups accrue.
- Excluded: incoming payments, reversals, transfers between the user's own linked sources, fees.
- Reversed transactions reverse their pending round-up if not yet swept.
- ZiG transactions: ignored in Phase 1 (see `OPEN_QUESTIONS.md`).

**Acceptance:** domain unit tests cover all examples above, multiplier, cap, pause, reversal and
duplicate transaction events.

### 4. Weekly sweep and investment
- Every Friday (configurable cron, Africa/Harare time) the system totals each user's pending round-ups
  + top-up, applies caps, and if ≥ minimum sweep (default US$1.00) instructs the partner to debit the user.
- Successful debits are aggregated into one fund subscription order per batch.
- When the fund confirms units at the day's price, units are allocated to each user pro rata.
- Below-minimum totals roll over to next week.
- Failed debit (e.g. insufficient balance): retry once after 24h, then roll over; notify user.

**Acceptance:** batch is idempotent (re-running never double-debits); allocation of units sums exactly
to units issued (rounding remainder handled per `DATA_MODEL.md`).

### 5. Balance and history
- Home screen: current value (units × latest price), total invested, gain/loss, this week's pending.
- Activity list: round-ups, sweeps, units bought, withdrawals, with statuses.
- Fund info: fund name, manager, licence number, custodian, latest price, past returns labelled
  "historical, not guaranteed", link to fund documents.
- Savings goals: name, target amount, progress (display only; all money is in one fund holding).

### 6. Withdrawals
- User requests an amount (or "withdraw all") to a linked wallet/bank.
- System converts to units, sends redemption to the fund adapter; payout goes from the fund to the user.
- Target: paid within 1 working day; status visible in app.
- Requires PIN.

**Acceptance:** cannot withdraw more than redeemable value; partial failures are reconciled and visible.

### 7. Notifications
- SMS/push for: OTP, KYC result, weekly sweep result, withdrawal status, failed debit, security events.

### 8. Support and complaints
- In-app "Get help" creates a ticket with category; ops sees it in admin console; response-time timer.

### 9. Admin console (internal)
- Users search (masked data), KYC review queue, payment sources, round-up and ledger view per user.
- Batches: status, totals, failures, manual retry (with reason, audited).
- Reconciliation reports vs partner statements.
- AML alerts queue, audit log viewer, complaint tickets.
- Role-based access: `OPS`, `COMPLIANCE`, `ADMIN`, `READ_ONLY`.

### 10. Employer pilot channel
- Employer admin uploads/invites staff by phone number; staff get an invite SMS with a code.
- Employer sees only aggregate participation numbers, never individual balances.

## Out of scope (Phase 1)

Loyalty points, airtime conversion, iOS, USSD/WhatsApp channels, ZiG transactions, multiple funds,
referral programmes (permanently out of scope), any guaranteed-return product.

## Success metrics (pilot)

- % of invited users who complete KYC and link a source
- % active after 3 months
- Average weekly sweep per user
- Withdrawal paid within 1 working day (%)
- Cost per sweep transaction
- Complaints per 1,000 users and resolution time
