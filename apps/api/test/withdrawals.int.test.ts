import { randomUUID } from 'node:crypto';
import { MockPartnersFundAdapter } from '@roundup/adapters';
import {
  parseUnits,
  postDebitSucceeded,
  postUnitsAllocated,
  valueInCents,
  parsePrice,
} from '@roundup/domain';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LedgerService } from '../src/ledger/ledger.service.js';
import {
  bearer,
  createAdmin,
  createStack,
  requestOtp,
  type Session,
  setPinAndGetToken,
  type Stack,
  TEST_WEBHOOK_SECRET,
  verifiedUser,
  waitFor,
} from './helpers.js';

const FUND_ID = randomUUID();
let t: Stack;
let ledger: LedgerService;
let price: string; // today's mock NAV (the fund's own price)

beforeAll(async () => {
  t = await createStack({ FUND_ID });
  ledger = t.app.get(LedgerService);
  t.mock.state.opts.fundId = FUND_ID;
  await t.prisma.fund.create({
    data: {
      id: FUND_ID,
      name: 'Mock USD Money Market Fund',
      manager: 'Mock Asset Management',
      licenceNo: 'SEC-TEST-42',
      custodian: 'Mock Custodian Bank',
    },
  });
  const today = new Date().toISOString().slice(0, 10);
  price = (
    await new MockPartnersFundAdapter({
      baseUrl: t.mockUrl,
      webhookSecret: TEST_WEBHOOK_SECRET,
    }).getPrice(today)
  ).pricePerUnit;
  // Price history: 1.00 a year ago, 1.02 ninety days ago, today's NAV.
  const day = (n: number) => new Date(Date.now() - n * 86_400_000);
  for (const [d, p] of [
    [day(400), '1.00000000'],
    [day(95), '1.02000000'],
    [new Date(), price],
  ] as const) {
    await t.prisma.fundPrice.create({
      data: {
        fundId: FUND_ID,
        priceDate: new Date(d.toISOString().slice(0, 10)),
        pricePerUnit: p,
        source: 'TEST',
      },
    });
  }
});
afterAll(() => t.close());

interface Investor {
  s: Session;
  sourceId: string;
  pinToken: string;
}

async function investor(): Promise<Investor> {
  const s = await verifiedUser(t);
  const account = `0774${String(Date.now() % 1e5).padStart(5, '0')}${Math.floor(Math.random() * 9)}`; // never 077 000 009x (mock name-check wallets)
  const start = await t.http
    .post('/v1/sources')
    .set(...bearer(s))
    .send({ provider: 'mock', type: 'WALLET', account })
    .expect(201);
  await t.http
    .post(`/v1/sources/${start.body.id}/confirm`)
    .set(...bearer(s))
    .expect(200);
  return { s, sourceId: start.body.id, pinToken: await setPinAndGetToken(t, s) };
}

/** Record a completed sweep investment for the user (debit + confirmed order + allocation). */
async function giveUnits(u: Investor, cents: bigint, units: string) {
  const micro = parseUnits(units);
  await t.prisma.$transaction(async (tx) => {
    const batch = await tx.sweepBatch.create({
      data: { weekKey: `TEST-${randomUUID()}`, scheduledFor: new Date(), status: 'CLOSED' },
    });
    const order = await tx.fundOrder.create({
      data: {
        fundId: FUND_ID,
        sweepBatchId: batch.id,
        type: 'SUBSCRIPTION',
        amountCents: cents,
        units,
        price,
        status: 'CONFIRMED',
        idempotencyKey: `sub:${randomUUID()}`,
      },
    });
    const d = await tx.debitInstruction.create({
      data: {
        batchId: batch.id,
        userId: u.s.userId,
        sourceId: u.sourceId,
        amountCents: cents,
        roundupPortionCents: 0n,
        idempotencyKey: `sweep:${batch.id}:${u.s.userId}`,
        status: 'SUCCEEDED',
        fundOrderId: order.id,
        attempts: 1,
        createdAt: new Date(Date.now() - 2000),
      },
    });
    await tx.unitAllocation.create({
      // Units are allocated after the debit settles (a later transaction in a real sweep).
      data: {
        fundOrderId: order.id,
        userId: u.s.userId,
        amountCents: cents,
        units,
        createdAt: new Date(Date.now() - 1000),
      },
    });
    await ledger.post(
      tx,
      postDebitSucceeded(
        { journalId: randomUUID(), refType: 'DEBIT_INSTRUCTION', refId: d.id },
        u.s.userId,
        cents,
        0n,
      ),
    );
    await ledger.post(
      tx,
      postUnitsAllocated(
        { journalId: randomUUID(), refType: 'UNIT_ALLOCATION', refId: order.id },
        u.s.userId,
        cents,
        micro,
      ),
    );
  });
}

