import {
  MockPartnersFundAdapter,
  MockPartnersKycAdapter,
  MockPartnersNotificationAdapter,
  MockPartnersWalletAdapter,
  type PartnerTransaction,
  verifyWebhook,
} from '@roundup/adapters';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { priceOn } from './fund.js';
import { buildServer } from './server.js';

const SECRET = 'test-webhook-secret';

interface Captured {
  url: string;
  headers: Record<string, string>;
  body: string;
  json: { type: string; data: Record<string, unknown> };
}

async function setup(overrides: Parameters<typeof buildServer>[0] = {}) {
  const received: Captured[] = [];
  const app = buildServer({
    webhookSecret: SECRET,
    apiWebhookUrl: 'http://platform.test/v1/webhooks',
    delays: { debitMs: 0, orderMs: 0, payoutMs: 0, kycMs: 0 },
    webhookSink: async (req) => {
      received.push({ ...req, json: JSON.parse(req.body) });
      return 200;
    },
    ...overrides,
  });
  const url = await app.listen({ port: 0, host: '127.0.0.1' });
  const opts = { baseUrl: url, webhookSecret: SECRET };
  return {
    app,
    url,
    received,
    wallet: new MockPartnersWalletAdapter(opts),
    fund: new MockPartnersFundAdapter(opts),
    kyc: new MockPartnersKycAdapter(opts),
    /** Wait until `n` webhooks have been captured (scheduled deliveries run on timers). */
    async waitFor(n: number, ms = 2000) {
      const until = Date.now() + ms;
      while (received.length < n) {
        if (Date.now() > until) throw new Error(`expected ${n} webhooks, got ${received.length}`);
        await new Promise((r) => setTimeout(r, 5));
      }
    },
  };
}

type Ctx = Awaited<ReturnType<typeof setup>>;

async function linked(t: Ctx, account = '0771234567') {
  const { flowId } = await t.wallet.startLink({ userRef: 'user-1', account });
  return t.wallet.completeLink(flowId);
}

