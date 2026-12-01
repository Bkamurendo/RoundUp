# Partner Integrations (Adapters)

Real partner APIs are **not yet available**. Build the interfaces below, a **mock implementation** of
each, and `apps/mock-partners` (an HTTP service that simulates partner behaviour and sends signed
webhooks). Real adapters are added later per partner without changing domain code.

## WalletAdapter (mobile money operators and banks)

```ts
interface WalletAdapter {
  provider: string;                                   // 'MOCK' | 'ECOCASH' | 'ONEMONEY' | 'INNBUCKS' | 'BANK_X'
  startLink(input: { userRef: string; account: string }): Promise<{ flowId: string; redirectUrl?: string }>;
  completeLink(flowId: string): Promise<{ sourceRef: string; consentRef: string; mandateRef: string; maskedAccount: string;
    holderName?: string }>;                         // holder name, if shared, for the KYC name match
  revokeLink(sourceRef: string): Promise<void>;
  fetchTransactions?(sourceRef: string, since: Date): Promise<PartnerTransaction[]>; // if partner has no webhooks
  requestDebit(input: { sourceRef: string; mandateRef: string; amountCents: number; idempotencyKey: string;
                        destination: 'FUND_COLLECTION'; reference: string }): Promise<{ partnerRef: string; status: 'ACCEPTED' | 'REJECTED' }>;
  getDebitStatus(partnerRef: string): Promise<'PENDING' | 'SUCCEEDED' | 'FAILED'>;
  parseWebhook(headers: Record<string,string>, body: unknown): WalletEvent; // verifies signature, throws if invalid
}

type PartnerTransaction = { partnerEventId: string; sourceRef: string; direction: 'OUT' | 'IN';
  amountCents: number; currency: 'USD' | 'ZWG'; kind: 'PAYMENT' | 'TRANSFER' | 'FEE' | 'REVERSAL';
  reversesEventId?: string; occurredAt: string; counterparty?: string };
```

## FundAdapter (fund manager)

```ts
interface FundAdapter {
  getPrice(date: string): Promise<{ pricePerUnit: string; priceDate: string }>;
  submitSubscription(input: { amountCents: number; idempotencyKey: string; batchRef: string }): Promise<{ partnerRef: string }>;
  submitRedemption(input: { investorRef: string; units: string; payoutDestination: PayoutDestination;
                            idempotencyKey: string }): Promise<{ partnerRef: string }>;
  getOrder(partnerRef: string): Promise<{ status: 'PENDING'|'CONFIRMED'|'REJECTED'; units?: string; price?: string }>;
  getStatement(date: string): Promise<FundStatementLine[]>;          // for reconciliation
  registerInvestor?(user: InvestorDetails): Promise<{ investorRef: string }>; // if per-user register needed (OPEN-QUESTION)
  parseWebhook(headers: Record<string,string>, body: unknown): FundEvent;
}
```

## KycAdapter

```ts
interface KycAdapter {
  submit(input: { userRef: string; fullName: string; dob: string; idNumber: string;
                  idImageRef: string; selfieRef: string }): Promise<{ caseRef: string }>;
  getResult(caseRef: string): Promise<{ status: 'APPROVED'|'REJECTED'|'NEEDS_REVIEW'; reason?: string }>;
  parseWebhook(headers: Record<string,string>, body: unknown): KycEvent;
}
```

## NotificationAdapter

```ts
interface NotificationAdapter {
  sendSms(to: string, template: string, vars: Record<string,string>): Promise<void>;
  sendPush?(deviceToken: string, title: string, body: string): Promise<void>;
}
```

## Mock partner behaviour (apps/mock-partners)

- Wallet mock: generates random realistic USD transactions for linked test users
  (bread US$2.60, kombi US$1.00, groceries US$12.30, ZESA US$9.20 …), plus occasional reversals,
  ZiG transactions and duplicate webhook deliveries. Debits succeed by default; configurable failure
  rate and "insufficient funds" for specific test phone numbers.
- Fund mock: price starts at US$1.000000 and drifts slightly daily; confirms orders after a delay;
  pays redemptions after a delay; produces daily statements; configurable rejection.
- KYC mock: approves by default; test ID numbers ending in `0` → REJECTED, ending in `9` → NEEDS_REVIEW.
- All webhooks HMAC-SHA256 signed with a shared secret; include `X-Event-Id` and `X-Timestamp`.
- Admin endpoints on the mock to trigger scenarios in tests (e.g. `POST /mock/scenarios/debit-failure`).

## Webhook rules

Verify HMAC and timestamp (±5 min), dedupe by event ID, store raw payload, return 2xx quickly,
process in a queue. Unknown event types are stored and ignored, not errors.
