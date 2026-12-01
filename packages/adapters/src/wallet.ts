import { JsonClient } from './http.js';
import { parseEnvelope, verifyWebhook } from './webhook-signing.js';

/** A partner transaction (docs/INTEGRATIONS.md). Amounts are integer cents. */
export interface PartnerTransaction {
  partnerEventId: string;
  sourceRef: string;
  direction: 'OUT' | 'IN';
  amountCents: number;
  currency: 'USD' | 'ZWG';
  kind: 'PAYMENT' | 'TRANSFER' | 'FEE' | 'REVERSAL';
  reversesEventId?: string;
  occurredAt: string;
  counterparty?: string;
}

export type WalletEvent =
  | { eventId: string; type: 'TRANSACTION'; occurredAt: string; transaction: PartnerTransaction }
  | {
      eventId: string;
      type: 'DEBIT_RESULT';
      occurredAt: string;
      partnerRef: string;
      status: 'SUCCEEDED' | 'FAILED';
      failureReason?: string;
    }
  | { eventId: string; type: 'CONSENT_REVOKED'; occurredAt: string; sourceRef: string }
  | { eventId: string; type: 'UNKNOWN'; occurredAt: string; rawType: string };

export interface WalletAdapter {
  provider: string;
  startLink(input: {
    userRef: string;
    account: string;
  }): Promise<{ flowId: string; redirectUrl?: string }>;
  completeLink(flowId: string): Promise<{
    sourceRef: string;
    consentRef: string;
    mandateRef: string;
    maskedAccount: string;
    /** Account holder's name as the partner knows it, if the partner shares it (name match). */
    holderName?: string;
  }>;
  revokeLink(sourceRef: string): Promise<void>;
  /** OPEN-QUESTION: Q1 — for partners without webhooks. */
  fetchTransactions?(sourceRef: string, since: Date): Promise<PartnerTransaction[]>;
  requestDebit(input: {
    sourceRef: string;
    mandateRef: string;
    amountCents: number;
    idempotencyKey: string;
    destination: 'FUND_COLLECTION';
    reference: string;
  }): Promise<{ partnerRef: string; status: 'ACCEPTED' | 'REJECTED' }>;
  getDebitStatus(partnerRef: string): Promise<'PENDING' | 'SUCCEEDED' | 'FAILED'>;
  /** Verifies signature + timestamp (throws if invalid). `body` is the raw request body string. */
  parseWebhook(headers: Record<string, string | string[] | undefined>, body: unknown): WalletEvent;
}

export interface MockPartnersOptions {
  baseUrl: string;
  webhookSecret: string;
  timeoutMs?: number;
}

const rawBodyOf = (body: unknown): string => {
  if (typeof body === 'string') return body;
  if (Buffer.isBuffer(body)) return body.toString('utf8');
  throw new TypeError('parseWebhook expects the raw request body (string or Buffer)');
};

/** WalletAdapter backed by the `apps/mock-partners` HTTP service. */
export class MockPartnersWalletAdapter implements WalletAdapter {
  readonly provider = 'MOCK';
  private readonly http: JsonClient;

  constructor(private readonly opts: MockPartnersOptions) {
    this.http = new JsonClient({ baseUrl: opts.baseUrl, timeoutMs: opts.timeoutMs ?? 10_000 });
  }

  startLink(input: { userRef: string; account: string }) {
    return this.http.post<{ flowId: string; redirectUrl?: string }>('/wallet/links', input);
  }

  completeLink(flowId: string) {
    return this.http.post<{
      sourceRef: string;
      consentRef: string;
      mandateRef: string;
      maskedAccount: string;
      holderName?: string;
    }>(`/wallet/links/${encodeURIComponent(flowId)}/complete`);
  }

  async revokeLink(sourceRef: string): Promise<void> {
    await this.http.delete(`/wallet/sources/${encodeURIComponent(sourceRef)}`);
  }

  async fetchTransactions(sourceRef: string, since: Date): Promise<PartnerTransaction[]> {
    const res = await this.http.get<{ transactions: PartnerTransaction[] }>(
      `/wallet/sources/${encodeURIComponent(sourceRef)}/transactions?since=${encodeURIComponent(since.toISOString())}`,
    );
    return res.transactions;
  }

  requestDebit(input: Parameters<WalletAdapter['requestDebit']>[0]) {
    return this.http.post<{ partnerRef: string; status: 'ACCEPTED' | 'REJECTED' }>(
      '/wallet/debits',
      input,
    );
  }

  async getDebitStatus(partnerRef: string) {
    const res = await this.http.get<{ status: 'PENDING' | 'SUCCEEDED' | 'FAILED' }>(
      `/wallet/debits/${encodeURIComponent(partnerRef)}`,
    );
    return res.status;
  }

  parseWebhook(headers: Record<string, string | string[] | undefined>, body: unknown): WalletEvent {
    const raw = rawBodyOf(body);
    const { eventId } = verifyWebhook({ secret: this.opts.webhookSecret, headers, rawBody: raw });
    const env = parseEnvelope(raw);
    const d = env.data;
    switch (env.type) {
      case 'wallet.transaction':
        return {
          eventId,
          type: 'TRANSACTION',
          occurredAt: env.occurredAt,
          transaction: d as unknown as PartnerTransaction,
        };
      case 'wallet.debit.succeeded':
      case 'wallet.debit.failed':
        return {
          eventId,
          type: 'DEBIT_RESULT',
          occurredAt: env.occurredAt,
          partnerRef: String(d.partnerRef),
          status: env.type === 'wallet.debit.succeeded' ? 'SUCCEEDED' : 'FAILED',
          ...(d.failureReason ? { failureReason: String(d.failureReason) } : {}),
        };
      case 'wallet.consent.revoked':
        return {
          eventId,
          type: 'CONSENT_REVOKED',
          occurredAt: env.occurredAt,
          sourceRef: String(d.sourceRef),
        };
      default:
        return { eventId, type: 'UNKNOWN', occurredAt: env.occurredAt, rawType: env.type };
    }
  }
}

export { rawBodyOf };
