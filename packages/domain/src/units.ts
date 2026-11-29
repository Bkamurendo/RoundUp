import Decimal from 'decimal.js';
import { DomainError } from './errors.js';
import type { Cents } from './money.js';

/**
 * Fund units are held as integer **micro-units** (1 unit = 1,000,000 micro-units) as `bigint`,
 * so sums and remainders are exact. Persisted as `numeric(24,6)`.
 */
export type MicroUnits = bigint;
export const MICRO_PER_UNIT = 1_000_000n;
export const UNIT_DP = 6;
export const PRICE_DP = 8;

const D = Decimal.clone({ precision: 50, rounding: Decimal.ROUND_DOWN });

/** Parse a units string with up to 6 dp, e.g. "3.512345" → 3512345n. */
export function parseUnits(value: string): MicroUnits {
  const m = /^(-)?(\d+)(?:\.(\d{1,6}))?$/.exec(value.trim());
  if (!m) throw new DomainError('INVALID_UNITS', 'units must have at most 6 decimal places');
  const [, sign, whole = '0', frac = ''] = m;
  const micro = BigInt(whole) * MICRO_PER_UNIT + BigInt(frac.padEnd(UNIT_DP, '0'));
  return sign ? -micro : micro;
}

/** Format micro-units as a fixed 6 dp string, e.g. 3512345n → "3.512345". */
export function formatUnits(micro: MicroUnits): string {
  const neg = micro < 0n;
  const abs = neg ? -micro : micro;
  const frac = (abs % MICRO_PER_UNIT).toString().padStart(UNIT_DP, '0');
  return `${neg ? '-' : ''}${abs / MICRO_PER_UNIT}.${frac}`;
}

/** A price (US$ per unit) with up to 8 dp, validated and normalised. Persisted as `numeric(24,8)`. */
export type Price = string & { readonly __brand: 'Price' };

export function parsePrice(value: string): Price {
  const trimmed = value.trim();
  if (!/^\d+(?:\.\d{1,8})?$/.test(trimmed)) {
    throw new DomainError('INVALID_PRICE', 'price must be a positive decimal with at most 8 dp');
  }
  const d = new D(trimmed);
  if (d.lte(0)) throw new DomainError('INVALID_PRICE', 'price must be greater than zero');
  return d.toFixed(PRICE_DP) as Price;
}

/** Market value of a holding in cents, rounded down (never overstate a balance). */
export function valueInCents(units: MicroUnits, price: Price): Cents {
  const cents = new D(units.toString())
    .div(MICRO_PER_UNIT.toString())
    .mul(price)
    .mul(100)
    .toDecimalPlaces(0, Decimal.ROUND_DOWN);
  return BigInt(cents.toFixed(0));
}

/**
 * Units needed to realise `cents` at `price`, rounded **up** to the next micro-unit so the
 * redemption covers the requested amount. Callers must cap at the units actually held.
 */
export function unitsForCents(cents: Cents, price: Price): MicroUnits {
  if (cents < 0n) throw new DomainError('INVALID_AMOUNT', 'amount must not be negative');
  const micro = new D(cents.toString())
    .div(100)
    .div(price)
    .mul(MICRO_PER_UNIT.toString())
    .toDecimalPlaces(0, Decimal.ROUND_UP);
  return BigInt(micro.toFixed(0));
}
