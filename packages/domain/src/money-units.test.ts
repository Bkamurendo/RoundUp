import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  centsToNumber,
  formatCents,
  maxCents,
  minCents,
  parseDollars,
  sumCents,
  toCents,
} from './money.js';
import { formatUnits, parsePrice, parseUnits, unitsForCents, valueInCents } from './units.js';

describe('money', () => {
  it('parses dollar strings without floating point', () => {
    expect(parseDollars('2.60')).toBe(260n);
    expect(parseDollars('2.6')).toBe(260n);
    expect(parseDollars('12')).toBe(1200n);
    expect(parseDollars(' 0.07 ')).toBe(7n);
    expect(parseDollars('-3.55')).toBe(-355n);
  });

  it.each(['2.605', 'abc', '', '1,000', '1e3', '.5'])('rejects %j', (v) => {
    expect(() => parseDollars(v)).toThrow();
  });

  it('formats for display', () => {
    expect(formatCents(355n)).toBe('US$3.55');
    expect(formatCents(0n)).toBe('US$0.00');
    expect(formatCents(-40n)).toBe('-US$0.40');
    expect(formatCents(123456789n)).toBe('US$1,234,567.89');
  });

  it('toCents accepts integers only', () => {
    expect(toCents(5)).toBe(5n);
    expect(toCents(5n)).toBe(5n);
    expect(toCents('-12')).toBe(-12n);
    expect(() => toCents(0.1)).toThrow();
    expect(() => toCents(2 ** 60)).toThrow();
    expect(() => toCents('1.5')).toThrow();
  });

  it('centsToNumber guards the safe-integer range', () => {
    expect(centsToNumber(355n)).toBe(355);
    expect(() => centsToNumber(2n ** 60n)).toThrow();
  });

  it('min/max/sum', () => {
    expect(minCents(1n, 2n)).toBe(1n);
    expect(minCents(3n, 2n)).toBe(2n);
    expect(maxCents(1n, 2n)).toBe(2n);
    expect(maxCents(3n, 2n)).toBe(3n);
    expect(sumCents([1n, 2n, 3n])).toBe(6n);
    expect(sumCents([])).toBe(0n);
  });

  it('property: parse(format(x)) round-trips', () => {
    fc.assert(
      fc.property(fc.bigInt({ min: 0n, max: 10n ** 12n }), (c) => {
        const s = formatCents(c).replace('US$', '').replace(/,/g, '');
        expect(parseDollars(s)).toBe(c);
      }),
    );
  });
});

describe('units and prices', () => {
  it('parses and formats micro-units', () => {
    expect(parseUnits('3.512345')).toBe(3_512_345n);
    expect(parseUnits('1')).toBe(1_000_000n);
    expect(parseUnits('0.5')).toBe(500_000n);
    expect(parseUnits('-0.000001')).toBe(-1n);
    expect(formatUnits(3_512_345n)).toBe('3.512345');
    expect(formatUnits(1n)).toBe('0.000001');
    expect(formatUnits(-1_500_000n)).toBe('-1.500000');
    expect(() => parseUnits('1.0000001')).toThrow();
    expect(() => parseUnits('x')).toThrow();
  });

  it('normalises prices to 8 dp and rejects bad prices', () => {
    expect(parsePrice('1')).toBe('1.00000000');
    expect(parsePrice('1.01234567')).toBe('1.01234567');
    expect(() => parsePrice('0')).toThrow('greater than zero');
    expect(() => parsePrice('-1')).toThrow();
    expect(() => parsePrice('1.123456789')).toThrow();
  });

  it('values holdings rounding down', () => {
    expect(valueInCents(3_512_345n, parsePrice('1.01'))).toBe(354n); // 3.5474684 → 354.74 → 354
    expect(valueInCents(1_000_000n, parsePrice('1'))).toBe(100n);
    expect(valueInCents(0n, parsePrice('1.5'))).toBe(0n);
  });

  it('computes units for an amount rounding up', () => {
    expect(unitsForCents(100n, parsePrice('1'))).toBe(1_000_000n);
    expect(unitsForCents(100n, parsePrice('3'))).toBe(333_334n);
    expect(() => unitsForCents(-1n, parsePrice('1'))).toThrow();
  });

  it('property: redeeming unitsForCents(x) is worth at least x (never under-pays)', () => {
    fc.assert(
      fc.property(
        fc.bigInt({ min: 0n, max: 10n ** 9n }),
        fc.integer({ min: 1, max: 99_999_999 }),
        (c, p) => {
          const price = parsePrice((p / 1e6).toFixed(6));
          expect(valueInCents(unitsForCents(c, price), price)).toBeGreaterThanOrEqual(c);
        },
      ),
    );
  });
});