describe('mock-partners', () => {
  let t: Ctx;
  beforeEach(async () => {
    t = await setup();
  });
  afterEach(() => t.app.close());

  it('serves a health check', async () => {
    const res = await t.app.inject({ method: 'GET', url: '/health' });
    expect(res.json()).toEqual({ status: 'ok', service: 'mock-partners' });
  });

  describe('wallet', () => {
    it('links a source with consent and mandate refs, idempotently', async () => {
      const { flowId, redirectUrl } = await t.wallet.startLink({
        userRef: 'u1',
        account: '0771234567',
      });
      expect(redirectUrl).toContain(flowId);
      const a = await t.wallet.completeLink(flowId);
      const b = await t.wallet.completeLink(flowId);
      expect(a).toEqual(b);
      expect(a).toMatchObject({ maskedAccount: '******4567' });
      expect(a.consentRef).toMatch(/^cns_/);
      expect(a.mandateRef).toMatch(/^mdt_/);
    });

    it('reports the holder name given at KYC (two test wallets: someone else / no name)', async () => {
      const id = '63-123456A42';
      await t.kyc.submit({
        userRef: 'u9',
        fullName: 'Tendai Moyo',
        dob: '1990-01-01',
        idNumber: id,
      });
      const named = async (account: string) =>
        t.wallet.completeLink((await t.wallet.startLink({ userRef: 'u9', account })).flowId);
      expect((await named('0771234567')).holderName).toBe('Tendai Moyo');
      expect((await named('0770000098')).holderName).toBe('Somebody Else');
      expect((await named('+263770000097')).holderName).toBeUndefined();
      expect((await linked(t)).holderName).toBeUndefined(); // user-1 never did KYC
    });

    it('rejects unknown flows with the standard error shape', async () => {
      await expect(t.wallet.completeLink('nope')).rejects.toMatchObject({
        status: 404,
        code: 'FLOW_NOT_FOUND',
      });
    });

    it('emits signed transaction webhooks the adapter can verify and parse', async () => {
      const src = await linked(t);
      await t.app.inject({
        method: 'POST',
        url: `/mock/wallet/sources/${src.sourceRef}/transactions`,
        payload: {
          transactions: [{ amountCents: 260 }],
          duplicateDeliveryRate: 0,
          duplicateTransactionRate: 0,
        },
      });
      expect(t.received).toHaveLength(1);
      const w = t.received[0]!;
      expect(w.url).toBe('http://platform.test/v1/webhooks/wallet/mock');
      const ev = t.wallet.parseWebhook(w.headers, w.body);
      expect(ev).toMatchObject({
        type: 'TRANSACTION',
        transaction: {
          sourceRef: src.sourceRef,
          amountCents: 260,
          direction: 'OUT',
          currency: 'USD',
          kind: 'PAYMENT',
        },
      });
      // Tampering breaks the signature.
      expect(() => t.wallet.parseWebhook(w.headers, w.body.replace('260', '261'))).toThrow(
        'BAD_SIGNATURE',
      );
    });

    it('generates a realistic mix, including reversals, ZiG and duplicate deliveries', async () => {
      const src = await linked(t);
      const res = await t.app.inject({
        method: 'POST',
        url: `/mock/wallet/sources/${src.sourceRef}/transactions`,
        payload: {
          count: 80,
          duplicateDeliveryRate: 0.2,
          duplicateTransactionRate: 0.1,
          reversalRate: 0.15,
          zigRate: 0.1,
        },
      });
      const body = res.json() as {
        transactions: PartnerTransaction[];
        duplicateDeliveries: number;
        duplicateTransactions: number;
      };
      expect(body.transactions).toHaveLength(80);
      expect(body.duplicateDeliveries).toBeGreaterThan(0);
      expect(body.duplicateTransactions).toBeGreaterThan(0);
      expect(t.received).toHaveLength(80 + body.duplicateDeliveries + body.duplicateTransactions);
      const kinds = new Set(body.transactions.map((x) => x.kind));
      expect(kinds.has('PAYMENT')).toBe(true);
      expect(kinds.has('REVERSAL')).toBe(true);
      expect(body.transactions.some((x) => x.currency === 'ZWG')).toBe(true);
      const reversal = body.transactions.find((x) => x.kind === 'REVERSAL')!;
      expect(body.transactions.some((x) => x.partnerEventId === reversal.reversesEventId)).toBe(
        true,
      );

      const eventIds = t.received.map((r) => r.headers['X-Event-Id']);
      expect(new Set(eventIds).size).toBe(80 + body.duplicateTransactions);

      // The scenario (amounts and kinds) is reproducible from the seed; ids are always fresh.
      await t.app.inject({ method: 'POST', url: '/mock/reset' });
      const again = await linked(t);
      expect(again.sourceRef).not.toBe(src.sourceRef);
      const replay = await t.app.inject({
        method: 'POST',
        url: `/mock/wallet/sources/${again.sourceRef}/transactions`,
        payload: {
          count: 80,
          duplicateDeliveryRate: 0.2,
          duplicateTransactionRate: 0.1,
          reversalRate: 0.15,
          zigRate: 0.1,
        },
      });
      const shape = (xs: PartnerTransaction[]) =>
        xs.map((x) => `${x.kind}:${x.currency}:${x.amountCents}`);
      expect(shape((replay.json() as { transactions: PartnerTransaction[] }).transactions)).toEqual(
        shape(body.transactions),
      );
    });

    it('serves transactions for polling partners (Q1)', async () => {
      const src = await linked(t);
      await t.app.inject({
        method: 'POST',
        url: `/mock/wallet/sources/${src.sourceRef}/transactions`,
        payload: { count: 5 },
      });
      expect(await t.wallet.fetchTransactions(src.sourceRef, new Date(0))).toHaveLength(5);
      expect(
        await t.wallet.fetchTransactions(src.sourceRef, new Date(Date.now() + 60_000)),
      ).toHaveLength(0);
    });

    it('debits are idempotent and confirmed by webhook', async () => {
      const src = await linked(t);
      const input = {
        sourceRef: src.sourceRef,
        mandateRef: src.mandateRef,
        amountCents: 355,
        idempotencyKey: 'sweep:b1:u1',
        destination: 'FUND_COLLECTION' as const,
        reference: 'b1',
      };
      const a = await t.wallet.requestDebit(input);
      const b = await t.wallet.requestDebit(input);
      expect(a).toEqual(b);
      expect(a.status).toBe('ACCEPTED');
      await t.waitFor(1);
      expect(t.received).toHaveLength(1);
      expect(t.wallet.parseWebhook(t.received[0]!.headers, t.received[0]!.body)).toMatchObject({
        type: 'DEBIT_RESULT',
        partnerRef: a.partnerRef,
        status: 'SUCCEEDED',
      });
      expect(await t.wallet.getDebitStatus(a.partnerRef)).toBe('SUCCEEDED');
    });

    it('fails debits for insufficient-funds test accounts and forced scenarios', async () => {
      const poor = await linked(t, '0771234599');
      const d1 = await t.wallet.requestDebit({
        sourceRef: poor.sourceRef,
        mandateRef: poor.mandateRef,
        amountCents: 100,
        idempotencyKey: 'k1',
        destination: 'FUND_COLLECTION',
        reference: 'r',
      });
      await t.waitFor(1);
      expect(t.wallet.parseWebhook(t.received[0]!.headers, t.received[0]!.body)).toMatchObject({
        status: 'FAILED',
        failureReason: 'INSUFFICIENT_FUNDS',
      });
      expect(await t.wallet.getDebitStatus(d1.partnerRef)).toBe('FAILED');

      const ok = await linked(t, '0771234567');
      await t.app.inject({
        method: 'POST',
        url: '/mock/scenarios/debit-failure',
        payload: { count: 1, reason: 'TIMEOUT' },
      });
      await t.wallet.requestDebit({
        sourceRef: ok.sourceRef,
        mandateRef: ok.mandateRef,
        amountCents: 100,
        idempotencyKey: 'k2',
        destination: 'FUND_COLLECTION',
        reference: 'r',
      });
      await t.wallet.requestDebit({
        sourceRef: ok.sourceRef,
        mandateRef: ok.mandateRef,
        amountCents: 100,
        idempotencyKey: 'k3',
        destination: 'FUND_COLLECTION',
        reference: 'r',
      });
      await t.waitFor(3);
      const results = t.received.slice(1).map((w) => t.wallet.parseWebhook(w.headers, w.body));
      expect(results.map((r) => (r.type === 'DEBIT_RESULT' ? r.status : r.type))).toEqual([
        'FAILED',
        'SUCCEEDED',
      ]);
    });

    it('rejects debits on revoked sources, wrong mandates and non-fund destinations', async () => {
      const src = await linked(t);
      const wrong = await t.wallet.requestDebit({
        sourceRef: src.sourceRef,
        mandateRef: 'mdt_wrong',
        amountCents: 100,
        idempotencyKey: 'x1',
        destination: 'FUND_COLLECTION',
        reference: 'r',
      });
      expect(wrong.status).toBe('REJECTED');
      await t.wallet.revokeLink(src.sourceRef);
      const revoked = await t.wallet.requestDebit({
        sourceRef: src.sourceRef,
        mandateRef: src.mandateRef,
        amountCents: 100,
        idempotencyKey: 'x2',
        destination: 'FUND_COLLECTION',
        reference: 'r',
      });
      expect(revoked.status).toBe('REJECTED');
      const res = await t.app.inject({
        method: 'POST',
        url: '/wallet/debits',
        payload: {
          sourceRef: src.sourceRef,
          mandateRef: src.mandateRef,
          amountCents: 100,
          idempotencyKey: 'x3',
          destination: 'SOMEONE_ELSE',
          reference: 'r',
        },
      });
      expect(res.statusCode).toBe(400);
      expect(res.json().error.code).toBe('INVALID_DESTINATION');
    });
  });

  describe('fund', () => {
    it('prices start at 1.00000000 and drift upward daily', () => {
      expect(priceOn('2026-01-01')).toBe('1.00000000');
      expect(Number(priceOn('2026-06-01'))).toBeGreaterThan(Number(priceOn('2026-05-31')));
      expect(priceOn('2026-06-01')).toBe(priceOn('2026-06-01'));
    });

    it('confirms subscriptions with units = amount / price (6 dp, rounded down), idempotently', async () => {
      const a = await t.fund.submitSubscription({
        amountCents: 35_500,
        idempotencyKey: 'sub:b1',
        batchRef: 'b1',
      });
      const b = await t.fund.submitSubscription({
        amountCents: 35_500,
        idempotencyKey: 'sub:b1',
        batchRef: 'b1',
      });
      expect(a).toEqual(b);
      await t.waitFor(1);
      const ev = t.fund.parseWebhook(t.received[0]!.headers, t.received[0]!.body);
      expect(ev.type).toBe('ORDER_CONFIRMED');
      if (ev.type !== 'ORDER_CONFIRMED') return;
      expect(t.received[0]!.url).toMatch(/\/v1\/webhooks\/fund\/[0-9a-f-]{36}$/);
      expect(Number(ev.units) * Number(ev.price)).toBeLessThanOrEqual(355);
      expect(Number(ev.units) * Number(ev.price)).toBeGreaterThan(354.99);
      expect(ev.units).toMatch(/^\d+\.\d{6}$/);
      expect(await t.fund.getOrder(a.partnerRef)).toMatchObject({
        status: 'CONFIRMED',
        units: ev.units,
      });

      const statement = await t.fund.getStatement(new Date().toISOString().slice(0, 10));
      expect(statement).toEqual([
        expect.objectContaining({ partnerRef: a.partnerRef, amountCents: 35_500 }),
      ]);
    });

    it('rejects orders on demand and can inject statement mismatches', async () => {
      await t.app.inject({
        method: 'POST',
        url: '/mock/scenarios/fund-rejection',
        payload: { count: 1 },
      });
      const r = await t.fund.submitSubscription({
        amountCents: 100,
        idempotencyKey: 'sub:r',
        batchRef: 'r',
      });
      await t.waitFor(1);
      expect(t.fund.parseWebhook(t.received[0]!.headers, t.received[0]!.body)).toMatchObject({
        type: 'ORDER_REJECTED',
        partnerRef: r.partnerRef,
      });

      const ok = await t.fund.submitSubscription({
        amountCents: 100,
        idempotencyKey: 'sub:ok',
        batchRef: 'ok',
      });
      await t.waitFor(2);
      await t.app.inject({
        method: 'POST',
        url: '/mock/scenarios/statement-mismatch',
        payload: { partnerRef: ok.partnerRef, deltaCents: 5 },
      });
      const lines = await t.fund.getStatement(new Date().toISOString().slice(0, 10));
      expect(lines.find((l) => l.partnerRef === ok.partnerRef)?.amountCents).toBe(105);
    });

    it('redemptions confirm, then pay out (or fail on demand)', async () => {
      const r = await t.fund.submitRedemption({
        investorRef: 'omnibus',
        units: '2.500000',
        payoutDestination: { sourceRef: 's', provider: 'MOCK' },
        idempotencyKey: 'red:1',
      });
      await t.waitFor(2);
      const evs = t.received.map((w) => t.fund.parseWebhook(w.headers, w.body));
      expect(evs.map((e) => e.type)).toEqual(['ORDER_CONFIRMED', 'PAYOUT_PAID']);
      expect(evs[1]).toMatchObject({ partnerRef: r.partnerRef });

      await t.app.inject({
        method: 'POST',
        url: '/mock/scenarios/payout-failure',
        payload: { count: 1 },
      });
      await t.fund.submitRedemption({
        investorRef: 'omnibus',
        units: '1',
        payoutDestination: { sourceRef: 's', provider: 'MOCK' },
        idempotencyKey: 'red:2',
      });
      await t.waitFor(4);
      expect(t.fund.parseWebhook(t.received[3]!.headers, t.received[3]!.body).type).toBe(
        'PAYOUT_FAILED',
      );
    });

    it('validates order input', async () => {
      await expect(
        t.fund.submitSubscription({ amountCents: 1.5, idempotencyKey: 'x', batchRef: 'x' }),
      ).rejects.toMatchObject({ status: 400 });
      await expect(t.fund.getOrder('missing')).rejects.toMatchObject({ status: 404 });
    });
  });

  describe('kyc', () => {
    it.each([
      ['63-123456A71', 'APPROVED'],
      ['63-123456A70', 'REJECTED'],
      ['63-123456A79', 'NEEDS_REVIEW'],
    ])('ID %s → %s', async (idNumber, status) => {
      const { caseRef } = await t.kyc.submit({
        userRef: 'u',
        fullName: 'Test',
        dob: '1990-01-01',
        idNumber,
        idImageRef: 'img',
        selfieRef: 'self',
      });
      await t.waitFor(1);
      expect(t.kyc.parseWebhook(t.received[0]!.headers, t.received[0]!.body)).toMatchObject({
        type: 'RESULT',
        caseRef,
        status,
      });
      expect((await t.kyc.getResult(caseRef)).status).toBe(status);
      expect(JSON.stringify(t.received)).not.toContain(idNumber);
    });
  });

  describe('sms inbox', () => {
    it('stores messages for developers to read', async () => {
      const sms = new MockPartnersNotificationAdapter(t.url);
      await sms.sendSms('+263770000001', 'OTP', { code: '123456' });
      const res = await t.app.inject({ method: 'GET', url: '/mock/sms?to=%2B263770000001' });
      expect(res.json().messages[0]).toMatchObject({ template: 'OTP', vars: { code: '123456' } });
    });

    it('collects push notifications in a developer inbox', async () => {
      const push = new MockPartnersNotificationAdapter(t.url);
      await push.sendPush('ExponentPushToken[abc]', 'Round-ups invested', 'Open the app');
      await expect(
        push.sendPush('ExponentPushToken[unregistered]', 't', 'b'),
      ).rejects.toMatchObject({
        name: 'PushTokenInvalidError',
      });
      const res = await t.app.inject({
        method: 'GET',
        url: '/mock/push?token=ExponentPushToken%5Babc%5D',
      });
      expect(res.json().pushes).toEqual([
        expect.objectContaining({ title: 'Round-ups invested', body: 'Open the app' }),
      ]);
    });
  });
});

