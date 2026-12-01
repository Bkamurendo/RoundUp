import { randomUUID } from 'node:crypto';
import { type PartnerTransaction } from '@roundup/adapters';
import { parseUnits } from '@roundup/domain';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { inject } from 'vitest';
import { LedgerService } from '../src/ledger/ledger.service.js';
import { OutboxService } from '../src/outbox/outbox.service.js';
import {
  DAILY_RECON_SCHEDULER,
  JobsSchedulerService,
  WEEKLY_SWEEP_SCHEDULER,
} from '../src/jobs/jobs-scheduler.service.js';
import { SweepService } from '../src/sweep/sweep.service.js';
import {
  bearer,
  createAdmin,
  createStack,
  type Session,
  type Stack,
  verifiedUser,
  waitFor,
} from './helpers.js';

/**
 * The sweep acts on every user in the database, so this file runs against its own database
 * (other test files share the main test DB). Each test sweeps a distinct future business week.
 */
let t: Stack;
let sweep: SweepService;
let ledger: LedgerService;
const FUND_ID = '00000000-0000-4000-8000-00000000f00d';

beforeAll(async () => {
  t = await createStack({ DATABASE_URL: inject('isolatedDatabaseUrl') });
  sweep = t.app.get(SweepService);
  ledger = t.app.get(LedgerService);
  t.mock.state.opts.fundId = FUND_ID;
  await t.prisma.fund.upsert({
    where: { id: FUND_ID },
    update: {},
    create: {
      id: FUND_ID,
      name: 'Test MMF',
      manager: 'Test Manager',
      licenceNo: 'T-1',
      custodian: 'Test Custodian',
    },
  });
});
afterAll(() => t.close());

/** Friday 09:00 Harare of the n-th week after 2027-01-08 (each test uses its own week). */
const friday = (n: number) => new Date(Date.UTC(2027, 0, 8 + 7 * n, 7));

interface U {
  s: Session;
  sourceId: string;
  partnerRef: string;
}

let acct = 0;
async function user(
  opts: {
    account?: string;
    topupCents?: number;
    multiplier?: number;
    weeklyCapCents?: number;
  } = {},
): Promise<U> {
  const s = await verifiedUser(t);
  const account = opts.account ?? `0773${String(Date.now() % 1e5).padStart(5, '0')}${acct++ % 9}`; // never ends in 99 (mock: insufficient funds)
  const start = await t.http
    .post('/v1/sources')
    .set(...bearer(s))
    .send({ provider: 'mock', type: 'WALLET', account })
    .expect(201);
  await t.http
    .post(`/v1/sources/${start.body.id}/confirm`)
    .set(...bearer(s))
    .expect(200);
  if (opts.topupCents || opts.multiplier || opts.weeklyCapCents) {
    await t.http
      .put('/v1/settings/roundup')
      .set(...bearer(s))
      .send({
        multiplier: opts.multiplier ?? 1,
        weeklyCapCents: opts.weeklyCapCents ?? 2000,
        topupCents: opts.topupCents ?? 0,
        paused: false,
      })
      .expect(200);
  }
  const row = await t.prisma.paymentSource.findUniqueOrThrow({ where: { id: start.body.id } });
  return { s, sourceId: row.id, partnerRef: row.partnerRef! };
}

/** Spend through the mock wallet; waits until the round-ups are decided. */
async function spend(u: U, amounts: number[]) {
  const res = await t.mock.inject({
    method: 'POST',
    url: `/mock/wallet/sources/${u.partnerRef}/transactions`,
    payload: {
      transactions: amounts.map((amountCents) => ({ amountCents })),
      duplicateDeliveryRate: 0,
      duplicateTransactionRate: 0,
    },
  });
  const ids = (res.json() as { transactions: PartnerTransaction[] }).transactions.map(
    (x) => x.partnerEventId,
  );
  await waitFor(
    async () =>
      (await t.prisma.partnerTransactionEvent.count({
        where: { partnerEventId: { in: ids }, outcome: { not: null } },
      })) === ids.length,
  );
}

const bal = (userId: string, code: 'PENDING_ROUNDUPS' | 'IN_TRANSIT_TO_FUND' | 'FUND_UNITS_HELD') =>
  t.prisma.$transaction((tx) => ledger.balance(tx, 'USER', userId, code));

