# Open Questions (need partner, legal or business answers)

Until answered, implement behind config with the safest default and mark code `// OPEN-QUESTION: <id>`.

| ID | Question | Safe default for now |
| --- | --- | --- |
| Q1 | Do wallet/bank partners provide transaction webhooks, polling APIs, or neither? | Support both behind `WalletAdapter` |
| Q2 | Can partners debit a user under a standing mandate for weekly sweeps? | Assume yes, via mandate; fallback = user-approved push payment each week |
| Q3 | Does the fund hold one omnibus account (we keep sub-ledger) or register each user as an investor? | Support both; default per-user `registerInvestor` disabled |
| Q4 | What registrations does the platform itself need with SECZim / RBZ? | Behave as a non-custodial tech provider |
| Q5 | How are ZiG transactions handled (ignore, convert at official rate, or separate ZiG fund)? | Ignore ZiG in Phase 1 |
| Q6 | Transfer fees and taxes (e.g. IMTT) on sweeps — who pays, any waiver? | Show estimated fee; minimum sweep US$1 |
| Q7 | Exact KYC tier limits and documents required by partners/regulators | Use defaults in `COMPLIANCE_SECURITY.md` |
| Q8 | Data hosting location requirements | Configurable region; no hard-coded provider |
| Q9 | Revenue model at launch: fee share, subscription, or both? | Fee display configurable; no subscription billing in Phase 1 |
| Q10 | Brand name and visual identity | `APP_NAME` env var, neutral theme |
| Q11 | Withdrawal service level the fund can commit to | Show "usually within 1 working day" |
