import { randomUUID } from 'node:crypto';
import { postUnitsAllocated } from '@roundup/domain';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { LedgerService } from '../src/ledger/ledger.service.js';
import { PilotMetricsService } from '../src/pilot/pilot-metrics.service.js';
import { createAdmin, createTestApp, type TestApp } from './helpers.js';

/**
 * Pilot metrics count every user, so this file has its own database. Every number below can be
 * worked out by hand from the data set up here (Harare = UTC+2).
 */
let t: TestApp;
let metrics: PilotMetricsService;
const FUND_ID = '00000000-0000-4000-8000-0000000000aa';
const NOW = new Date('2027-06-30T08:00:00Z'); // Wed 30 June 2027, 10:00 Harare
const day = (iso: string) => new Date(iso);
const weeksAfter = (start: Date, w: number) => new Date(start.getTime() + w * 7 * 86_400_000);

beforeAll(async () => {
  t = await createTestApp({
    DATABASE_URL: inject('analyticsDatabaseUrl'),
    WORKERS_ENABLED: 'false',
    FUND_ID,
    COST_PER_DEBIT_USD: '0.05',
    COST_PER_SMS_USD: '0.02',
    COST_PER_PUSH_USD: '0',
  });
  metrics = t.app.get(PilotMetricsService);
  await seed();
});
afterAll(() => t.close());

const MARCH = day('2027-03-01T08:00:00Z');
const JUNE = day('2027-06-20T08:00:00Z');
let u1 = '';

async function user(createdAt: Date, steps: { pin?: boolean; consent?: boolean; kyc?: boolean }) {
  const u = await t.prisma.user.create({
    data: {
      phoneEnc: 'enc:test',
      phoneHash: randomUUID(),
      createdAt,
      kycTier: steps.kyc ? 1 : 0,
      pinHash: steps.pin ? 'argon2-test' : null,
    },
  });
  if (steps.consent)
    await t.prisma.consent.create({ data: { userId: u.id, type: 'TERMS', version: 'v1' } });
  return u;
}
async function link(userId: string, linkedAt: Date) {
  return t.prisma.paymentSource.create({
    data: {
      userId,
      type: 'WALLET',
      provider: 'MOCK',
      maskedAccount: '******0001',
      status: 'ACTIVE',
      linkedAt,
    },
  });
}
async function debit(
  userId: string,
  sourceId: string,
  at: Date,
  amountCents: bigint,
  status: 'SUCCEEDED' | 'ROLLED_OVER' = 'SUCCEEDED',
  attempts = 1,
) {
  const batch = await t.prisma.sweepBatch.create({
    data: { weekKey: `T-${randomUUID()}`, scheduledFor: at, status: 'CLOSED' },
  });
  await t.prisma.debitInstruction.create({
    data: {
      batchId: batch.id,
      userId,
      sourceId,
      amountCents,
      roundupPortionCents: amountCents,
      idempotencyKey: randomUUID(),
      status,
      attempts,
      createdAt: at,
    },
  });
}