async function waitBatch(id: string, status: string) {
  await waitFor(
    async () => (await t.prisma.sweepBatch.findUniqueOrThrow({ where: { id } })).status === status,
    20_000,
  );
}

const debitOf = (batchId: string, userId: string) =>
  t.prisma.debitInstruction.findUnique({ where: { batchId_userId: { batchId, userId } } });

/** Debits the mock partner actually received for this user in this batch (any attempt). */
const partnerDebits = (batchId: string, userId: string) =>
  [...t.mock.state.debitsByKey.keys()].filter((k) => k.startsWith(`sweep:${batchId}:${userId}`));

async function stopTopups(users: U[]) {
  for (const u of users) {
    await t.prisma.roundUpSettings.update({
      where: { userId: u.s.userId },
      data: { topupCents: 0n },
    });
  }
}

/** Pretend the 24h retry delay has passed and dispatch. */
async function fastForwardRetries() {
  await t.prisma.outboxMessage.updateMany({
    where: { status: 'PENDING' },
    data: { nextAttemptAt: new Date(Date.now() - 1000) },
  });
  await t.app.get(OutboxService).dispatchDue();
}

describe('M6 acceptance', () => {
  it('sweeps, invests and allocates units exactly; re-running never double-debits', async () => {
    const a = await user({ topupCents: 165 });
    const b = await user();
    const c = await user({ topupCents: 100 });
    await spend(a, [260, 1230, 920]); // 40 + 70 + 80 = 190 (+165 top-up = 355)
    await spend(b, [715, 1365]); // 85 + 35 = 120
    await spend(c, [355]); // 45 (+100 top-up = 145)

    const batch = await sweep.runWeeklySweep(friday(0));
    expect(batch.weekKey).toBe('2027-W01');
    await waitBatch(batch.id, 'CLOSED');

    const expected: [U, bigint, bigint][] = [
      [a, 355n, 190n],
      [b, 120n, 120n],
      [c, 145n, 45n],
    ];
    for (const [u, amount, roundups] of expected) {
      const d = (await debitOf(batch.id, u.s.userId))!;
      expect(d).toMatchObject({
        status: 'SUCCEEDED',
        amountCents: amount,
        roundupPortionCents: roundups,
        attempts: 1,
      });
      expect(d.idempotencyKey).toBe(`sweep:${batch.id}:${u.s.userId}`);
      expect(
        await t.prisma.roundUp.count({
          where: { userId: u.s.userId, status: 'SWEPT', sweepBatchId: batch.id },
        }),
      ).toBeGreaterThan(0);
      expect(await bal(u.s.userId, 'PENDING_ROUNDUPS')).toBe(0n);
      expect(await bal(u.s.userId, 'IN_TRANSIT_TO_FUND')).toBe(0n);
    }

    // One subscription for the batch; allocations sum EXACTLY to the units issued.
    const orders = await t.prisma.fundOrder.findMany({
      where: { sweepBatchId: batch.id },
      include: { allocations: true },
    });
    expect(orders).toHaveLength(1);
    const order = orders[0]!;
    expect(order).toMatchObject({ status: 'CONFIRMED', type: 'SUBSCRIPTION' });
    const mine = order.allocations.filter((x) => expected.some(([u]) => u.s.userId === x.userId));
    expect(mine).toHaveLength(3);
    const issued = parseUnits(order.units!.toFixed(6));
    const allocated = order.allocations.reduce((s, x) => s + parseUnits(x.units.toFixed(6)), 0n);
    expect(allocated).toBe(issued);
    expect(order.amountCents).toBe(order.allocations.reduce((s, x) => s + x.amountCents, 0n));
    for (const x of mine)
      expect(await bal(x.userId, 'FUND_UNITS_HELD')).toBe(parseUnits(x.units.toFixed(6)));
    // Bigger contribution → more units.
    const units = (u: U) => parseUnits(mine.find((x) => x.userId === u.s.userId)!.units.toFixed(6));
    expect(units(a)).toBeGreaterThan(units(c));
    expect(units(c)).toBeGreaterThan(units(b));
    expect(t.sms.lastTo(a.s.phone.e164, 'SWEEP_INVESTED')?.vars).toMatchObject({
      amount: 'US$3.55',
    });

    // ---- Re-run everything: the batch, the outbox and the partner's result webhooks ----
    await sweep.runWeeklySweep(friday(0));
    await sweep.runWeeklySweep(new Date(friday(0).getTime() + 3600_000));
    await t.app.get(OutboxService).dispatchDue();
    for (const [u] of expected) {
      const d = (await debitOf(batch.id, u.s.userId))!;
      await t.mock.state.webhooks.send('wallet', 'wallet.debit.succeeded', {
        partnerRef: d.partnerRef,
        idempotencyKey: d.idempotencyKey,
        amountCents: Number(d.amountCents),
      });
    }
    await new Promise((r) => setTimeout(r, 500));
    for (const [u, amount] of expected) {
      expect(partnerDebits(batch.id, u.s.userId)).toHaveLength(1); // the partner was asked once
      expect(await t.prisma.debitInstruction.count({ where: { userId: u.s.userId } })).toBe(1);
      expect((await debitOf(batch.id, u.s.userId))!.amountCents).toBe(amount);
    }
    expect(await t.prisma.fundOrder.count({ where: { sweepBatchId: batch.id } })).toBe(1);
    expect(await t.prisma.unitAllocation.count({ where: { fundOrderId: order.id } })).toBe(
      order.allocations.length,
    );

    // Every journal in the ledger still balances per asset.
    const unbalanced = await t.prisma.$queryRaw<{ n: bigint }[]>`
      SELECT count(*)::bigint AS n FROM (
        SELECT journal_id, asset FROM journal_entries GROUP BY journal_id, asset HAVING sum(amount) <> 0
      ) x`;
    expect(unbalanced[0]!.n).toBe(0n);

    const auditActions = (
      await t.prisma.auditLog.findMany({
        where: { entityId: (await debitOf(batch.id, a.s.userId))!.id },
      })
    ).map((x) => x.action);
    expect(auditActions).toEqual(expect.arrayContaining(['DEBIT_INSTRUCTED', 'DEBIT_SUCCEEDED']));
    await stopTopups([a, c]);
  });

  it('a failed debit is retried once after 24h with a new key, then rolled over to next week', async () => {
    const u = await user();
    await spend(u, [260, 1230]); // 110
    await t.mock.inject({
      method: 'POST',
      url: '/mock/scenarios/debit-failure',
      payload: { count: 2, reason: 'INSUFFICIENT_FUNDS' },
    });

    const batch = await sweep.runWeeklySweep(friday(1));
    await waitFor(async () => (await debitOf(batch.id, u.s.userId))?.status === 'RETRY_SCHEDULED');
    const d1 = (await debitOf(batch.id, u.s.userId))!;
    expect(d1.failureReason).toBe('INSUFFICIENT_FUNDS');
    const hours = (d1.retryAt!.getTime() - Date.now()) / 3_600_000;
    expect(hours).toBeGreaterThan(23.9);
    expect(hours).toBeLessThanOrEqual(24);
    await waitFor(
      async () => t.sms.lastTo(u.s.phone.e164, 'DEBIT_FAILED')?.vars.next === 'RETRY_TOMORROW',
    );
    // Round-ups are held by the pending retry, so the batch can't close yet.
    expect(
      (await t.prisma.sweepBatch.findUniqueOrThrow({ where: { id: batch.id } })).status,
    ).not.toBe('CLOSED');

    await fastForwardRetries();
    await waitFor(async () => (await debitOf(batch.id, u.s.userId))?.status === 'ROLLED_OVER');
    expect(partnerDebits(batch.id, u.s.userId).sort()).toEqual([
      `sweep:${batch.id}:${u.s.userId}`,
      `sweep:${batch.id}:${u.s.userId}:retry1`,
    ]);
    expect(
      await t.prisma.roundUp.count({
        where: { userId: u.s.userId, status: 'ROLLED_OVER', debitInstructionId: null },
      }),
    ).toBe(2);
    expect(await bal(u.s.userId, 'PENDING_ROUNDUPS')).toBe(110n); // still committed, not debited
    await waitFor(
      async () => t.sms.lastTo(u.s.phone.e164, 'DEBIT_FAILED')?.vars.next === 'ROLLED_OVER',
    );
    await waitBatch(batch.id, 'CLOSED');

    // Next week the rolled-over round-ups are swept.
    const next = await sweep.runWeeklySweep(friday(2));
    await waitBatch(next.id, 'CLOSED');
    expect(await debitOf(next.id, u.s.userId)).toMatchObject({
      status: 'SUCCEEDED',
      amountCents: 110n,
    });
    expect(await bal(u.s.userId, 'PENDING_ROUNDUPS')).toBe(0n);
    expect(await bal(u.s.userId, 'FUND_UNITS_HELD')).toBeGreaterThan(0n);
  });

  it('a retry that succeeds later is invested by a second ("late") order in the same batch', async () => {
    const x = await user();
    const y = await user();
    await spend(x, [260, 1230]);
    await spend(y, [920, 355]);
    await t.mock.inject({
      method: 'POST',
      url: '/mock/scenarios/debit-failure',
      payload: { count: 1, reason: 'TIMEOUT' },
    });

    const batch = await sweep.runWeeklySweep(friday(3));
    await waitFor(
      async () =>
        (await t.prisma.fundOrder.count({
          where: { sweepBatchId: batch.id, status: 'CONFIRMED' },
        })) === 1,
    );
    const statuses = [
      (await debitOf(batch.id, x.s.userId))!.status,
      (await debitOf(batch.id, y.s.userId))!.status,
    ].sort();
    expect(statuses).toEqual(['RETRY_SCHEDULED', 'SUCCEEDED']);
    expect((await t.prisma.sweepBatch.findUniqueOrThrow({ where: { id: batch.id } })).status).toBe(
      'ALLOCATED',
    );

    await fastForwardRetries();
    await waitBatch(batch.id, 'CLOSED');
    const orders = await t.prisma.fundOrder.findMany({
      where: { sweepBatchId: batch.id },
      include: { allocations: true },
      orderBy: { createdAt: 'asc' },
    });
    expect(orders).toHaveLength(2);
    expect(orders.map((o) => o.idempotencyKey)).toEqual([`sub:${batch.id}:1`, `sub:${batch.id}:2`]);
    for (const o of orders) {
      expect(o.status).toBe('CONFIRMED');
      expect(o.allocations.reduce((s, a) => s + parseUnits(a.units.toFixed(6)), 0n)).toBe(
        parseUnits(o.units!.toFixed(6)),
      );
    }
    for (const u of [x, y]) expect((await debitOf(batch.id, u.s.userId))!.status).toBe('SUCCEEDED');
  });
});