const held = (userId: string) =>
  t.prisma.$transaction((tx) => ledger.balance(tx, 'USER', userId, 'FUND_UNITS_HELD'));

const withdraw = (u: Investor, body: Record<string, unknown>, key: string = randomUUID()) =>
  t.http
    .post('/v1/withdrawals')
    .set(...bearer(u.s))
    .set('X-PIN-Token', u.pinToken)
    .set('Idempotency-Key', key)
    .send({ destinationSourceId: u.sourceId, ...body });

const waitStatus = (id: string, status: string) =>
  waitFor(
    async () => (await t.prisma.withdrawal.findUniqueOrThrow({ where: { id } })).status === status,
  );

describe('M7 acceptance', () => {
  it('withdraw-all leaves zero units and a correct ledger', async () => {
    const u = await investor();
    await giveUnits(u, 355n, '3.512345');
    await giveUnits(u, 1210n, '11.700001');
    const before = (
      await t.http
        .get('/v1/portfolio')
        .set(...bearer(u.s))
        .expect(200)
    ).body;
    expect(before.units).toBe('15.212346');
    expect(before.invested).toEqual({ cents: 1565, display: 'US$15.65' });

    const res = await withdraw(u, { all: true }).expect(202);
    expect(res.body).toMatchObject({ status: 'REQUESTED', all: true, units: '15.212346' });
    expect(res.body.requestedCents).toBe(Number(valueInCents(15_212_346n, parsePrice(price))));
    await waitStatus(res.body.id, 'PAID');

    // Ledger: holding is exactly zero; every journal balances.
    expect(await held(u.s.userId)).toBe(0n);
    const unbalanced = await t.prisma.$queryRaw<{ n: bigint }[]>`
      SELECT count(*)::bigint AS n FROM (SELECT journal_id FROM journal_entries GROUP BY journal_id, asset HAVING sum(amount) <> 0) x`;
    expect(unbalanced[0]!.n).toBe(0n);

    const w = await t.http
      .get(`/v1/withdrawals/${res.body.id}`)
      .set(...bearer(u.s))
      .expect(200);
    expect(w.body).toMatchObject({
      status: 'PAID',
      units: '15.212346',
      destination: { id: u.sourceId, provider: 'MOCK' },
    });
    expect(w.body.payoutCents).toBe(Number(valueInCents(15_212_346n, parsePrice(price))));
    expect(w.body.paidAt).toBeTruthy();

    const after = (
      await t.http
        .get('/v1/portfolio')
        .set(...bearer(u.s))
        .expect(200)
    ).body;
    expect(after).toMatchObject({
      units: '0.000000',
      redeemableUnits: '0.000000',
      value: { cents: 0 },
    });
    expect(after.invested.cents).toBe(1565 - w.body.payoutCents);
    await waitFor(async () => t.sms.lastTo(u.s.phone.e164, 'WITHDRAWAL_PAID') !== undefined);
    const actions = (await t.prisma.auditLog.findMany({ where: { entityId: res.body.id } })).map(
      (a) => a.action,
    );
    expect(actions).toEqual(
      expect.arrayContaining([
        'WITHDRAWAL_REQUESTED',
        'WITHDRAWAL_UNITS_REDEEMED',
        'WITHDRAWAL_PAID',
      ]),
    );
    // Redemption paid out by the fund directly to the user's linked account (no custody).
    const order = await t.prisma.fundOrder.findFirstOrThrow({
      where: { withdrawal: { id: res.body.id } },
    });
    expect(order).toMatchObject({ type: 'REDEMPTION', status: 'CONFIRMED' });
  });

  it('a payout that fails after redemption is visible to ops', async () => {
    const u = await investor();
    await giveUnits(u, 1000n, '9.000000');
    await t.mock.inject({
      method: 'POST',
      url: '/mock/scenarios/payout-failure',
      payload: { count: 1 },
    });
    const res = await withdraw(u, { amountCents: 500 }).expect(202);
    await waitStatus(res.body.id, 'FAILED');

    const row = await t.prisma.withdrawal.findUniqueOrThrow({ where: { id: res.body.id } });
    expect(row.failureReason).toMatch(/^PAYOUT_FAILED/);
    expect(row.payoutCents).not.toBeNull(); // units were redeemed — the fund owes this payout
    expect(await held(u.s.userId)).toBe(9_000_000n - parseUnits(row.units!.toFixed(6)));

    const ops = await createAdmin(t, 'OPS');
    const list = await t.http
      .get('/admin/v1/withdrawals?status=FAILED')
      .set(...ops.auth)
      .expect(200);
    expect(list.body.withdrawals.find((x: { id: string }) => x.id === res.body.id)).toMatchObject({
      status: 'FAILED',
      needsOpsAction: true,
      failureReason: expect.stringContaining('PAYOUT_FAILED'),
      fundOrder: { status: 'CONFIRMED' },
    });
    expect(
      await t.prisma.auditLog.findFirst({
        where: { entityId: res.body.id, action: 'WITHDRAWAL_PAYOUT_FAILED' },
      }),
    ).not.toBeNull();
    await waitFor(async () => t.sms.lastTo(u.s.phone.e164, 'WITHDRAWAL_FAILED') !== undefined);
    // The user sees it in their activity too.
    const act = await t.http
      .get('/v1/activity')
      .set(...bearer(u.s))
      .expect(200);
    expect(act.body.items[0]).toMatchObject({ type: 'WITHDRAWAL', status: 'FAILED' });
  });
});

