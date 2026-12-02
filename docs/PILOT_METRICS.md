# Pilot metrics

The PRD's success metrics, computed from data the platform already holds. They are shown in the
console (**Pilot metrics**) and available from `GET /admin/v1/pilot?days=<n>`.

**Data rules**

- **Aggregates only:** no names, phone numbers or per-person rows. Sign-up month is the finest
  breakdown.
- **No extra tracking:** no analytics SDK in the app, no events beyond what running the service
  already records.
- **Time zone:** business time (`TZ_BUSINESS`, Harare).

## Definitions

| PRD metric                                              | How it's measured                                                                                                                                                                                                                                                                                                                                     |
| ------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| % of signed-up users who complete KYC and link a source | **Funnel by sign-up month:** signed up → set a PIN → accepted terms → verified (KYC tier ≥ 1) → linked an account (ever) → first round-ups collected (a successful sweep debit). Headline: linked ÷ signed up. "Signed up → investing" uses the last step.                                                                                            |
| % active after 3 months                                 | **Retention:** of users who linked an account, the share from whom round-ups were collected in the 4 weeks before week 4, 8 and 13 after sign-up (13 weeks ≈ 3 months). Only users who signed up at least that long ago count ("eligible"). A collection that failed doesn't count.                                                                   |
| Average weekly sweep per user                           | **Per batch:** total successfully collected ÷ users collected from, for the last 12 weekly batches. The headline is the same over all 12. Users whose collection failed or rolled over are excluded and shown separately.                                                                                                                             |
| Withdrawal paid within 1 working day (%)                | **On time:** paid no later than the same time on the next working day after the request; requests made on a weekend or public holiday are due by the end of the next working day. Shown with median and 90th-percentile time to pay, failed withdrawals, and requests still unpaid after their deadline. Public holidays come from `PUBLIC_HOLIDAYS`. |
| Cost per sweep transaction                              | (partner debit attempts × `COST_PER_DEBIT_USD` + SMS sent × `COST_PER_SMS_USD` + push sent × `COST_PER_PUSH_USD`) ÷ successful collections. Until the fees are agreed (OPEN_QUESTIONS Q6/Q9), the unit costs are empty and the page shows the counts only. Fund fees are reflected in the unit price and aren't included.                             |
| Complaints per 1,000 users and resolution time          | **Complaints:** tickets opened ÷ users signed up × 1,000. Shown with the share acknowledged within 1 working day, and median and 90th-percentile times to first response and to resolution.                                                                                                                                                           |

**Time windows**

- The funnel and retention always cover everything since launch, so cohorts stay comparable.
- Weekly sweeps cover the last 12 batches.
- Withdrawals, complaints and costs follow the selected window (since launch, or the last 7, 30
  or 90 days).

**Headline tiles**

- people signed up (and closed accounts);
- signed up → investing;
- active after 3 months;
- average weekly sweep per user;
- money in the fund: units held, from the ledger, valued at the latest fund price.

## Caveats

- **Small numbers:** early in the pilot, percentages swing widely. The page always shows the
  counts behind each percentage (e.g. "1/2").
- **Test accounts:** accounts created for testing in production count like everyone else.
  Keep them out of production.
- **Retention ignores top-ups:** a user who paused round-ups but kept a weekly top-up is active
  (money was collected). A user with no spending that week isn't.
- **Holidays:** the "1 working day" measures depend on `PUBLIC_HOLIDAYS` being kept up to date
  (**[confirm]** the list each year).
