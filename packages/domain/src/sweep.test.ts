import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import {
  debitAttemptKey,
  onDebitFailed,
  planSweep,
  planUserSweep,
  sweepIdempotencyKey,
} from './sweep.js';

const input = {
  pendingRoundupCents: 190n,
  topupCents: 0n,
  minSweepCents: 100n,
  tierRemainingCents: 10_000n,
};

describe('planSweep', () => {
  it('debits pending round-ups', () => {
    expect(planSweep(input)).toEqual({
      action: 'DEBIT',
      amountCents: 190n,
      roundupPortionCents: 190n,
      topupPortionCents: 0n,
      carriedOverCents: 0n,
      limitedByTier: false,
    });
  });

  it('adds the weekly top-up', () => {
    expect(planSweep({ ...input, topupCents: 165n })).toMatchObject({
      amountCents: 355n,
      roundupPortionCents: 190n,
      topupPortionCents: 165n,
    });
  });

  it('rolls over totals below the minimum (top-ups do not roll over)', () => {
    expect(planSweep({ ...input, pendingRoundupCents: 99n })).toEqual({
      action: 'ROLL_OVER',
      reason: 'BELOW_MINIMUM',
      carriedOverCents: 99n,
    });
  });

  it('exactly the minimum is swept', () => {
    expect(planSweep({ ...input, pendingRoundupCents: 100n })).toMatchObject({ action: 'DEBIT' });
  });

  it('a top-up alone can meet the minimum', () => {
    expect(planSweep({ ...input, pendingRoundupCents: 0n, topupCents: 100n })).toMatchObject({
      action: 'DEBIT',
      amountCents: 100n,
      roundupPortionCents: 0n,
    });
  });

  it('nothing pending and no top-up rolls over zero', () => {
    expect(planSweep({ ...input, pendingRoundupCents: 0n })).toEqual({
      action: 'ROLL_OVER',
      reason: 'BELOW_MINIMUM',
      carriedOverCents: 0n,
    });
  });

  it('limits by tier, prioritising round-ups over top-up', () => {
    expect(
      planSweep({
        ...input,
        pendingRoundupCents: 800n,
        topupCents: 500n,
        tierRemainingCents: 1000n,
      }),
    ).toEqual({
      action: 'DEBIT',
      amountCents: 1000n,
      roundupPortionCents: 800n,
      topupPortionCents: 200n,
      carriedOverCents: 0n,
      limitedByTier: true,
    });
  });

  it('carries over round-ups that exceed the tier allowance', () => {
    expect(
      planSweep({
        ...input,
        pendingRoundupCents: 1500n,
        topupCents: 500n,
        tierRemainingCents: 1000n,
      }),
    ).toMatchObject({
      amountCents: 1000n,
      roundupPortionCents: 1000n,
      topupPortionCents: 0n,
      carriedOverCents: 500n,
    });
  });

  it('rolls over everything when the tier allowance is exhausted', () => {
    expect(planSweep({ ...input, tierRemainingCents: 0n, topupCents: 500n })).toEqual({
      action: 'ROLL_OVER',
      reason: 'TIER_LIMIT_REACHED',
      carriedOverCents: 190n,
    });
  });

  it('rolls over when the tier allowance leaves less than the minimum', () => {
    expect(planSweep({ ...input, tierRemainingCents: 50n })).toMatchObject({
      action: 'ROLL_OVER',
      reason: 'BELOW_MINIMUM',
      carriedOverCents: 190n,
    });
  });

  it('rejects negative inputs', () => {
    expect(() => planSweep({ ...input, topupCents: -1n })).toThrow('topupCents');
  });
});

describe('sweepIdempotencyKey', () => {
  it('is deterministic per batch and user', () => {
    expect(sweepIdempotencyKey('b1', 'u1')).toBe('sweep:b1:u1');
    expect(sweepIdempotencyKey('b1', 'u1')).toBe(sweepIdempotencyKey('b1', 'u1'));
    expect(sweepIdempotencyKey('b1', 'u2')).not.toBe(sweepIdempotencyKey('b1', 'u1'));
  });
  it('requires both ids', () => {
    expect(() => sweepIdempotencyKey('', 'u1')).toThrow();
    expect(() => sweepIdempotencyKey('b1', '')).toThrow();
  });
});

describe('onDebitFailed — retry once after 24h, then roll over', () => {
  const failedAt = new Date('2026-11-27T07:00:00Z');
  it('schedules one retry 24h later', () => {
    expect(onDebitFailed(1, failedAt, 24)).toEqual({
      next: 'RETRY_SCHEDULED',
      retryAt: new Date('2026-11-28T07:00:00Z'),
    });
  });
  it('rolls over after the retry also fails', () => {
    expect(onDebitFailed(2, failedAt, 24)).toEqual({ next: 'ROLLED_OVER' });
    expect(onDebitFailed(3, failedAt, 24)).toEqual({ next: 'ROLLED_OVER' });
  });
  it('respects a custom max attempts', () => {
    expect(onDebitFailed(2, failedAt, 1, 3)).toMatchObject({ next: 'RETRY_SCHEDULED' });
  });
  it('rejects invalid attempt counts', () => {
    expect(() => onDebitFailed(0, failedAt, 24)).toThrow();
    expect(() => onDebitFailed(1.5, failedAt, 24)).toThrow();
  });
});

