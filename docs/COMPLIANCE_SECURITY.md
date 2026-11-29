# Compliance and Security Requirements

These are engineering requirements, not legal advice. Final rules come from the partners' licences,
SECZim, the RBZ, the FIU and POTRAZ, confirmed by a lawyer. Make thresholds configurable.

## Regulatory model (assumed)

- Fund manager holds the investment licence; custodian holds fund assets.
- Wallet/bank partners move money under their licences.
- We are the technology/distribution provider. Our system must not hold or pool customer money.

## KYC tiers (defaults, configurable)

| Tier | Requirements | Monthly investment limit | Withdrawal |
| --- | --- | --- | --- |
| 0 | Phone verified only | US$0 (cannot invest) | n/a |
| 1 | Name, DOB, national ID number verified | US$100 | to linked source only |
| 2 | Tier 1 + ID image + selfie match | US$1,000 | to linked source only |

Users under 18 are rejected. Name on payment source must match KYC name (partner check if available;
else flag for review).

## AML monitoring (initial rules, configurable)

- Monthly investment exceeding tier limit → block + alert
- Many linked sources (> 3) or frequent link/unlink → alert
- Large withdrawal shortly after investment (e.g. > 80% within 7 days) → alert
- Top-ups far above round-up norm → alert
- Sanctions/PEP screening via KYC adapter where available
Alerts go to the compliance queue; decisions are audited. Support export for suspicious-transaction reporting.

## Data protection

- Collect only what is needed; record purpose and consent versions.
- Encrypt at rest: ID numbers, phone numbers, document references; TLS in transit.
- Mask personal data in admin views by default; unmasking requires a reason and is audited.
- Data retention policy configurable; account closure flow with data export and deletion where law allows
  (financial records retained as required).
- Host data in a region acceptable to the regulators (OPEN-QUESTION).

## Consumer protection

- Risk disclosure shown at sign-up and on the fund screen: returns not guaranteed; value can fall.
- Show fees clearly before first investment and in settings.
- No referral or recruitment rewards. No guaranteed returns. No countdown pressure tactics.
- Complaints: acknowledge within 1 working day; track to resolution.
- Show fund manager, licence number and custodian in app.

## Security

- OWASP ASVS level 2 as baseline; dependency scanning in CI; secret scanning.
- PIN: bcrypt/argon2 hash, 5 attempts then lock; OTP expiry 5 min, rate-limited.
- Device binding for refresh tokens; new-device login triggers SMS alert.
- Admin: SSO + 2FA, least-privilege roles, all actions audited.
- Append-only audit log (no UPDATE/DELETE permission for app DB user on audit table).
- Backups encrypted; restore tested.
