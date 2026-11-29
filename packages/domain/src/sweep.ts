import { DomainError } from './errors.js';
import { type Cents, minCents } from './money.js';

export interface SweepInput {
  /** All un-swept round-ups for the user, including rolled-over amounts. */
  readonly pendingRoundupCents: Cents;
  /** This week's fixed top-up (0 if none). */
  readonly topupCents: Cents;
  /** Minimum debit; smaller totals roll over. OPEN-QUESTION: Q6 — default US$1. */
  readonly minSweepCents: Cents;
  /** Remaining monthly investment allowance for the user's KYC tier. */
  readonly tierRemainingCents: Cents;
}

export type SweepPlan =
  | {
      readonly action: 'DEBIT';
      readonly amountCents: Cents;
      /** Portion of the debit that releases pending round-up memo balances. */
      readonly roundupPortionCents: Cents;
      readonly topupPortionCents: Cents;
      /** Round-ups left pending because of the tier limit; they roll over. */
      readonly carriedOverCents: Cents;
      readonly limitedByTier: boolean;
    }
  | {
      readonly action: 'ROLL_OVER';
      readonly reason: 'BELOW_MINIMUM' | 'TIER_LIMIT_REACHED';
      /** Round-ups that stay pending into next week. Top-ups never roll over. */
      readonly carriedOverCents: Cents;
    };

/**
 * Plan one user's weekly debit. Round-ups take priority over the top-up when the tier limit
 * binds, so the user's committed round-ups are invested first.
 */
export function planSweep(input: SweepInput): SweepPlan {
  const { pendingRoundupCents: pending, topupCents, minSweepCents, tierRemainingCents } = input;
  for (const [name, v] of Object.entries({
    pending,
    topupCents,
    minSweepCents,
    tierRemainingCents,
  })) {
    if (v < 0n) throw new DomainError('INVALID_SWEEP_INPUT', `${name} must not be negative`);
  }

  const allowance = tierRemainingCents;
  if (allowance === 0n && pending + topupCents > 0n) {
    return { action: 'ROLL_OVER', reason: 'TIER_LIMIT_REACHED', carriedOverCents: pending };
  }

  const roundupPortion = minCents(pending, allowance);
  const topupPortion = minCents(topupCents, allowance - roundupPortion);
  const amount = roundupPortion + topupPortion;
  const limitedByTier = amount < pending + topupCents;

  if (amount < minSweepCents) {
    return { action: 'ROLL_OVER', reason: 'BELOW_MINIMUM', carriedOverCents: pending };
  }
  return {
    action: 'DEBIT',
    amountCents: amount,
    roundupPortionCents: roundupPortion,
    topupPortionCents: topupPortion,
    carriedOverCents: pending - roundupPortion,
    limitedByTier,
  };
}

/** Deterministic idempotency key for a sweep debit (ARCHITECTURE.md flow B). */
export function sweepIdempotencyKey(batchId: string, userId: string): string {
  if (!batchId || !userId) throw new DomainError('INVALID_KEY', 'batchId and userId are required');
  return `sweep:${batchId}:${userId}`;
}

export type DebitFailureOutcome =
  { readonly next: 'RETRY_SCHEDULED'; readonly retryAt: Date } | { readonly next: 'ROLLED_OVER' };

/**
 * After a failed debit: retry once after `retryHours`, then roll over (PRD §4).
 * `attempts` counts sends made so far, including the one that just failed.
 */
export function onDebitFailed(
  attempts: number,
  failedAt: Date,
  retryHours: number,
  maxAttempts = 2,
): DebitFailureOutcome {
  if (!Number.isInteger(attempts) || attempts < 1) {
    throw new DomainError('INVALID_ATTEMPTS', 'attempts must be a positive integer');
  }
  if (attempts >= maxAttempts) return { next: 'ROLLED_OVER' };
  return {
    next: 'RETRY_SCHEDULED',
    retryAt: new Date(failedAt.getTime() + retryHours * 3_600_000),
  };
}