async function seed() {
  // March cohort: two investors, one stopped at KYC, one at PIN, one did nothing (closed).
  const a = await user(MARCH, { pin: true, consent: true, kyc: true });
  u1 = a.id;
  const sa = await link(a.id, MARCH);
  for (const [w, cents] of [
    [1, 100n],
    [3, 200n],
    [6, 300n],
    [11, 400n],
  ] as const)
    await debit(a.id, sa.id, weeksAfter(MARCH, w), cents); // active at 4, 8 and 13 weeks
  const b = await user(MARCH, { pin: true, consent: true, kyc: true });
  const sb = await link(b.id, MARCH);
  await debit(b.id, sb.id, weeksAfter(MARCH, 2), 150n); // active at 4 weeks only
  await debit(b.id, sb.id, weeksAfter(MARCH, 9), 120n, 'ROLLED_OVER', 2); // failed: not active
  await user(MARCH, { pin: true, consent: true });
  await user(MARCH, { pin: true });
  const e = await user(MARCH, {});
  await t.prisma.user.update({ where: { id: e.id }, data: { status: 'CLOSED' } });
  // June cohort: too recent for any retention measure.
  const f = await user(JUNE, { pin: true, consent: true, kyc: true });
  const sf = await link(f.id, JUNE);
  await debit(f.id, sf.id, weeksAfter(JUNE, 0.5), 250n);

  // Withdrawals (all by user a, to its wallet).
  const w = (createdAt: string, status: 'PAID' | 'FAILED' | 'REQUESTED', paidAt?: string) =>
    t.prisma.withdrawal.create({
      data: {
        userId: a.id,
        destinationSourceId: sa.id,
        amountCents: 100n,
        idempotencyKey: randomUUID(),
        status,
        createdAt: day(createdAt),
        paidAt: paidAt ? day(paidAt) : null,
      },
    });
  await w('2027-06-01T08:00:00Z', 'PAID', '2027-06-02T07:00:00Z'); // Tue → Wed, 23 h: on time
  await w('2027-06-04T14:00:00Z', 'PAID', '2027-06-07T15:00:00Z'); // Fri 16:00 → Mon 17:00: late
  await w('2027-06-15T08:00:00Z', 'FAILED');
  await w('2027-06-28T08:00:00Z', 'REQUESTED'); // Mon; due Tue 10:00; still open → late

  // Complaints.
  await t.prisma.supportTicket.create({
    data: {
      userId: a.id,
      category: 'WITHDRAWAL',
      message: 'test',
      status: 'RESOLVED',
      openedAt: day('2027-06-07T08:00:00Z'),
      firstResponseAt: day('2027-06-07T12:00:00Z'), // 4 h
      resolvedAt: day('2027-06-08T08:00:00Z'), // 24 h
    },
  });
  await t.prisma.supportTicket.create({
    data: {
      userId: b.id,
      category: 'OTHER',
      message: 'test',
      status: 'IN_PROGRESS',
      openedAt: day('2027-06-11T14:00:00Z'), // Fri 16:00
      firstResponseAt: day('2027-06-14T15:00:00Z'), // Mon 17:00: 73 h, past the deadline
    },
  });

  // Messages in June (counted for costs).
  const msg = (channel: 'SMS' | 'PUSH', status: 'SENT' | 'FAILED') =>
    t.prisma.notification.create({
      data: { channel, template: 'TEST', status, createdAt: day('2027-06-10T08:00:00Z') },
    });
  for (let i = 0; i < 10; i++) await msg('SMS', 'SENT');
  for (let i = 0; i < 3; i++) await msg('PUSH', 'SENT');
  await msg('SMS', 'FAILED');

  // One unit held by user a, priced at 1.05.
  await t.prisma.fund.create({
    data: { id: FUND_ID, name: 'Test MMF', manager: 'M', licenceNo: 'L', custodian: 'C' },
  });
  await t.prisma.fundPrice.create({
    data: {
      fundId: FUND_ID,
      priceDate: new Date('2027-06-29'),
      pricePerUnit: '1.05000000',
      source: 'TEST',
    },
  });
  const ledger = t.app.get(LedgerService);
  await t.prisma.$transaction((tx) =>
    ledger.post(
      tx,
      postUnitsAllocated(
        { journalId: randomUUID(), refType: 'TEST', refId: 'pilot' },
        a.id,
        105n,
        1_000_000n,
      ),
    ),
  );
}

