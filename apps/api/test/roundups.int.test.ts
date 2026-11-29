import { randomUUID } from 'node:crypto';
import { type PartnerTransaction, signWebhook } from '@roundup/adapters';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LedgerService } from '../src/ledger/ledger.service.js';
import {
  bearer,
  createStack,
  type Session,
  type Stack,
  TEST_WEBHOOK_SECRET,
  verifiedUser,
  waitFor,
} from './helpers.js';

let t: Stack;
beforeAll(async () => {
  t = await createStack();
});
afterAll(() => t.close());

interface Linked {
  s: Session;
  sourceId: string;
  partnerRef: string;
}

let accountSeq = 0;
async function linkSource(s: Session): Promise<Omit<Linked, 's'>> {
  const account = `0778${String(Date.now() % 1e5).padStart(5, '0')}${accountSeq++ % 10}`;
  const start = await t.http
    .post('/v1/sources')
    .set(...bearer(s))
    .send({ provider: 'mock', type: 'WALLET', account })
    .expect(201);
  await t.http
    .post(`/v1/sources/${start.body.id}/confirm`)
    .set(...bearer(s))
    .expect(200);
  const row = await t.prisma.paymentSource.findUniqueOrThrow({ where: { id: start.body.id } });
  return { sourceId: row.id, partnerRef: row.partnerRef! };
}

async function linkedUser(): Promise<Linked> {
  const s = await verifiedUser(t);
  return { s, ...(await linkSource(s)) };
}

type Txn = Partial<PartnerTransaction>;

/** Have the mock wallet send these transactions (signed webhooks); wait until all are decided. */
async function sendViaMock(u: Linked, txns: Txn[], opts: { duplicateDeliveryRate?: number } = {}) {
  const res = await t.mock.inject({
    method: 'POST',
    url: `/mock/wallet/sources/${u.partnerRef}/transactions`,
    payload: {
      transactions: txns,
      duplicateDeliveryRate: opts.duplicateDeliveryRate ?? 0,
      duplicateTransactionRate: 0,
    },
  });
  const sent = (res.json() as { transactions: PartnerTransaction[] }).transactions;
  await waitDecided(sent.map((x) => x.partnerEventId));
  return sent;
}

async function waitDecided(partnerEventIds: string[]) {
  await waitFor(async () => {
    const n = await t.prisma.partnerTransactionEvent.count({
      where: { partnerEventId: { in: partnerEventIds }, outcome: { not: null } },
    });
    return n === partnerEventIds.length;
  });
}

async function outcomes(ids: string[]): Promise<Record<string, string>> {
  const rows = await t.prisma.partnerTransactionEvent.findMany({
    where: { partnerEventId: { in: ids } },
  });
  return Object.fromEntries(rows.map((r) => [r.partnerEventId, r.outcome!]));
}

const summary = async (s: Session) =>
  (
    await t.http
      .get('/v1/roundups/summary')
      .set(...bearer(s))
      .expect(200)
  ).body;
const pendingLedger = (userId: string) =>
  t.prisma.$transaction((tx) =>
    t.app.get(LedgerService).balance(tx, 'USER', userId, 'PENDING_ROUNDUPS'),
  );
const putSettings = (s: Session, body: Record<string, unknown>) =>
  t.http
    .put('/v1/settings/roundup')
    .set(...bearer(s))
    .send({ multiplier: 1, weeklyCapCents: 2000, topupCents: 0, paused: false, ...body });

const pay = (amountCents: number, extra: Txn = {}): Txn => ({
  partnerEventId: `txn-${randomUUID()}`,
  direction: 'OUT',
  currency: 'USD',
  kind: 'PAYMENT',
  amountCents,
  occurredAt: new Date().toISOString(),
  ...extra,
});