export interface PendingRoundUp {
  readonly id: string;
  readonly cents: Cents;
}

export type UserSweepPlan =
  | {
      readonly action: 'DEBIT';
      readonly amountCents: Cents;
      /** Round-ups included in this debit (whole round-ups, oldest first). */
      readonly includedIds: readonly string[];
      readonly roundupPortionCents: Cents;
      readonly topupPortionCents: Cents;
      /** Round-ups left for a later sweep because of the tier allowance. */
      readonly carriedIds: readonly string[];
      readonly limitedByTier: boolean;
    }
  | {
      readonly action: 'ROLL_OVER';
      readonly reason: 'BELOW_MINIMUM' | 'TIER_LIMIT_REACHED' | 'PAUSED';
      readonly carriedIds: readonly string[];
    };

/**
 * Plan one user's weekly debit over concrete round-ups. Round-ups are never split: they are
 * taken oldest first while they fit in the tier allowance; the top-up fills what is left.
 * Totals below the minimum roll over (top-ups never roll over). Paused users roll over.
 * `roundUps` must be ordered oldest first.
 */
export function planUserSweep(input: {
  roundUps: readonly PendingRoundUp[];
  topupCents: Cents;
  minSweepCents: Cents;
  tierRemainingCents: Cents;
  paused: boolean;
}): UserSweepPlan {
  const { roundUps, topupCents, minSweepCents, tierRemainingCents, paused } = input;
  if (topupCents < 0n || minSweepCents < 0n || tierRemainingCents < 0n) {
    throw new DomainError('INVALID_SWEEP_INPUT', 'amounts must not be negative');
  }
  for (const r of roundUps) {
    if (r.cents <= 0n) throw new DomainError('INVALID_SWEEP_INPUT', 'round-ups must be positive');
  }
  const allIds = roundUps.map((r) => r.id);
  if (paused) return { action: 'ROLL_OVER', reason: 'PAUSED', carriedIds: allIds };

  const included: string[] = [];
  const carried: string[] = [];
  let roundupPortion = 0n;
  for (const r of roundUps) {
    // Once one round-up doesn't fit, later ones wait too (keeps strict oldest-first order).
    if (carried.length === 0 && roundupPortion + r.cents <= tierRemainingCents) {
      included.push(r.id);
      roundupPortion += r.cents;
    } else {
      carried.push(r.id);
    }
  }
  const topupPortion = minCents(topupCents, tierRemainingCents - roundupPortion);
  const amount = roundupPortion + topupPortion;
  const wanted = roundUps.reduce((a, r) => a + r.cents, 0n) + topupCents;

  if (amount < minSweepCents) {
    // The allowance (not the user's total) is what keeps this under the minimum.
    const tierBound = wanted >= minSweepCents && tierRemainingCents < minSweepCents;
    return {
      action: 'ROLL_OVER',
      reason: tierBound ? 'TIER_LIMIT_REACHED' : 'BELOW_MINIMUM',
      carriedIds: allIds,
    };
  }
  return {
    action: 'DEBIT',
    amountCents: amount,
    includedIds: included,
    roundupPortionCents: roundupPortion,
    topupPortionCents: topupPortion,
    carriedIds: carried,
    limitedByTier: amount < wanted,
  };
}

/**
 * Idempotency key for a given debit attempt. Attempt 1 uses the batch key; a retry after a
 * failure is a new debit at the partner, so it needs its own key. Re-sending the same attempt
 * (e.g. after a timeout) reuses that attempt's key, so the partner never debits twice.
 */
export function debitAttemptKey(baseKey: string, attempt: number): string {
  if (!Number.isInteger(attempt) || attempt < 1) {
    throw new DomainError('INVALID_ATTEMPTS', 'attempt must be a positive integer');
  }
  return attempt === 1 ? baseKey : `${baseKey}:retry${attempt - 1}`;
}