describe('sweep rules', () => {
  it('below the US$1 minimum rolls over; next week the total is swept', async () => {
    const u = await user();
    await spend(u, [260]); // 40
    const w1 = await sweep.runWeeklySweep(friday(4));
    await waitBatch(w1.id, 'CLOSED');
    expect(await debitOf(w1.id, u.s.userId)).toBeNull();
    expect(await t.prisma.roundUp.findFirst({ where: { userId: u.s.userId } })).toMatchObject({
      status: 'ROLLED_OVER',
    });

    await spend(u, [1230]); // + 70 = 110
    const w2 = await sweep.runWeeklySweep(friday(5));
    await waitBatch(w2.id, 'CLOSED');
    expect(await debitOf(w2.id, u.s.userId)).toMatchObject({
      status: 'SUCCEEDED',
      amountCents: 110n,
    });
  });

  it('respects the KYC monthly limit (whole round-ups, oldest first) and pauses', async () => {
    const limited = await user({ multiplier: 5, weeklyCapCents: 2500 });
    await spend(limited, [260]); // 200
    await spend(limited, [1230]); // 350
    await spend(limited, [920]); // 400
    // Tier 1 = US$100/month; US$95 already invested this month → US$5 left.
    const when = friday(6);
    const dummy = await t.prisma.sweepBatch.create({
      data: { weekKey: `TEST-${randomUUID()}`, scheduledFor: when, status: 'CLOSED' },
    });
    await t.prisma.debitInstruction.create({
      data: {
        batchId: dummy.id,
        userId: limited.s.userId,
        sourceId: limited.sourceId,
        amountCents: 9500n,
        roundupPortionCents: 9500n,
        idempotencyKey: `test:${randomUUID()}`,
        status: 'SUCCEEDED',
        createdAt: new Date(when.getTime() - 86_400_000),
      },
    });

    const paused = await user();
    await spend(paused, [260, 1230]);
    await t.http
      .put('/v1/settings/roundup')
      .set(...bearer(paused.s))
      .send({ multiplier: 1, weeklyCapCents: 2000, topupCents: 0, paused: true })
      .expect(200);

    const batch = await sweep.runWeeklySweep(when);
    await waitBatch(batch.id, 'CLOSED');
    const d = (await debitOf(batch.id, limited.s.userId))!;
    expect(d).toMatchObject({ status: 'SUCCEEDED', amountCents: 200n, roundupPortionCents: 200n }); // 200 fits; 350 doesn't
    expect(
      await t.prisma.roundUp.count({ where: { userId: limited.s.userId, status: 'ROLLED_OVER' } }),
    ).toBe(2);
    expect(await bal(limited.s.userId, 'PENDING_ROUNDUPS')).toBe(750n);
    // AML: investment capped by the tier limit raises an alert for compliance.
    expect(
      await t.prisma.amlAlert.findFirst({
        where: { userId: limited.s.userId, rule: 'TIER_LIMIT_EXCEEDED' },
      }),
    ).not.toBeNull();

    expect(await debitOf(batch.id, paused.s.userId)).toBeNull();
    expect(
      await t.prisma.roundUp.count({ where: { userId: paused.s.userId, status: 'ROLLED_OVER' } }),
    ).toBe(2);
    expect((batch.totals as { rolledOver: number }).rolledOver).toBeGreaterThanOrEqual(1);
  });

  it('a rejected fund order is recorded for ops; the money stays in transit, not allocated', async () => {
    const u = await user();
    await spend(u, [260, 1230]);
    await t.mock.inject({
      method: 'POST',
      url: '/mock/scenarios/fund-rejection',
      payload: { count: 1 },
    });
    const batch = await sweep.runWeeklySweep(friday(7));
    await waitFor(
      async () =>
        (await t.prisma.fundOrder.findFirst({ where: { sweepBatchId: batch.id } }))?.status ===
        'REJECTED',
    );
    const order = (await t.prisma.fundOrder.findFirst({ where: { sweepBatchId: batch.id } }))!;
    expect(
      await t.prisma.auditLog.findFirst({
        where: { action: 'FUND_ORDER_REJECTED', entityId: order.id },
      }),
    ).not.toBeNull();
    expect(await bal(u.s.userId, 'IN_TRANSIT_TO_FUND')).toBe(110n);
    expect(await t.prisma.unitAllocation.count({ where: { fundOrderId: order.id } })).toBe(0);
    expect((await t.prisma.sweepBatch.findUniqueOrThrow({ where: { id: batch.id } })).status).toBe(
      'ORDERING',
    );
  });

  it('an allocation that stops part-way resumes on retry without double-posting', async () => {
    const users = [await user(), await user(), await user()];
    for (const u of users) await spend(u, [260, 1230]); // 40 + 70 = 110 each
    // One user per transaction, and the second chunk fails once (e.g. the worker died).
    sweep.allocationChunk = 1;
    const postMany = ledger.postMany.bind(ledger);
    let calls = 0;
    ledger.postMany = async (tx, journals) => {
      if (journals.some((j) => j.refType === 'UNIT_ALLOCATION') && ++calls === 2)
        throw new Error('worker stopped');
      return postMany(tx, journals);
    };
    try {
      const batch = await sweep.runWeeklySweep(friday(12));
      await waitBatch(batch.id, 'CLOSED'); // the webhook retry resumed the allocation
      const order = (await t.prisma.fundOrder.findFirst({
        where: { sweepBatchId: batch.id },
        include: { allocations: true },
      }))!;
      const debits = await t.prisma.debitInstruction.count({ where: { fundOrderId: order.id } });
      expect(order.allocations).toHaveLength(debits);
      expect(order.allocations.reduce((s, a) => s + parseUnits(a.units.toFixed(6)), 0n)).toBe(
        parseUnits(order.units!.toFixed(6)),
      );
      for (const u of users) {
        expect(await bal(u.s.userId, 'IN_TRANSIT_TO_FUND')).toBe(0n);
        const held = await bal(u.s.userId, 'FUND_UNITS_HELD');
        const alloc = order.allocations.find((a) => a.userId === u.s.userId)!;
        expect(held).toBe(parseUnits(alloc.units.toFixed(6))); // posted exactly once
      }
      expect(calls).toBeGreaterThan(2);
      // Nothing left for the daily reconciliation to finish.
      expect(await sweep.resumeAllocations()).toBe(0);
    } finally {
      ledger.postMany = postMany;
      sweep.allocationChunk = 2000;
    }
  });

  it('concurrent runs for the same week create one batch and one debit per user', async () => {
    const u = await user();
    await spend(u, [260, 1230]);
    const [b1, b2] = await Promise.all([
      sweep.runWeeklySweep(friday(8)),
      sweep.runWeeklySweep(friday(8)),
    ]);
    expect(b1.id).toBe(b2.id);
    await waitBatch(b1.id, 'CLOSED');
    expect(
      await t.prisma.debitInstruction.count({ where: { batchId: b1.id, userId: u.s.userId } }),
    ).toBe(1);
    expect(partnerDebits(b1.id, u.s.userId)).toHaveLength(1);
  });

  it('a reversal arriving while its round-up is in a debit leaves it in the sweep', async () => {
    const u = await user();
    await spend(u, [260]);
    const r = (await t.prisma.roundUp.findFirst({
      where: { userId: u.s.userId },
      include: { txnEvent: true },
    }))!;
    const dummy = await t.prisma.sweepBatch.create({
      data: { weekKey: `TEST-${randomUUID()}`, scheduledFor: new Date(), status: 'DEBITING' },
    });
    const d = await t.prisma.debitInstruction.create({
      data: {
        batchId: dummy.id,
        userId: u.s.userId,
        sourceId: u.sourceId,
        amountCents: 40n,
        roundupPortionCents: 40n,
        idempotencyKey: `test:${randomUUID()}`,
        status: 'SENT',
      },
    });
    await t.prisma.roundUp.update({ where: { id: r.id }, data: { debitInstructionId: d.id } });
    const res = await t.mock.inject({
      method: 'POST',
      url: `/mock/wallet/sources/${u.partnerRef}/transactions`,
      payload: {
        transactions: [
          {
            amountCents: 260,
            kind: 'REVERSAL',
            direction: 'IN',
            reversesEventId: r.txnEvent.partnerEventId,
          },
        ],
        duplicateDeliveryRate: 0,
        duplicateTransactionRate: 0,
      },
    });
    const rev = (res.json() as { transactions: PartnerTransaction[] }).transactions[0]!;
    await waitFor(
      async () =>
        (
          await t.prisma.partnerTransactionEvent.findFirst({
            where: { partnerEventId: rev.partnerEventId },
          })
        )?.outcome === 'REVERSAL_IN_SWEEP',
    );
    expect((await t.prisma.roundUp.findUniqueOrThrow({ where: { id: r.id } })).status).toBe(
      'PENDING',
    );
    // Clean up so later sweeps in this file don't see a half-made debit.
    await t.prisma.roundUp.update({
      where: { id: r.id },
      data: { debitInstructionId: null, status: 'CANCELLED' },
    });
    await t.prisma.debitInstruction.update({
      where: { id: d.id },
      data: { status: 'ROLLED_OVER' },
    });
  });
});