describe('withdrawal rules', () => {
  it('a partial withdrawal redeems enough units to cover the amount', async () => {
    const u = await investor();
    await giveUnits(u, 2000n, '19.000000');
    const res = await withdraw(u, { amountCents: 500 }).expect(202);
    await waitStatus(res.body.id, 'PAID');
    const w = await t.prisma.withdrawal.findUniqueOrThrow({ where: { id: res.body.id } });
    expect(w.payoutCents!).toBeGreaterThanOrEqual(500n);
    expect(w.payoutCents!).toBeLessThanOrEqual(501n);
    expect(await held(u.s.userId)).toBe(19_000_000n - parseUnits(w.units!.toFixed(6)));
  });

  it('cannot withdraw more than is redeemable — including units reserved by another withdrawal', async () => {
    const u = await investor();
    await giveUnits(u, 1000n, '10.000000');
    const value = Number(valueInCents(10_000_000n, parsePrice(price)));
    const over = await withdraw(u, { amountCents: value + 1 }).expect(422);
    expect(over.body.error).toMatchObject({ code: 'INSUFFICIENT_BALANCE', redeemableCents: value });

    // Two concurrent 60% withdrawals: exactly one can reserve the units.
    const sixty = Math.floor(value * 0.6);
    const results = await Promise.all([
      withdraw(u, { amountCents: sixty }),
      withdraw(u, { amountCents: sixty }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([202, 422]);
    await t.http
      .post('/v1/withdrawals')
      .set(...bearer(u.s))
      .set('X-PIN-Token', u.pinToken)
      .set('Idempotency-Key', randomUUID())
      .send({ destinationSourceId: u.sourceId, amountCents: 50 })
      .expect(422);
  });

  it('Idempotency-Key replays return the original; reuse for a different request is refused', async () => {
    const u = await investor();
    await giveUnits(u, 1000n, '9.000000');
    const key = `key-${randomUUID()}`;
    const a = await withdraw(u, { amountCents: 300 }, key).expect(202);
    const b = await withdraw(u, { amountCents: 300 }, key).expect(202);
    expect(b.body.id).toBe(a.body.id);
    expect(await t.prisma.withdrawal.count({ where: { userId: u.s.userId } })).toBe(1);
    const c = await withdraw(u, { amountCents: 400 }, key).expect(422);
    expect(c.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED');
    await waitStatus(a.body.id, 'PAID');
    expect(
      [...t.mock.state.ordersByKey.keys()].filter((k) => k === `red:${a.body.id}`),
    ).toHaveLength(1);
  });

  it('requires PIN, an Idempotency-Key and an active own destination', async () => {
    const u = await investor();
    await giveUnits(u, 1000n, '9.000000');
    await t.http
      .post('/v1/withdrawals')
      .set(...bearer(u.s))
      .set('Idempotency-Key', randomUUID())
      .send({ destinationSourceId: u.sourceId, all: true })
      .expect(401);
    await t.http
      .post('/v1/withdrawals')
      .set(...bearer(u.s))
      .set('X-PIN-Token', u.pinToken)
      .send({ destinationSourceId: u.sourceId, all: true })
      .expect(400);
    await withdraw(u, { amountCents: 100, all: true }).expect(400);
    const other = await investor();
    await withdraw(u, { all: true, destinationSourceId: other.sourceId }).expect(404);
    const fresh = await investor();
    expect((await withdraw(fresh, { all: true }).expect(422)).body.error.code).toBe(
      'NOTHING_TO_WITHDRAW',
    );
  });

  it('a rejected redemption fails the withdrawal and releases the units', async () => {
    const u = await investor();
    await giveUnits(u, 1000n, '9.000000');
    await t.mock.inject({
      method: 'POST',
      url: '/mock/scenarios/fund-rejection',
      payload: { count: 1 },
    });
    const res = await withdraw(u, { all: true }).expect(202);
    await waitStatus(res.body.id, 'FAILED');
    expect(
      (await t.prisma.withdrawal.findUniqueOrThrow({ where: { id: res.body.id } })).failureReason,
    ).toMatch(/^REDEMPTION_REJECTED/);
    expect(await held(u.s.userId)).toBe(9_000_000n);
    const p = (await t.http.get('/v1/portfolio').set(...bearer(u.s))).body;
    expect(p).toMatchObject({ redeemableUnits: '9.000000', pendingWithdrawalUnits: '0.000000' });
  });

  it('flags a large withdrawal shortly after investing', async () => {
    const u = await investor();
    await giveUnits(u, 1000n, '9.000000');
    await withdraw(u, { all: true }).expect(202);
    await waitFor(
      async () =>
        (await t.prisma.amlAlert.count({
          where: { userId: u.s.userId, rule: 'LARGE_WITHDRAWAL_AFTER_INVESTMENT' },
        })) === 1,
    );
  });
});

describe('portfolio, fund, activity and goals', () => {
  it('portfolio values the holding at the latest price, with gain/loss labelled', async () => {
    const u = await investor();
    await giveUnits(u, 900n, '9.000000');
    const p = (
      await t.http
        .get('/v1/portfolio')
        .set(...bearer(u.s))
        .expect(200)
    ).body;
    const value = Number(valueInCents(9_000_000n, parsePrice(price)));
    expect(p).toMatchObject({
      fund: { id: FUND_ID },
      units: '9.000000',
      price: { pricePerUnit: price },
      value: { cents: value },
      invested: { cents: 900, display: 'US$9.00' },
      gainLoss: { cents: value - 900, label: expect.stringContaining('not guaranteed') },
      riskDisclosure: expect.stringContaining('not guaranteed'),
    });
    const none = await investor();
    expect((await t.http.get('/v1/portfolio').set(...bearer(none.s))).body).toMatchObject({
      units: '0.000000',
      value: { cents: 0 },
      invested: { cents: 0 },
    });
  });

  it('fund info shows manager, licence, custodian and labelled historical returns', async () => {
    const u = await investor();
    const f = (
      await t.http
        .get('/v1/fund')
        .set(...bearer(u.s))
        .expect(200)
    ).body;
    expect(f).toMatchObject({
      name: 'Mock USD Money Market Fund',
      manager: 'Mock Asset Management',
      licenceNumber: 'SEC-TEST-42',
      custodian: 'Mock Custodian Bank',
      latestPrice: { pricePerUnit: price },
      historicalReturns: { label: 'Historical returns, not guaranteed', guaranteed: false },
      withdrawalServiceLevel: 'usually within 1 working day',
      fees: expect.stringContaining('management fee'),
    });
    const byDays = Object.fromEntries(
      f.historicalReturns.periods.map((x: { days: number; returnPct: string | null }) => [
        x.days,
        x.returnPct,
      ]),
    );
    // Each period uses the latest stored price at least that many days old (here: 95 and 400 days).
    expect(byDays[30]).toBe(((Number(price) / 1.02 - 1) * 100).toFixed(2));
    expect(byDays[365]).toBe(((Number(price) / 1 - 1) * 100).toFixed(2));
    expect(byDays[90]).toBe(((Number(price) / 1.02 - 1) * 100).toFixed(2));
  });

  it('activity merges round-ups, sweeps, units bought and withdrawals, newest first, paginated', async () => {
    const u = await investor();
    await giveUnits(u, 355n, '3.512345');
    const res = await withdraw(u, { amountCents: 100 }).expect(202);
    await waitStatus(res.body.id, 'PAID');
    const all = (
      await t.http
        .get('/v1/activity')
        .set(...bearer(u.s))
        .expect(200)
    ).body.items;
    expect(all.map((i: { type: string }) => i.type)).toEqual([
      'WITHDRAWAL',
      'UNITS_BOUGHT',
      'DEBIT',
    ]);
    expect(all[1]).toMatchObject({ units: '3.512345', amountDisplay: 'US$3.55' });
    const p1 = (await t.http.get('/v1/activity?limit=2').set(...bearer(u.s))).body;
    expect(p1.items).toHaveLength(2);
    const p2 = (
      await t.http.get(`/v1/activity?limit=2&cursor=${p1.nextCursor}`).set(...bearer(u.s))
    ).body;
    expect(p2.items.map((i: { type: string }) => i.type)).toEqual(['DEBIT']);
    expect(p2.nextCursor).toBeNull();
    await t.http
      .get('/v1/activity?cursor=bad')
      .set(...bearer(u.s))
      .expect(400);
  });

  it('goals: create, progress, update, delete; owner only', async () => {
    const u = await investor();
    await giveUnits(u, 900n, '9.000000');
    const value = Number(valueInCents(9_000_000n, parsePrice(price)));
    const g = (
      await t.http
        .post('/v1/goals')
        .set(...bearer(u.s))
        .send({ name: 'School fees', targetCents: value * 4 })
        .expect(201)
    ).body;
    expect(g).toMatchObject({
      name: 'School fees',
      progress: { percent: 25, reached: false, value: { cents: value } },
    });
    const upd = await t.http
      .put(`/v1/goals/${g.id}`)
      .set(...bearer(u.s))
      .send({ name: 'Bicycle', targetCents: value })
      .expect(200);
    expect(upd.body.progress).toMatchObject({ percent: 100, reached: true });
    await t.http
      .post('/v1/goals')
      .set(...bearer(u.s))
      .send({ name: '', targetCents: 50 })
      .expect(400);

    const other = await investor();
    await t.http
      .put(`/v1/goals/${g.id}`)
      .set(...bearer(other.s))
      .send({ name: 'Mine now', targetCents: 1000 })
      .expect(404);
    await t.http
      .delete(`/v1/goals/${g.id}`)
      .set(...bearer(other.s))
      .expect(404);
    expect((await t.http.get('/v1/goals').set(...bearer(u.s))).body.goals).toHaveLength(1);
    await t.http
      .delete(`/v1/goals/${g.id}`)
      .set(...bearer(u.s))
      .expect(204);
    expect((await t.http.get('/v1/goals').set(...bearer(u.s))).body.goals).toHaveLength(0);
  });
});

describe('data export and account closure', () => {
  it('exports the user’s data with secrets masked, and audits it', async () => {
    const u = await investor();
    await giveUnits(u, 410n, '4.000000');
    const res = await t.http
      .get('/v1/me/export')
      .set(...bearer(u.s))
      .expect(200);
    expect(res.body).toMatchObject({
      profile: { phone: u.s.phone.e164, name: 'Tendai Moyo', kycTier: 1 },
      kycCases: [{ status: 'APPROVED', idNumber: expect.stringMatching(/^\*+/) }],
      paymentSources: [{ status: 'ACTIVE', provider: 'MOCK', nameCheck: 'MATCHED' }],
      collections: [{ amountCents: '410', status: 'SUCCEEDED' }],
      holding: { units: '4.000000' },
    });
    const text = JSON.stringify(res.body);
    for (const secret of ['Enc', 'Hash', 'pin', 'partnerRef']) expect(text).not.toContain(secret);
    expect(
      await t.prisma.auditLog.count({ where: { actorId: u.s.userId, action: 'DATA_EXPORTED' } }),
    ).toBe(1);
  });

  it('refuses to close while units are held', async () => {
    const u = await investor();
    await giveUnits(u, 200n, '1.900000');
    const res = await t.http
      .post('/v1/me/close')
      .set(...bearer(u.s))
      .set('X-PIN-Token', u.pinToken)
      .expect(409);
    expect(res.body.error).toMatchObject({ code: 'HOLDINGS_REMAIN', units: '1.900000' });
    expect((await t.prisma.user.findUniqueOrThrow({ where: { id: u.s.userId } })).status).toBe(
      'ACTIVE',
    );
  });

  it('closes with a PIN: unlinks at the partner, ends sessions, blocks sign-in', async () => {
    const u = await investor();
    await t.http
      .post('/v1/me/close')
      .set(...bearer(u.s))
      .expect(401); // PIN token required
    await t.http
      .post('/v1/me/close')
      .set(...bearer(u.s))
      .set('X-PIN-Token', u.pinToken)
      .expect(200, { status: 'CLOSED' });

    const source = await t.prisma.paymentSource.findUniqueOrThrow({ where: { id: u.sourceId } });
    expect(source.status).toBe('REVOKED');
    expect(t.mock.state.sources.get(source.partnerRef!)?.active).toBe(false);
    expect(
      await t.prisma.refreshToken.count({ where: { userId: u.s.userId, revokedAt: null } }),
    ).toBe(0);
    expect(t.sms.lastTo(u.s.phone.e164, 'ACCOUNT_CLOSED')).toBeDefined();
    expect(
      await t.prisma.auditLog.findFirst({
        where: { actorId: u.s.userId, action: 'ACCOUNT_CLOSED' },
      }),
    ).toMatchObject({ after: { status: 'CLOSED', sourcesUnlinked: 1 } });

    // The old access token and a fresh sign-in are both refused.
    const me = await t.http.get('/v1/me').set(...bearer(u.s));
    expect(me.status).toBe(403);
    const code = await requestOtp(t, u.s.phone);
    const again = await t.http
      .post('/v1/auth/otp/verify')
      .send({ phone: u.s.phone.local, code, deviceId: u.s.deviceId });
    expect(again.body.error.code).toBe('ACCOUNT_INACTIVE');
  });
});
