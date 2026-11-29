import { randomInt, randomUUID } from 'node:crypto';
import { MockPartnersWalletAdapter, type PartnerTransaction, signWebhook } from '@roundup/adapters';
import { buildServer } from '@roundup/mock-partners';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WebhookQueueService } from '../src/webhooks/webhook-queue.service.js';
import { createTestApp, signIn, type TestApp } from './helpers.js';

const SECRET = 'test-webhook-secret';
const FUND_ID = '00000000-0000-4000-8000-0000000000f1';

async function waitFor(check: () => Promise<boolean>, ms = 15_000): Promise<void> {
  const until = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > until) throw new Error('timed out waiting for condition');
    await new Promise((r) => setTimeout(r, 50));
  }
}

describe('partner webhooks', () => {
  let t: TestApp;
  let mock: ReturnType<typeof buildServer>;
  let wallet: MockPartnersWalletAdapter;
  let apiUrl: string;

  beforeAll(async () => {
    t = await createTestApp();
    await t.app.listen(0, '127.0.0.1');
    apiUrl = await t.app.getUrl();
    mock = buildServer({
      webhookSecret: SECRET,
      apiWebhookUrl: `${apiUrl.replace('[::1]', '127.0.0.1')}/v1/webhooks`,
      fundId: FUND_ID,
      delays: { debitMs: 0, orderMs: 0, payoutMs: 0, kycMs: 0 },
      webhookRetries: 0,
      seed: randomInt(1, 2 ** 31),
    });
    const mockUrl = await mock.listen({ port: 0, host: '127.0.0.1' });
    wallet = new MockPartnersWalletAdapter({ baseUrl: mockUrl, webhookSecret: SECRET });
    await t.prisma.fund.upsert({
      where: { id: FUND_ID },
      update: {},
      create: {
        id: FUND_ID,
        name: 'Test Fund',
        manager: 'Test Manager',
        licenceNo: 'T-1',
        custodian: 'Test Custodian',
      },
    });
  });

  afterAll(async () => {
    await mock.close();
    await t.close();
  });

  /** A user with a source linked at the mock wallet and mirrored in our DB. */
  async function linkedSource() {
    const s = await signIn(t);
    const { flowId } = await wallet.startLink({ userRef: s.userId, account: '0771234567' });
    const link = await wallet.completeLink(flowId);
    const source = await t.prisma.paymentSource.create({
      data: {
        userId: s.userId,
        type: 'WALLET',
        provider: 'MOCK',
        partnerRef: link.sourceRef,
        maskedAccount: link.maskedAccount,
        status: 'ACTIVE',
      },
    });
    return { s, link, source };
  }

  const post = (path: string, body: string, headers: object) =>
    t.http
      .post(path)
      .set('content-type', 'application/json')
      .set(headers as Record<string, string>)
      .send(body);

  it('M3 acceptance: mock wallet transactions are stored once each; duplicates are ignored', async () => {
    const { link, source } = await linkedSource();
    const res = await mock.inject({
      method: 'POST',
      url: `/mock/wallet/sources/${link.sourceRef}/transactions`,
      payload: { count: 40, duplicateDeliveryRate: 0.3, duplicateTransactionRate: 0.2 },
    });
    const gen = res.json() as {
      transactions: PartnerTransaction[];
      duplicateDeliveries: number;
      duplicateTransactions: number;
    };
    expect(gen.duplicateDeliveries).toBeGreaterThan(0);
    expect(gen.duplicateTransactions).toBeGreaterThan(0);

    // Every delivery (including duplicates) was acknowledged with 2xx.
    const deliveries = mock.state.webhooks.deliveries;
    expect(deliveries).toHaveLength(40 + gen.duplicateDeliveries + gen.duplicateTransactions);
    expect(deliveries.every((d) => d.status === 200)).toBe(true);

    // Redelivered event ids are stored once; re-sent transactions get their own event row...
    const events = await t.prisma.webhookEvent.findMany({
      where: { source: 'WALLET', eventId: { in: deliveries.map((d) => d.eventId) } },
    });
    expect(events).toHaveLength(40 + gen.duplicateTransactions);

    // ...and are processed asynchronously, each transaction stored exactly once.
    const ids = events.map((e) => e.id);
    await waitFor(
      async () =>
        (await t.prisma.webhookEvent.count({ where: { id: { in: ids }, status: 'RECEIVED' } })) ===
        0,
    );
    const stored = await t.prisma.partnerTransactionEvent.findMany({
      where: { sourceId: source.id },
    });
    expect(stored).toHaveLength(40);
    expect(new Set(stored.map((x) => x.partnerEventId))).toEqual(
      new Set(gen.transactions.map((x) => x.partnerEventId)),
    );

    const outcomes = await t.prisma.webhookEvent.groupBy({
      by: ['outcome'],
      where: { id: { in: ids } },
      _count: true,
    });
    expect(Object.fromEntries(outcomes.map((o) => [o.outcome, o._count]))).toEqual({
      STORED: 40,
      DUPLICATE_TRANSACTION: gen.duplicateTransactions,
    });

    // Raw payload kept for audit/replay.
    const sample = stored[0]!;
    expect(sample.raw).toMatchObject({
      sourceRef: link.sourceRef,
      partnerEventId: sample.partnerEventId,
    });
  });

  it('responds "duplicate" to a redelivered event id', async () => {
    const body = JSON.stringify({
      type: 'wallet.something.new',
      occurredAt: new Date().toISOString(),
      data: {},
    });
    const headers = { ...signWebhook(SECRET, `evt-${randomUUID()}`, body) };
    expect((await post('/v1/webhooks/wallet/mock', body, headers).expect(200)).body.status).toBe(
      'accepted',
    );
    expect((await post('/v1/webhooks/wallet/mock', body, headers).expect(200)).body.status).toBe(
      'duplicate',
    );
  });

  it('stores and ignores unknown event types', async () => {
    const eventId = `evt-${randomUUID()}`;
    const body = JSON.stringify({
      type: 'wallet.loyalty.points',
      occurredAt: new Date().toISOString(),
      data: { points: 5 },
    });
    await post('/v1/webhooks/wallet/mock', body, signWebhook(SECRET, eventId, body)).expect(200);
    await waitFor(
      async () =>
        (await t.prisma.webhookEvent.findFirst({ where: { eventId } }))?.status === 'IGNORED',
    );
    const e = await t.prisma.webhookEvent.findFirstOrThrow({ where: { eventId } });
    expect(e).toMatchObject({
      type: 'UNKNOWN',
      outcome: 'UNKNOWN_TYPE',
      payload: { type: 'wallet.loyalty.points' },
    });
  });

  it('rejects bad signatures and stale timestamps without storing anything', async () => {
    const eventId = `evt-${randomUUID()}`;
    const body = JSON.stringify({
      type: 'wallet.transaction',
      occurredAt: new Date().toISOString(),
      data: {},
    });
    const good = signWebhook(SECRET, eventId, body);

    const forged = await post(
      '/v1/webhooks/wallet/mock',
      body,
      signWebhook('wrong-secret', eventId, body),
    ).expect(401);
    expect(forged.body.error.code).toBe('WEBHOOK_SIGNATURE_INVALID');
    await post('/v1/webhooks/wallet/mock', body.replace('{}', '{"x":1}'), good).expect(401);
    await post(
      '/v1/webhooks/wallet/mock',
      body,
      signWebhook(SECRET, eventId, body, new Date(Date.now() - 10 * 60_000)),
    ).expect(401);
    await post('/v1/webhooks/wallet/mock', body, {}).expect(401);
    expect(await t.prisma.webhookEvent.count({ where: { eventId } })).toBe(0);
  });

  it('rejects signed bodies that are not events', async () => {
    const body = '[1,2,3]';
    const res = await post(
      '/v1/webhooks/wallet/mock',
      body,
      signWebhook(SECRET, `evt-${randomUUID()}`, body),
    ).expect(400);
    expect(res.body.error.code).toBe('WEBHOOK_BODY_INVALID');
  });

  it('404s unknown partners and funds', async () => {
    const body = JSON.stringify({ type: 'x', occurredAt: '', data: {} });
    const h = signWebhook(SECRET, 'evt-x', body);
    await post('/v1/webhooks/wallet/ecocash', body, h).expect(404);
    await post('/v1/webhooks/kyc/other', body, h).expect(404);
    await post('/v1/webhooks/fund/not-a-uuid', body, h).expect(404);
    await post(`/v1/webhooks/fund/${randomUUID()}`, body, h).expect(404);
  });

  it('stores transactions for sources we do not know (no link yet)', async () => {
    const txn = {
      partnerEventId: `txn-${randomUUID()}`,
      sourceRef: 'src_unknown',
      direction: 'OUT',
      amountCents: 260,
      currency: 'USD',
      kind: 'PAYMENT',
      occurredAt: new Date().toISOString(),
    };
    const eventId = `evt-${randomUUID()}`;
    const body = JSON.stringify({
      type: 'wallet.transaction',
      occurredAt: txn.occurredAt,
      data: txn,
    });
    await post('/v1/webhooks/wallet/mock', body, signWebhook(SECRET, eventId, body)).expect(200);
    await waitFor(
      async () =>
        (await t.prisma.webhookEvent.findFirst({ where: { eventId } }))?.status === 'PROCESSED',
    );
    expect(await t.prisma.webhookEvent.findFirst({ where: { eventId } })).toMatchObject({
      outcome: 'STORED_UNKNOWN_SOURCE',
    });
    expect(
      await t.prisma.partnerTransactionEvent.findFirst({
        where: { partnerEventId: txn.partnerEventId },
      }),
    ).toMatchObject({ sourceId: null });
  });

  it('accepts fund and KYC events from the mock partners (handlers arrive in M4/M6)', async () => {
    const { MockPartnersFundAdapter, MockPartnersKycAdapter } = await import('@roundup/adapters');
    const base = `http://127.0.0.1:${(mock.server.address() as { port: number }).port}`;
    const fund = new MockPartnersFundAdapter({ baseUrl: base, webhookSecret: SECRET });
    const kyc = new MockPartnersKycAdapter({ baseUrl: base, webhookSecret: SECRET });
    const before = mock.state.webhooks.deliveries.length;
    const order = await fund.submitSubscription({
      amountCents: 1000,
      idempotencyKey: `sub:${randomUUID()}`,
      batchRef: 'b',
    });
    const kc = await kyc.submit({
      userRef: 'u',
      fullName: 'T',
      dob: '1990-01-01',
      idNumber: '63-1A71',
      idImageRef: 'i',
      selfieRef: 's',
    });
    await waitFor(async () => {
      const after = mock.state.webhooks.deliveries.slice(before);
      return after.length >= 2 && after.every((d) => d.status !== null);
    });

    const fundEvents = await t.prisma.webhookEvent.findMany({
      where: { source: 'FUND', provider: FUND_ID },
    });
    expect(
      fundEvents.some((e) => (e.event as { partnerRef?: string }).partnerRef === order.partnerRef),
    ).toBe(true);
    // KYC results now have a handler (M4). A result for a case we never submitted can't be
    // applied: it stays queued for retry and records the error instead of being dropped.
    const byCase = { source: 'KYC' as const, event: { path: ['caseRef'], equals: kc.caseRef } };
    await waitFor(async () => (await t.prisma.webhookEvent.count({ where: byCase })) === 1);
    const kycEvent = await t.prisma.webhookEvent.findFirst({ where: byCase });
    expect(kycEvent?.event).toMatchObject({ caseRef: kc.caseRef, status: 'APPROVED' });
    await waitFor(async () =>
      Boolean(
        (await t.prisma.webhookEvent.findUniqueOrThrow({ where: { id: kycEvent!.id } })).lastError,
      ),
    );
    expect(
      (await t.prisma.webhookEvent.findUniqueOrThrow({ where: { id: kycEvent!.id } })).lastError,
    ).toContain('KYC case not found');
  });

  it('re-queues events that were stored but never processed', async () => {
    const row = await t.prisma.webhookEvent.create({
      data: {
        source: 'WALLET',
        provider: 'MOCK',
        eventId: `evt-${randomUUID()}`,
        type: 'UNKNOWN',
        payload: {},
        event: { type: 'UNKNOWN' },
        receivedAt: new Date(Date.now() - 120_000),
      },
    });
    const recovered = await t.app.get(WebhookQueueService).recover();
    expect(recovered).toBeGreaterThanOrEqual(1);
    await waitFor(
      async () =>
        (await t.prisma.webhookEvent.findUniqueOrThrow({ where: { id: row.id } })).status ===
        'IGNORED',
    );
  });
});
