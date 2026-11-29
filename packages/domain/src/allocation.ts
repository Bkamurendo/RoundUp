import { DomainError } from './errors.js';
import type { Cents } from './money.js';
import type { MicroUnits } from './units.js';

export interface Contribution {
  readonly userId: string;
  readonly amountCents: Cents;
}

export interface Allocation extends Contribution {
  readonly units: MicroUnits;
}

/**
 * Allocate units issued for a batch to contributors pro rata (DATA_MODEL.md):
 * each user gets floor(amount / total × issued) to 6 dp; the remainder is handed out one
 * micro-unit at a time in descending order of amount (ties: ascending userId) so the
 * allocations sum **exactly** to `unitsIssued`. Output order matches input order.
 */
export function allocateUnits(
  contributions: readonly Contribution[],
  unitsIssued: MicroUnits,
): Allocation[] {
  if (contributions.length === 0) {
    throw new DomainError('INVALID_ALLOCATION', 'no contributions to allocate');
  }
  if (unitsIssued < 0n) throw new DomainError('INVALID_ALLOCATION', 'units issued must be >= 0');
  const seen = new Set<string>();
  let total = 0n;
  for (const c of contributions) {
    if (c.amountCents <= 0n) {
      throw new DomainError('INVALID_ALLOCATION', 'contribution amounts must be positive');
    }
    if (seen.has(c.userId)) throw new DomainError('INVALID_ALLOCATION', 'duplicate userId');
    seen.add(c.userId);
    total += c.amountCents;
  }

  const units = contributions.map((c) => (c.amountCents * unitsIssued) / total); // bigint floor
  let remainder = unitsIssued - units.reduce((a, b) => a + b, 0n);

  const order = contributions
    .map((c, i) => ({ c, i }))
    .sort((a, b) =>
      a.c.amountCents === b.c.amountCents
        ? a.c.userId.localeCompare(b.c.userId)
        : a.c.amountCents > b.c.amountCents
          ? -1
          : 1,
    );
  // Each floor loses < 1 micro-unit, so remainder < contributions.length: one pass suffices.
  for (const { i } of order) {
    if (remainder === 0n) break;
    units[i] = (units[i] as bigint) + 1n;
    remainder -= 1n;
  }

  return contributions.map((c, i) => ({ ...c, units: units[i] as bigint }));
}