describe('webhook delivery', () => {
  it('retries until the receiver accepts', async () => {
    let calls = 0;
    const app = buildServer({
      webhookSecret: SECRET,
      webhookRetries: 3,
      delays: { debitMs: 0, orderMs: 0, payoutMs: 0, kycMs: 0 },
      webhookSink: async () => (++calls < 3 ? 503 : 200),
    });
    await app.state.webhooks.send('wallet', 'wallet.test', {});
    expect(calls).toBe(3);
    expect(app.state.webhooks.deliveries[0]).toMatchObject({ attempts: 3, status: 200 });
    await app.close();
  });

  it('signs deliveries that verify with the shared secret', async () => {
    let captured: { headers: Record<string, string>; body: string } | undefined;
    const app = buildServer({
      webhookSecret: SECRET,
      webhookSink: async (req) => {
        captured = req;
        return 200;
      },
    });
    await app.state.webhooks.send('kyc', 'kyc.completed', { caseRef: 'c' });
    expect(
      verifyWebhook({ secret: SECRET, headers: captured!.headers, rawBody: captured!.body })
        .eventId,
    ).toBeTruthy();
    expect(() =>
      verifyWebhook({ secret: 'wrong', headers: captured!.headers, rawBody: captured!.body }),
    ).toThrow();
    await app.close();
  });
});

