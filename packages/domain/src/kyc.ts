import { DomainError } from './errors.js';
import { type Cents, maxCents } from './money.js';

export type KycTier = 0 | 1 | 2;

/** OPEN-QUESTION: Q7 — tier limits are configurable; defaults from COMPLIANCE_SECURITY.md. */
export interface TierPolicy {
  readonly monthlyLimitCents: Readonly<Record<KycTier, Cents>>;
  /** Lowest tier allowed to link a source and invest. */
  readonly minInvestTier: KycTier;
  readonly minAgeYears: number;
}

export const DEFAULT_TIER_POLICY: TierPolicy = {
  monthlyLimitCents: { 0: 0n, 1: 10_000n, 2: 100_000n },
  minInvestTier: 1,
  minAgeYears: 18,
};

export function canInvest(tier: KycTier, policy: TierPolicy = DEFAULT_TIER_POLICY): boolean {
  return tier >= policy.minInvestTier && policy.monthlyLimitCents[tier] > 0n;
}

/** Remaining monthly investment allowance; never negative. */
export function tierRemainingCents(
  tier: KycTier,
  investedThisMonthCents: Cents,
  policy: TierPolicy = DEFAULT_TIER_POLICY,
): Cents {
  if (!canInvest(tier, policy)) return 0n;
  return maxCents(0n, policy.monthlyLimitCents[tier] - investedThisMonthCents);
}

/** Age in whole years on `onDate` (both YYYY-MM-DD business dates). */
export function ageOn(dob: string, onDate: string): number {
  const re = /^(\d{4})-(\d{2})-(\d{2})$/;
  const a = re.exec(dob);
  const b = re.exec(onDate);
  if (!a || !b) throw new DomainError('INVALID_DATE', 'dates must be YYYY-MM-DD');
  const [by, bm, bd] = a.slice(1).map(Number) as [number, number, number];
  const [ty, tm, td] = b.slice(1).map(Number) as [number, number, number];
  let age = ty - by;
  if (tm < bm || (tm === bm && td < bd)) age -= 1;
  return age;
}

export function isAdult(
  dob: string,
  onDate: string,
  policy: TierPolicy = DEFAULT_TIER_POLICY,
): boolean {
  return ageOn(dob, onDate) >= policy.minAgeYears;
}

export type NameCheck = 'MATCHED' | 'MISMATCHED' | 'UNVERIFIED';

/** Upper-case letters only, accents removed, one space between words. */
export function normaliseName(name: string): string[] {
  return name
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toUpperCase()
    .replace(/[^A-Z\s]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
}

/**
 * Does the name on a payment source match the KYC name (COMPLIANCE_SECURITY.md)?
 * Word order, case, accents and punctuation are ignored, and one name may leave out words the
 * other has (middle names), as long as at least two words agree, including the surname-like last
 * word of the shorter name. No holder name from the partner → UNVERIFIED (flag for review).
 * OPEN-QUESTION: the exact matching rule should be confirmed with the wallet partners.
 */
export function compareNames(kycName: string, holderName: string | null | undefined): NameCheck {
  if (!holderName?.trim()) return 'UNVERIFIED';
  const a = normaliseName(kycName);
  const b = normaliseName(holderName);
  if (a.length === 0 || b.length === 0) return 'UNVERIFIED';
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  const longSet = new Set(long);
  if (!short.every((w) => longSet.has(w))) return 'MISMATCHED';
  if (short.length === long.length) return 'MATCHED';
  return short.length >= 2 ? 'MATCHED' : 'MISMATCHED';
}