describe('ops actions on batches (reason required, audited)', () => {
  it('ops can send a scheduled retry now instead of waiting 24 h', async () => {
    const u = await user();
    await spend(u, [260, 1230]);
    await t.mock.inject({
      method: 'POST',
      url: '/mock/scenarios/debit-failure',
      payload: { count: 1 },
    });
    const batch = await sweep.runWeeklySweep(friday(10));
    await waitFor(async () => (await debitOf(batch.id, u.s.userId))?.status === 'RETRY_SCHEDULED');
    const d = (await debitOf(batch.id, u.s.userId))!;
    const ops = await createAdmin(t, 'OPS');
    await t.http
      .post(`/admin/v1/sweeps/${batch.id}/debits/${d.id}/retry`)
      .set(...ops.auth)
      .send({ reason: 'x' })
      .expect(400);
    await t.http
      .post(`/admin/v1/sweeps/${batch.id}/debits/${d.id}/retry`)
      .set(...ops.auth)
      .send({ reason: 'Customer topped up their wallet; retry now' })
      .expect(200);
    await waitBatch(batch.id, 'CLOSED');
    expect(await debitOf(batch.id, u.s.userId)).toMatchObject({ status: 'SUCCEEDED', attempts: 2 });
    expect(
      await t.prisma.auditLog.findFirst({
        where: { action: 'DEBIT_RETRY_FORCED', entityId: d.id, actorId: ops.id },
      }),
    ).not.toBeNull();
    await t.http
      .post(`/admin/v1/sweeps/${batch.id}/debits/${d.id}/retry`)
      .set(...ops.auth)
      .send({ reason: 'Trying again for no reason' })
      .expect(409);
  });

  it('ops can re-submit a subscription the fund rejected; the batch then closes', async () => {
    const u = await user();
    await spend(u, [260, 1230]);
    await t.mock.inject({
      method: 'POST',
      url: '/mock/scenarios/fund-rejection',
      payload: { count: 1 },
    });
    const batch = await sweep.runWeeklySweep(friday(11));
    await waitFor(
      async () =>
        (await t.prisma.fundOrder.findFirst({ where: { sweepBatchId: batch.id } }))?.status ===
        'REJECTED',
    );
    const rejected = (await t.prisma.fundOrder.findFirst({ where: { sweepBatchId: batch.id } }))!;
    const ops = await createAdmin(t, 'OPS');
    const res = await t.http
      .post(`/admin/v1/sweeps/${batch.id}/orders/${rejected.id}/resubmit`)
      .set(...ops.auth)
      .send({ reason: 'Fund manager fixed the cut-off issue; resubmitting' })
      .expect(200);
    expect(res.body.idempotencyKey).toBe(`sub:${batch.id}:2`);
    await waitBatch(batch.id, 'CLOSED');
    expect(await bal(u.s.userId, 'IN_TRANSIT_TO_FUND')).toBe(0n);
    expect(await bal(u.s.userId, 'FUND_UNITS_HELD')).toBeGreaterThan(0n);
  });
});