describe('M5 acceptance: the example week', () => {
  /**
   * PROVISIONAL example week (the PRD names "the example week (US$3.55)" but does not list it;
   * see docs/DECISIONS.md). Seven everyday payments round up to US$3.55 in total; every other
   * transaction type the PRD excludes is mixed in and must not count.
   */
  it('a week of wallet activity accrues exactly US$3.55 of pending round-ups', async () => {
    const u = await linkedUser();
    const other = await linkSource(u.s); // the user's second wallet

    const fuel = pay(2045, { counterparty: 'Fuel station' });
    const counted: [Txn, number][] = [
      [pay(260, { counterparty: 'Bakery (bread)' }), 40],
      [pay(100, { counterparty: 'Kombi fare' }), 0], // whole dollar → nothing
      [pay(1230, { counterparty: 'Supermarket groceries' }), 70],
      [pay(920, { counterparty: 'ZESA tokens' }), 80],
      [pay(355, { counterparty: 'Tuckshop' }), 45],
      [pay(715, { counterparty: 'Pharmacy' }), 85],
      [pay(1365, { counterparty: 'Hardware store' }), 35],
    ];
    const excluded: Txn[] = [
      fuel, // reversed below
      pay(2045, { kind: 'REVERSAL', direction: 'IN', reversesEventId: fuel.partnerEventId! }),
      pay(6500, { currency: 'ZWG', counterparty: 'Market (ZiG)' }),
      pay(20000, { direction: 'IN', kind: 'TRANSFER', counterparty: 'Salary' }),
      pay(15, { kind: 'FEE' }),
      pay(5000, { counterparty: other.partnerRef }), // to the user's own other wallet
      pay(1050, { kind: 'TRANSFER', counterparty: 'Friend' }), // P2P send
    ];

    const sent = await sendViaMock(u, [...counted.map(([x]) => x), ...excluded]);
    // Redeliver the pharmacy payment: a duplicate must not double count.
    const pharmacy = sent[5]!;
    await t.mock.state.webhooks.send('wallet', 'wallet.transaction', { ...pharmacy });
    await t.mock.state.webhooks.send(
      'wallet',
      'wallet.transaction',
      { ...pharmacy },
      `dup-${randomUUID()}`,
    );

    const sum = await summary(u.s);
    expect(sum).toMatchObject({
      thisWeekPendingCents: 355,
      thisWeekPendingDisplay: 'US$3.55',
      thisWeekRoundUps: 6,
      totalPendingCents: 355,
      weeklyCapCents: 2000,
      capRemainingCents: 1645,
      multiplier: 1,
      paused: false,
    });
    // Ledger memo balance equals the pending round-ups (balances derive from journals).
    expect(await pendingLedger(u.s.userId)).toBe(355n);

    const got = await outcomes(sent.map((x) => x.partnerEventId));
    expect(Object.values(got).filter((o) => o === 'ROUNDUP_CREATED')).toHaveLength(6);
    expect(got[sent[1]!.partnerEventId]).toBe('SKIPPED_WHOLE_DOLLAR');
    // The fuel payment is cancelled whichever arrives first (reversal or original).
    expect(['ROUNDUP_CREATED', 'SKIPPED_ALREADY_REVERSED']).toContain(got[fuel.partnerEventId!]);
    expect(await t.prisma.roundUp.count({ where: { userId: u.s.userId, status: 'PENDING' } })).toBe(
      6,
    );
    expect(got[sent[9]!.partnerEventId]).toBe('SKIPPED_UNSUPPORTED_CURRENCY');
    expect(got[sent[10]!.partnerEventId]).toBe('SKIPPED_INCOMING');
    expect(got[sent[11]!.partnerEventId]).toBe('SKIPPED_NOT_A_PAYMENT');
    expect(got[sent[12]!.partnerEventId]).toBe('SKIPPED_OWN_ACCOUNT_TRANSFER');
    expect(got[sent[13]!.partnerEventId]).toBe('SKIPPED_NOT_A_PAYMENT');

    const list = await t.http
      .get('/v1/roundups?status=PENDING')
      .set(...bearer(u.s))
      .expect(200);
    expect(list.body.items.map((i: { amountDisplay: string }) => i.amountDisplay).sort()).toEqual([
      'US$0.35',
      'US$0.40',
      'US$0.45',
      'US$0.70',
      'US$0.80',
      'US$0.85',
    ]);
  });
});

