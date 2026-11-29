import { DomainError } from './errors.js';

/**
 * Cash amounts are integer US cents held as `bigint` — never floating point.
 * Persisted as `bigint` (`*_cents` columns).
 */
export type Cents = bigint;

export const ZERO_CENTS: Cents = 0n;
export const CENTS_PER_DOLLAR = 100n;

/** Convert an integer (number, bigint or integer string) into Cents. Rejects fractions/unsafe numbers. */
export function toCents(value: number | bigint | string): Cents {
  if (typeof value === 'bigint') return value;
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value)) {
      throw new DomainError('INVALID_CENTS', 'cents must be a safe integer');
    }
    return BigInt(value);
  }
  if (!/^-?\d+$/.test(value)) {
    throw new DomainError('INVALID_CENTS', 'cents must be an integer string');
  }
  return BigInt(value);
}

/** Parse a dollar string such as "2.60", "12", "0.4" into cents without floating point. */
export function parseDollars(value: string): Cents {
  const m = /^(-)?(\d+)(?:\.(\d{1,2}))?$/.exec(value.trim());
  if (!m) throw new DomainError('INVALID_AMOUNT', 'amount must look like 12 or 12.34');
  const [, sign, whole = '0', frac = ''] = m;
  const cents = BigInt(whole) * CENTS_PER_DOLLAR + BigInt(frac.padEnd(2, '0'));
  return sign ? -cents : cents;
}

/** Format cents for display, e.g. 355n → "US$3.55", -40n → "-US$0.40". */
export function formatCents(cents: Cents): string {
  const neg = cents < 0n;
  const abs = neg ? -cents : cents;
  const dollars = abs / CENTS_PER_DOLLAR;
  const rem = (abs % CENTS_PER_DOLLAR).toString().padStart(2, '0');
  const grouped = dollars.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${neg ? '-' : ''}US$${grouped}.${rem}`;
}

/** Convert cents to a JS number for JSON/adapter boundaries; throws if not safely representable. */
export function centsToNumber(cents: Cents): number {
  const n = Number(cents);
  if (!Number.isSafeInteger(n)) {
    throw new DomainError('UNSAFE_CENTS', 'cents exceed safe integer range');
  }
  return n;
}

export function minCents(a: Cents, b: Cents): Cents {
  return a < b ? a : b;
}

export function maxCents(a: Cents, b: Cents): Cents {
  return a > b ? a : b;
}

export function sumCents(values: Iterable<Cents>): Cents {
  let total = 0n;
  for (const v of values) total += v;
  return total;
}