describe('scheduling and ops', () => {
  it('registers the weekly sweep on SWEEP_CRON in Harare time', async () => {
    const sched = await t.app
      .get(JobsSchedulerService)
      .queue.getJobScheduler(WEEKLY_SWEEP_SCHEDULER);
    expect(sched).toMatchObject({ pattern: '0 9 * * 5', tz: 'Africa/Harare' });
    expect(new Date(Number(sched!.next)).getUTCDay()).toBe(5);
    const recon = await t.app
      .get(JobsSchedulerService)
      .queue.getJobScheduler(DAILY_RECON_SCHEDULER);
    expect(recon).toMatchObject({ pattern: '30 6 * * *', tz: 'Africa/Harare' });
  });

  it('ops can list, inspect and run sweeps; read-only cannot run', async () => {
    const ops = await createAdmin(t, 'OPS');
    const ro = await createAdmin(t, 'READ_ONLY');
    const list = await t.http
      .get('/admin/v1/sweeps')
      .set(...ops.auth)
      .expect(200);
    const first = list.body.batches.find((b: { weekKey: string }) => b.weekKey === '2027-W01');
    expect(first).toMatchObject({ status: 'CLOSED' });
    const detail = await t.http
      .get(`/admin/v1/sweeps/${first.id}`)
      .set(...ro.auth)
      .expect(200);
    expect(detail.body.orders[0]).toMatchObject({ status: 'CONFIRMED' });
    expect(detail.body.debits).toEqual(
      expect.arrayContaining([expect.objectContaining({ status: 'SUCCEEDED' })]),
    );

    await t.http
      .post('/admin/v1/sweeps/run')
      .set(...ro.auth)
      .expect(403);
    const run = await t.http
      .post('/admin/v1/sweeps/run')
      .set(...ops.auth)
      .expect(200);
    expect(run.body.weekKey).toMatch(/^\d{4}-W\d{2}$/);
    expect(
      await t.prisma.auditLog.findFirst({
        where: { action: 'SWEEP_RUN_REQUESTED', actorId: ops.id },
      }),
    ).not.toBeNull();
    await t.http
      .get(`/admin/v1/sweeps/${randomUUID()}`)
      .set(...ops.auth)
      .expect(404);
  });
});