describe('round-up rules end to end', () => {
  it('multiplier and weekly cap; a reversal frees cap space', async () => {
    const u = await linkedUser();
    await putSettings(u.s, { multiplier: 3, weeklyCapCents: 200 }).expect(200);
    const [a, b, c] = await sendViaMock(u, [pay(260), pay(1230), pay(355)]);
    const got = await outcomes([a!.partnerEventId, b!.partnerEventId, c!.partnerEventId]);
    // Processing order isn't guaranteed; the total is: 120 + min(210, remaining) … capped at 200.
    expect((await summary(u.s)).thisWeekPendingCents).toBe(200);
    expect(Object.values(got)).toEqual(expect.arrayContaining(['ROUNDUP_CREATED_CAPPED']));
    expect(
      Object.values(got).filter((o) => o === 'SKIPPED_WEEKLY_CAP_REACHED').length,
    ).toBeGreaterThanOrEqual(1);

    const created = await t.prisma.roundUp.findMany({
      where: { userId: u.s.userId },
      include: { txnEvent: true },
    });
    const reversible = created[0]!;
    await sendViaMock(u, [
      pay(Number(reversible.txnAmountCents), {
        kind: 'REVERSAL',
        direction: 'IN',
        reversesEventId: reversible.txnEvent.partnerEventId,
      }),
    ]);
    const after = await summary(u.s);
    expect(after.thisWeekPendingCents).toBe(200 - Number(reversible.roundupCents));
    expect(after.capRemainingCents).toBe(Number(reversible.roundupCents));
    expect(await pendingLedger(u.s.userId)).toBe(BigInt(after.thisWeekPendingCents));
  });

  it('nothing accrues while paused; accrual resumes after', async () => {
    const u = await linkedUser();
    await putSettings(u.s, { paused: true }).expect(200);
    const [p] = await sendViaMock(u, [pay(260)]);
    expect((await outcomes([p!.partnerEventId]))[p!.partnerEventId]).toBe('SKIPPED_PAUSED');
    expect((await summary(u.s)).paused).toBe(true);
    await putSettings(u.s, { paused: false }).expect(200);
    await sendViaMock(u, [pay(260)]);
    expect((await summary(u.s)).thisWeekPendingCents).toBe(40);
  });

  it('never exceeds the cap under concurrent deliveries', async () => {
    const u = await linkedUser();
    await putSettings(u.s, { weeklyCapCents: 500 }).expect(200);
    const txns = Array.from(
      { length: 30 },
      () => ({ ...pay(260), sourceRef: u.partnerRef }) as PartnerTransaction,
    );
    await Promise.all(
      txns.map((x) => {
        const body = JSON.stringify({
          type: 'wallet.transaction',
          occurredAt: x.occurredAt,
          data: x,
        });
        return t.http
          .post('/v1/webhooks/wallet/mock')
          .set('content-type', 'application/json')
          .set(signWebhook(TEST_WEBHOOK_SECRET, `evt-${randomUUID()}`, body))
          .send(body)
          .expect(200);
      }),
    );
    await waitDecided(txns.map((x) => x.partnerEventId));
    const sum = await summary(u.s);
    expect(sum.thisWeekPendingCents).toBe(500); // 12 × 40 + one capped 20
    expect(sum.capRemainingCents).toBe(0);
    expect(await pendingLedger(u.s.userId)).toBe(500n);
  });

  it('ignores transactions from before the source was linked', async () => {
    const u = await linkedUser();
    const [old] = await sendViaMock(u, [
      pay(260, { occurredAt: new Date(Date.now() - 86_400_000).toISOString() }),
    ]);
    expect((await outcomes([old!.partnerEventId]))[old!.partnerEventId]).toBe(
      'SKIPPED_BEFORE_LINK',
    );
  });

  it('a reversal of an already swept round-up changes nothing (M6 will net it next sweep)', async () => {
    const u = await linkedUser();
    const [p] = await sendViaMock(u, [pay(260)]);
    await t.prisma.roundUp.updateMany({ where: { userId: u.s.userId }, data: { status: 'SWEPT' } });
    const [r] = await sendViaMock(u, [
      pay(260, { kind: 'REVERSAL', direction: 'IN', reversesEventId: p!.partnerEventId }),
    ]);
    expect((await outcomes([r!.partnerEventId]))[r!.partnerEventId]).toBe('REVERSAL_ALREADY_SWEPT');
  });
});