describe('pilot metrics', () => {
  it('headline numbers', async () => {
    const r = await metrics.report({ now: NOW });
    expect(r.headline).toEqual({
      users: 6,
      activeAccounts: 5,
      closedAccounts: 1,
      verified: 3,
      linked: 3,
      holders: 1,
      unitsHeld: '1.000000',
      valueCents: 105,
      priceDate: '2027-06-29',
    });
  });

  it('onboarding funnel by sign-up month', async () => {
    const { funnel } = await metrics.report({ now: NOW });
    expect(funnel.cohorts).toEqual([
      {
        cohort: '2027-03',
        signedUp: 5,
        pinSet: 4,
        consented: 3,
        verified: 2,
        linked: 2,
        collected: 2,
      },
      {
        cohort: '2027-06',
        signedUp: 1,
        pinSet: 1,
        consented: 1,
        verified: 1,
        linked: 1,
        collected: 1,
      },
    ]);
    expect(funnel.total).toEqual({
      signedUp: 6,
      pinSet: 5,
      consented: 4,
      verified: 3,
      linked: 3,
      collected: 3,
    });
  });

  it('retention: collected from in the 4 weeks before each point; only eligible users count', async () => {
    const { retention } = await metrics.report({ now: NOW });
    expect(retention.weeks).toEqual([4, 8, 13]);
    expect(retention.cohorts).toEqual([
      {
        cohort: '2027-03',
        weeks: {
          4: { eligible: 2, active: 2 },
          8: { eligible: 2, active: 1 },
          13: { eligible: 2, active: 1 },
        },
      },
      {
        cohort: '2027-06',
        weeks: {
          4: { eligible: 0, active: 0 },
          8: { eligible: 0, active: 0 },
          13: { eligible: 0, active: 0 },
        },
      },
    ]);
    expect(retention.total[13]).toEqual({ eligible: 2, active: 1 }); // "active after 3 months": 50%
  });

  it('average weekly sweep per swept user (failed collections excluded)', async () => {
    const { sweeps } = await metrics.report({ now: NOW });
    expect(sweeps.weeks).toHaveLength(7);
    expect(sweeps.averageCents).toBe(233); // (100+200+300+400+150+250) / 6, rounded
    expect(sweeps.weeks.find((w) => w.rolledOver === 1)).toMatchObject({
      usersSwept: 0,
      averageCents: null,
    });
  });

  it('withdrawals paid within 1 working day (weekends count against no one)', async () => {
    const { withdrawals } = await metrics.report({ now: NOW });
    expect(withdrawals).toEqual({
      requested: 4,
      paid: 2,
      paidWithin1WorkingDay: 1,
      openPastDeadline: 1,
      failed: 1,
      hoursToPay: { median: 23, p90: 73 },
    });
  });

  it('complaints per 1,000 users and handling times', async () => {
    const { complaints } = await metrics.report({ now: NOW });
    expect(complaints).toEqual({
      opened: 2,
      per1000Users: 333.3,
      acknowledgedWithin1WorkingDay: 1,
      resolved: 1,
      open: 1,
      hoursToFirstResponse: { median: 4, p90: 73 },
      hoursToResolve: { median: 24, p90: 24 },
    });
  });

  it('cost per sweep transaction from configured unit costs', async () => {
    const { costs } = await metrics.report({ now: NOW });
    expect(costs).toMatchObject({
      configured: true,
      debitAttempts: 8, // 6 single attempts + one collection tried twice
      successfulDebits: 6,
      smsSent: 10,
      pushSent: 3,
      totalUsd: '0.60', // 8 × 0.05 + 10 × 0.02 + 3 × 0
      perSweepTransactionUsd: '0.1000',
    });
  });

  it('a window limits withdrawals, complaints and costs to recent activity', async () => {
    const r = await metrics.report({ now: NOW, days: 7 });
    expect(r.window.days).toBe(7);
    expect(r.withdrawals.requested).toBe(1);
    expect(r.complaints.opened).toBe(0);
    expect(r.costs.smsSent).toBe(0);
    expect(r.funnel.total.signedUp).toBe(6); // cohorts are always since launch
  });

  it('ops read it in the console API; no personal data in the report', async () => {
    const viewer = await createAdmin(t, 'READ_ONLY');
    const res = await t.http
      .get('/admin/v1/pilot?days=30')
      .set(...viewer.auth)
      .expect(200);
    expect(res.body.window.days).toBe(30);
    expect(JSON.stringify(res.body)).not.toMatch(new RegExp(`${u1}|enc:|phone`, 'i'));
    await t.http.get('/admin/v1/pilot').expect(401);
  });
});