describe('planUserSweep', () => {
  const r = (id: string, cents: bigint) => ({ id, cents });
  const base = { topupCents: 0n, minSweepCents: 100n, tierRemainingCents: 10_000n, paused: false };

  it('debits all round-ups plus the top-up', () => {
    expect(
      planUserSweep({ ...base, roundUps: [r('a', 40n), r('b', 70n)], topupCents: 245n }),
    ).toEqual({
      action: 'DEBIT',
      amountCents: 355n,
      includedIds: ['a', 'b'],
      roundupPortionCents: 110n,
      topupPortionCents: 245n,
      carriedIds: [],
      limitedByTier: false,
    });
  });

  it('never splits a round-up; takes oldest first within the tier allowance', () => {
    const plan = planUserSweep({
      ...base,
      roundUps: [r('a', 600n), r('b', 300n), r('c', 400n), r('d', 50n)],
      tierRemainingCents: 1000n,
    });
    expect(plan).toMatchObject({
      action: 'DEBIT',
      amountCents: 900n,
      includedIds: ['a', 'b'],
      carriedIds: ['c', 'd'], // d would fit, but stays behind c (strict order)
      limitedByTier: true,
    });
  });

  it('top-up fills the allowance left after round-ups', () => {
    const plan = planUserSweep({
      ...base,
      roundUps: [r('a', 800n)],
      topupCents: 500n,
      tierRemainingCents: 1000n,
    });
    expect(plan).toMatchObject({
      amountCents: 1000n,
      roundupPortionCents: 800n,
      topupPortionCents: 200n,
    });
  });

  it('rolls over below the minimum, when paused, or when the tier allowance is used up', () => {
    expect(planUserSweep({ ...base, roundUps: [r('a', 40n), r('b', 50n)] })).toEqual({
      action: 'ROLL_OVER',
      reason: 'BELOW_MINIMUM',
      carriedIds: ['a', 'b'],
    });
    expect(planUserSweep({ ...base, roundUps: [r('a', 400n)], paused: true })).toEqual({
      action: 'ROLL_OVER',
      reason: 'PAUSED',
      carriedIds: ['a'],
    });
    expect(planUserSweep({ ...base, roundUps: [r('a', 400n)], tierRemainingCents: 0n })).toEqual({
      action: 'ROLL_OVER',
      reason: 'TIER_LIMIT_REACHED',
      carriedIds: ['a'],
    });
    expect(
      planUserSweep({ ...base, roundUps: [r('a', 400n)], tierRemainingCents: 60n }),
    ).toMatchObject({
      reason: 'TIER_LIMIT_REACHED',
    });
    expect(planUserSweep({ ...base, roundUps: [] })).toMatchObject({
      reason: 'BELOW_MINIMUM',
      carriedIds: [],
    });
  });

  it('a top-up alone can be swept', () => {
    expect(planUserSweep({ ...base, roundUps: [], topupCents: 100n })).toMatchObject({
      action: 'DEBIT',
      amountCents: 100n,
      includedIds: [],
    });
  });

  it('rejects invalid input', () => {
    expect(() => planUserSweep({ ...base, roundUps: [r('a', 0n)] })).toThrow();
    expect(() => planUserSweep({ ...base, roundUps: [], topupCents: -1n })).toThrow();
  });

  it('property: debit never exceeds the allowance; included + carried = all, in order', () => {
    fc.assert(
      fc.property(
        fc.array(fc.bigInt({ min: 1n, max: 5000n }), { maxLength: 30 }),
        fc.bigInt({ min: 0n, max: 5000n }),
        fc.bigInt({ min: 0n, max: 20_000n }),
        (cents, topup, allowance) => {
          const roundUps = cents.map((c, i) => r(`r${i}`, c));
          const plan = planUserSweep({
            roundUps,
            topupCents: topup,
            minSweepCents: 100n,
            tierRemainingCents: allowance,
            paused: false,
          });
          if (plan.action === 'DEBIT') {
            expect(plan.amountCents).toBeLessThanOrEqual(allowance);
            expect(plan.amountCents).toBeGreaterThanOrEqual(100n);
            expect([...plan.includedIds, ...plan.carriedIds]).toEqual(roundUps.map((x) => x.id));
            const sum = roundUps
              .filter((x) => plan.includedIds.includes(x.id))
              .reduce((a, x) => a + x.cents, 0n);
            expect(sum).toBe(plan.roundupPortionCents);
            expect(plan.roundupPortionCents + plan.topupPortionCents).toBe(plan.amountCents);
          } else {
            expect(plan.carriedIds).toEqual(roundUps.map((x) => x.id));
          }
        },
      ),
      { numRuns: 300 },
    );
  });
});

describe('debitAttemptKey', () => {
  it('first attempt uses the batch key; retries get their own', () => {
    expect(debitAttemptKey('sweep:b:u', 1)).toBe('sweep:b:u');
    expect(debitAttemptKey('sweep:b:u', 2)).toBe('sweep:b:u:retry1');
    expect(() => debitAttemptKey('k', 0)).toThrow();
  });
});