describe('settings, list and summary endpoints', () => {
  it('validates settings against policy and tier, and audits changes', async () => {
    const u = await linkedUser();
    const get = await t.http
      .get('/v1/settings/roundup')
      .set(...bearer(u.s))
      .expect(200);
    expect(get.body).toMatchObject({
      multiplier: 1,
      weeklyCapCents: 2000,
      weeklyCapDisplay: 'US$20.00',
      topupCents: 0,
      paused: false,
      limits: {
        maxMultiplier: 5,
        maxWeeklyCap: { cents: 2500, display: 'US$25.00' },
        topupRange: { min: { cents: 100 }, max: { cents: 5000 } },
      },
    });

    expect((await putSettings(u.s, { multiplier: 6 }).expect(400)).body.error.code).toBe(
      'INVALID_MULTIPLIER',
    );
    expect((await putSettings(u.s, { weeklyCapCents: 2501 }).expect(400)).body.error.code).toBe(
      'INVALID_WEEKLY_CAP',
    );
    expect((await putSettings(u.s, { topupCents: 50 }).expect(400)).body.error.code).toBe(
      'INVALID_TOPUP',
    );
    expect((await putSettings(u.s, { topupCents: 5001 }).expect(400)).body.error.code).toBe(
      'INVALID_TOPUP',
    );
    await putSettings(u.s, { multiplier: 1.5 }).expect(400);

    const ok = await putSettings(u.s, {
      multiplier: 2,
      weeklyCapCents: 2500,
      topupCents: 120,
    }).expect(200);
    expect(ok.body).toMatchObject({ multiplier: 2, weeklyCapCents: 2500, topupDisplay: 'US$1.20' });
    const audit = await t.prisma.auditLog.findFirst({
      where: { actorId: u.s.userId, action: 'ROUNDUP_SETTINGS_UPDATED' },
    });
    expect(audit).toMatchObject({
      before: { multiplier: 1, weeklyCapCents: '2000', topupCents: '0' },
      after: { multiplier: 2, weeklyCapCents: '2500', topupCents: '120' },
    });

    // Tier 2 users may set a higher cap.
    await t.prisma.user.update({ where: { id: u.s.userId }, data: { kycTier: 2 } });
    await putSettings(u.s, { weeklyCapCents: 25_000 }).expect(200);
  });

  it('summary includes next sweep (Friday 09:00 Harare) and top-up estimate', async () => {
    const u = await linkedUser();
    await putSettings(u.s, { topupCents: 120 }).expect(200);
    await sendViaMock(u, [pay(260), pay(1230)]);
    const sum = await summary(u.s);
    expect(sum).toMatchObject({
      thisWeekPendingCents: 110,
      topupCents: 120,
      nextSweepEstimateCents: 230,
      nextSweepEstimateDisplay: 'US$2.30',
    });
    const next = new Date(sum.nextSweepAt);
    expect(next.getUTCDay()).toBe(5);
    expect(next.getUTCHours()).toBe(7);
    expect(next.getTime()).toBeGreaterThan(Date.now());
    expect(next.getTime() - Date.now()).toBeLessThanOrEqual(7 * 86_400_000);
    expect(sum.weekKey).toMatch(/^\d{4}-W\d{2}$/);
  });

  it('lists round-ups newest first with cursor pagination and filters', async () => {
    const u = await linkedUser();
    await sendViaMock(u, [pay(260), pay(1230), pay(920)]);
    const p1 = await t.http
      .get('/v1/roundups?limit=2')
      .set(...bearer(u.s))
      .expect(200);
    expect(p1.body.items).toHaveLength(2);
    expect(p1.body.nextCursor).toBeTruthy();
    const p2 = await t.http
      .get(`/v1/roundups?limit=2&cursor=${p1.body.nextCursor}`)
      .set(...bearer(u.s))
      .expect(200);
    expect(p2.body.items).toHaveLength(1);
    expect(p2.body.nextCursor).toBeNull();
    const all = [...p1.body.items, ...p2.body.items];
    expect(new Set(all.map((i: { id: string }) => i.id)).size).toBe(3);
    expect(all[0]).toMatchObject({ status: 'PENDING', multiplier: 1, sourceId: u.sourceId });

    expect(
      (await t.http.get('/v1/roundups?status=CANCELLED').set(...bearer(u.s))).body.items,
    ).toHaveLength(0);
    await t.http
      .get('/v1/roundups?status=NOPE')
      .set(...bearer(u.s))
      .expect(400);
    await t.http
      .get('/v1/roundups?cursor=%%%')
      .set(...bearer(u.s))
      .expect(400);
    await t.http
      .get('/v1/roundups?limit=0')
      .set(...bearer(u.s))
      .expect(400);

    // Users only see their own round-ups.
    const other = await linkedUser();
    expect((await t.http.get('/v1/roundups').set(...bearer(other.s))).body.items).toHaveLength(0);
  });
});