describe('M4 additions', () => {
  let t: Ctx;
  beforeEach(async () => {
    t = await setup();
  });
  afterEach(() => t.app.close());

  it('accepts presigned uploads and rejects tampered or expired URLs', async () => {
    const { MockPartnersDocumentStorage } = await import('@roundup/adapters');
    const storage = new MockPartnersDocumentStorage(t.url, SECRET);
    const up = await storage.createUploadUrl({
      key: 'doc-1',
      contentType: 'image/jpeg',
      expiresInSeconds: 60,
    });
    const ok = await fetch(up.url, {
      method: 'PUT',
      headers: up.headers,
      body: Buffer.from('jpegbytes'),
    });
    expect(ok.status).toBe(200);
    expect(
      (await t.app.inject({ method: 'GET', url: '/mock/storage/doc-1' })).json(),
    ).toMatchObject({ size: 9 });

    const tampered = up.url.replace('doc-1', 'doc-2');
    expect(
      (await fetch(tampered, { method: 'PUT', headers: up.headers, body: Buffer.from('x') }))
        .status,
    ).toBe(403);
    const wrongType = await fetch(up.url, {
      method: 'PUT',
      headers: { 'content-type': 'image/png' },
      body: Buffer.from('x'),
    });
    expect(wrongType.status).toBe(403);
    const expired = await storage.createUploadUrl({
      key: 'doc-3',
      contentType: 'image/jpeg',
      expiresInSeconds: -1,
    });
    expect(
      (
        await fetch(expired.url, {
          method: 'PUT',
          headers: expired.headers,
          body: Buffer.from('x'),
        })
      ).status,
    ).toBe(403);
  });

  it('runs a tier 1 KYC check without documents; documents must come as a pair', async () => {
    const { caseRef } = await t.kyc.submit({
      userRef: 'u',
      fullName: 'T',
      dob: '1990-01-01',
      idNumber: '63-1A71',
    });
    await t.waitFor(1);
    expect((await t.kyc.getResult(caseRef)).status).toBe('APPROVED');
    await expect(
      t.kyc.submit({
        userRef: 'u',
        fullName: 'T',
        dob: '1990-01-01',
        idNumber: '63-1A71',
        idImageRef: 'i',
      }),
    ).rejects.toMatchObject({ status: 400 });
  });

  it('simulates the user revoking consent at the partner', async () => {
    const src = await linked(t);
    await t.app.inject({
      method: 'POST',
      url: `/mock/wallet/sources/${src.sourceRef}/revoke-consent`,
    });
    expect(t.wallet.parseWebhook(t.received[0]!.headers, t.received[0]!.body)).toMatchObject({
      type: 'CONSENT_REVOKED',
      sourceRef: src.sourceRef,
    });
    const d = await t.wallet.requestDebit({
      sourceRef: src.sourceRef,
      mandateRef: src.mandateRef,
      amountCents: 100,
      idempotencyKey: 'rv',
      destination: 'FUND_COLLECTION',
      reference: 'r',
    });
    expect(d.status).toBe('REJECTED');
  });
});

describe('M7 additions', () => {
  it('the fund-rejection scenario applies to redemptions too', async () => {
    const t = await setup();
    try {
      await t.app.inject({
        method: 'POST',
        url: '/mock/scenarios/fund-rejection',
        payload: { count: 1 },
      });
      const r = await t.fund.submitRedemption({
        investorRef: 'OMNIBUS',
        units: '1.000000',
        payoutDestination: { sourceRef: 's', provider: 'MOCK' },
        idempotencyKey: 'red:x',
      });
      await t.waitFor(1);
      expect(t.fund.parseWebhook(t.received[0]!.headers, t.received[0]!.body)).toMatchObject({
        type: 'ORDER_REJECTED',
        partnerRef: r.partnerRef,
      });
    } finally {
      await t.app.close();
    }
  });
});
