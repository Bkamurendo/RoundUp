import { describe, expect, it } from 'vitest';
import { onDebitFailed, planSweep, sweepIdempotencyKey } from './sweep.js';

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
