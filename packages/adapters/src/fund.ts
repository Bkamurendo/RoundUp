import { JsonClient } from './http.js';
import { type MockPartnersOptions, rawBodyOf } from './wallet.js';
import { parseEnvelope, verifyWebhook } from './webhook-signing.js';

export type PayoutDestination = { sourceRef: string; provider: string };

export interface FundStatementLine {
  partnerRef: string;
  type: 'SUBSCRIPTION' | 'REDEMPTION';
  amountCents: number;
  units: string;
  price: string;
  status: 'CONFIRMED' | 'REJECTED' | 'PENDING';
  date: string;
}

export interface InvestorDetails {
  userRef: string;
  fullName: string;
  dob: string;
}

export type FundEvent =
  | {
      eventId: string;
      type: 'ORDER_CONFIRMED';
      occurredAt: string;
      partnerRef: string;
      units: string;
      price: string;
    }
  | {
      eventId: string;
      type: 'ORDER_REJECTED';
      occurredAt: string;
      partnerRef: string;
      reason?: string;
    }
  | { eventId: string; type: 'PAYOUT_PAID'; occurredAt: string; partnerRef: string }
  | {
      eventId: string;
      type: 'PAYOUT_FAILED';
      occurredAt: string;
      partnerRef: string;
      reason?: string;
    }
  | {
      eventId: string;
      type: 'PRICE_PUBLISHED';
      occurredAt: string;
      priceDate: string;
      pricePerUnit: string;
    }
  | { eventId: string; type: 'UNKNOWN'; occurredAt: string; rawType: string };

export interface FundAdapter {
  getPrice(date: string): Promise<{ pricePerUnit: string; priceDate: string }>;
  submitSubscription(input: {
    amountCents: number;
    idempotencyKey: string;
    batchRef: string;
  }): Promise<{ partnerRef: string }>;
  submitRedemption(input: {
    investorRef: string;
    units: string;
    payoutDestination: PayoutDestination;
    idempotencyKey: string;
  }): Promise<{ partnerRef: string }>;
  getOrder(
    partnerRef: string,
  ): Promise<{ status: 'PENDING' | 'CONFIRMED' | 'REJECTED'; units?: string; price?: string }>;
  getStatement(date: string): Promise<FundStatementLine[]>;
  /** OPEN-QUESTION: Q3 — omnibus vs per-user register. Disabled by default. */
  registerInvestor?(user: InvestorDetails): Promise<{ investorRef: string }>;
  parseWebhook(headers: Record<string, string | string[] | undefined>, body: unknown): FundEvent;
}

/** FundAdapter backed by the `apps/mock-partners` HTTP service. */
export class MockPartnersFundAdapter implements FundAdapter {
  private readonly http: JsonClient;

  constructor(private readonly opts: MockPartnersOptions) {
    this.http = new JsonClient({ baseUrl: opts.baseUrl, timeoutMs: opts.timeoutMs ?? 10_000 });
  }

  getPrice(date: string) {
    return this.http.get<{ pricePerUnit: string; priceDate: string }>(
      `/fund/prices/${encodeURIComponent(date)}`,
    );
  }

  submitSubscription(input: Parameters<FundAdapter['submitSubscription']>[0]) {
    return this.http.post<{ partnerRef: string }>('/fund/subscriptions', input);
  }

  submitRedemption(input: Parameters<FundAdapter['submitRedemption']>[0]) {
    return this.http.post<{ partnerRef: string }>('/fund/redemptions', input);
  }

  getOrder(partnerRef: string) {
    return this.http.get<{
      status: 'PENDING' | 'CONFIRMED' | 'REJECTED';
      units?: string;
      price?: string;
    }>(`/fund/orders/${encodeURIComponent(partnerRef)}`);
  }

  async getStatement(date: string): Promise<FundStatementLine[]> {
    const res = await this.http.get<{ lines: FundStatementLine[] }>(
      `/fund/statements/${encodeURIComponent(date)}`,
    );
    return res.lines;
  }

  registerInvestor(user: InvestorDetails) {
    return this.http.post<{ investorRef: string }>('/fund/investors', user);
  }

  parseWebhook(headers: Record<string, string | string[] | undefined>, body: unknown): FundEvent {
    const raw = rawBodyOf(body);
    const { eventId } = verifyWebhook({ secret: this.opts.webhookSecret, headers, rawBody: raw });
    const env = parseEnvelope(raw);
    const d = env.data;
    const base = { eventId, occurredAt: env.occurredAt };
    const reason = d.reason ? { reason: String(d.reason) } : {};
    switch (env.type) {
      case 'fund.order.confirmed':
        return {
          ...base,
          type: 'ORDER_CONFIRMED',
          partnerRef: String(d.partnerRef),
          units: String(d.units),
          price: String(d.price),
        };
      case 'fund.order.rejected':
        return { ...base, type: 'ORDER_REJECTED', partnerRef: String(d.partnerRef), ...reason };
      case 'fund.payout.paid':
        return { ...base, type: 'PAYOUT_PAID', partnerRef: String(d.partnerRef) };
      case 'fund.payout.failed':
        return { ...base, type: 'PAYOUT_FAILED', partnerRef: String(d.partnerRef), ...reason };
      case 'fund.price.published':
        return {
          ...base,
          type: 'PRICE_PUBLISHED',
          priceDate: String(d.priceDate),
          pricePerUnit: String(d.pricePerUnit),
        };
      default:
        return { ...base, type: 'UNKNOWN', rawType: env.type };
    }
  }
}
