# Connecting a real partner

How to go from "a partner has shared API docs" to "the platform runs on their sandbox", using the
conformance kit in `packages/conformance`.

## 1. Questions to settle with the partner first

Each answer changes the adapter or a platform setting. Take this list to the first technical
call.

**Wallet or bank**

| Ask                                                                                        | Why it matters                                                        | Related            |
| ------------------------------------------------------------------------------------------ | --------------------------------------------------------------------- | ------------------ |
| Do you push transaction webhooks, offer polling, or both?                                  | Round-ups are built from the user's payments                          | Q1                 |
| Can you debit a user weekly under a standing mandate, to an account we name?               | The weekly sweep; the fallback is a user-approved push each week      | Q2                 |
| Is the debit destination fixed to the fund's collection account?                           | We must never be in the money flow (no custody)                       | CLAUDE.md rule 4   |
| Do debit requests take an idempotency key? Does a repeated key return the original result? | Retries must never charge twice                                       | Rule 3             |
| How do you sign webhooks (scheme, header names, clock tolerance)? Do you retry deliveries? | Webhook authentication and de-duplication                             | INTEGRATIONS.md    |
| Do you share the account holder's name at linking?                                         | KYC name match; without it, every link needs manual review            | DECISIONS #98      |
| What are the debit failure reasons and their codes?                                        | User messages and retry decisions                                     |                    |
| What are your rate limits for debit requests?                                              | Sets `OUTBOX_CONCURRENCY` (the 100k sweep sends one request per user) | LOAD_TEST.md       |
| What are your fees and taxes (e.g. IMTT) per debit?                                        | The fee disclosure                                                    | Q6, DECISIONS #100 |
| Is there a sandbox with test accounts, including one that fails debits?                    | Running the conformance suite                                         |                    |

**Fund manager**

| Ask                                                                 | Why it matters                                                        | Related |
| ------------------------------------------------------------------- | --------------------------------------------------------------------- | ------- |
| Omnibus account or per-investor register?                           | Whether `registerInvestor` is used                                    | Q3      |
| Order cut-off time and price date for subscriptions and redemptions | Sweep timing and the price shown                                      |         |
| Units precision and rounding rule                                   | Allocation assumes units × price ≈ amount within a cent, units ≤ 6 dp |         |
| Idempotency on orders; status query by reference                    | Safe retries; reconciliation                                          |         |
| Daily statement: format and when it's available                     | The daily reconciliation compares against it                          |         |
| Payout to the user's linked wallet: timing and failure handling     | Withdrawal service level                                              | Q11     |
| How do you sign webhooks?                                           | As for wallets                                                        |         |

## 2. Write the adapter

1. Add `packages/adapters/src/<partner>.ts` implementing `WalletAdapter` or `FundAdapter`
   (`docs/INTEGRATIONS.md`).
   - **Conversions:** convert to our types at the edge. Amounts are integer cents, units are
     strings with ≤ 6 dp, prices are strings with ≤ 8 dp.
   - **Webhooks:** `parseWebhook` verifies the partner's signature and freshness before reading
     anything, and returns `UNKNOWN` for event types we don't handle.
   - **Retries:** pass our idempotency key through unchanged.
   - **Secrets and personal data:** never log request bodies with account numbers or names.
2. Register it in `apps/api/src/adapters/adapters.module.ts` under a new `WALLET_ADAPTER` /
   `FUND_ADAPTER` value, with its credentials from config (never committed).
3. Unit-test the parsing and mapping with recorded sandbox payloads (anonymised).

## 3. Prove it with the conformance suite

The suites (`src/wallet.suite.ts`, `src/fund.suite.ts`) check what the platform relies on.

**Wallet suite:**

- linking is idempotent;
- the holder name matches the KYC name;
- debits are idempotent by key and report their result by webhook and by status query;
- failed debits carry a reason;
- altered, unsigned or replayed webhooks are rejected;
- purchases arrive as transactions;
- revoking a link stops debits.

**Fund suite:**

- a daily price is published;
- subscriptions and redemptions are idempotent;
- units × price matches the amount;
- status queries agree with webhooks;
- payouts are reported;
- the statement lists confirmed orders;
- webhook authentication works.

Steps:

1. Copy `packages/conformance/src/targets/mock.ts` to `targets/<partner>.ts` and implement the
   harness for their sandbox:
   - **Adapter:** construct it with sandbox credentials (from environment variables).
   - **`inbox`:** a `WebhookInbox` the sandbox can reach. Run it behind a tunnel and register its
     public URL with the partner.
   - **`newAccount()` / `failingAccount()`:** the partner's sandbox test accounts.
   - **`approveConsent()`:** automate the sandbox consent page, or prompt and wait while a person
     approves it.
   - **`spend()`:** if the sandbox can simulate purchases.
   - **`capabilities`:** what the partner actually supports. A missing capability is reported,
     not hidden: e.g. no holder name means every link goes to compliance review.
2. Run it:
   `CONFORMANCE_TARGET=<partner> pnpm --filter @roundup/conformance sandbox`
3. Every failure names the platform behaviour it would break. Fix the adapter, or record the
   partner limitation in `docs/DECISIONS.md` with the agreed workaround.
4. Then run the platform end to end on the sandbox: link, round-ups, a sweep, a withdrawal, and a
   reconciliation for the day.

`pnpm test` runs the same suites against the mock partners on every CI build, so the suites and
the mock stay in step. The kit was checked against a deliberately broken adapter: one that
ignored idempotency keys, returned the wrong holder name and accepted unsigned webhooks. The
suite failed all three checks.
