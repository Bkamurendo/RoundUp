import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { allocateUnits } from './allocation.js';

const sum = (xs: { units: bigint }[]) => xs.reduce((a, x) => a + x.units, 0n);

describe('allocateUnits', () => {
  it('single contributor receives all units', () => {
    expect(allocateUnits([{ userId: 'u1', amountCents: 355n }], 3_512_345n)).toEqual([
      { userId: 'u1', amountCents: 355n, units: 3_512_345n },
    ]);
  });

  it('splits evenly divisible amounts exactly', () => {
    const r = allocateUnits(
      [
        { userId: 'a', amountCents: 100n },
        { userId: 'b', amountCents: 300n },
      ],
      4_000_000n,
    );
    expect(r.map((x) => x.units)).toEqual([1_000_000n, 3_000_000n]);
  });

  it('hands the remainder to the largest contributors first', () => {
    // 3 equal-ish users, 10 micro-units: floors 3,3,3 → remainder 1
    const r = allocateUnits(
      [
        { userId: 'small', amountCents: 100n },
        { userId: 'big', amountCents: 101n },
        { userId: 'mid', amountCents: 100n },
      ],
      10n,
    );
    expect(sum(r)).toBe(10n);
    expect(r.find((x) => x.userId === 'big')!.units).toBe(4n);
  });

  it('breaks ties by userId ascending (deterministic)', () => {
    const r = allocateUnits(
      [
        { userId: 'c', amountCents: 1n },
        { userId: 'a', amountCents: 1n },
        { userId: 'b', amountCents: 1n },
      ],
      2n,
    );
    expect(r.map((x) => [x.userId, x.units])).toEqual([
      ['c', 0n],
      ['a', 1n],
      ['b', 1n],
    ]);
  });

  it('preserves input order', () => {
    const r = allocateUnits(
      [
        { userId: 'z', amountCents: 5n },
        { userId: 'y', amountCents: 50n },
      ],
      55n,
    );
    expect(r.map((x) => x.userId)).toEqual(['z', 'y']);
  });

  it('allocates zero units if none were issued', () => {
    const r = allocateUnits([{ userId: 'a', amountCents: 5n }], 0n);
    expect(r[0]!.units).toBe(0n);
  });

  it.each([
    ['empty input', [], 1n],
    ['negative units', [{ userId: 'a', amountCents: 1n }], -1n],
    ['zero amounts', [{ userId: 'a', amountCents: 0n }], 1n],
    [
      'duplicate users',
      [
        { userId: 'a', amountCents: 1n },
        { userId: 'a', amountCents: 2n },
      ],
      1n,
    ],
  ])('rejects %s', (_l, contributions, units) => {
    expect(() => allocateUnits(contributions, units)).toThrow();
  });

  it('property: always sums exactly to units issued; each share within 1 micro-unit of pro rata', () => {
    fc.assert(
      fc.property(
        fc.uniqueArray(
          fc.record({
            userId: fc.string({ minLength: 1, maxLength: 6 }),
            amountCents: fc.bigInt({ min: 1n, max: 5_000_000n }),
          }),
          { minLength: 1, maxLength: 200, selector: (c) => c.userId },
        ),
        fc.bigInt({ min: 0n, max: 10n ** 15n }),
        (contribs, issued) => {
          const r = allocateUnits(contribs, issued);
          expect(sum(r)).toBe(issued);
          const total = contribs.reduce((a, c) => a + c.amountCents, 0n);
          for (const x of r) {
            const floor = (x.amountCents * issued) / total;
            expect(x.units === floor || x.units === floor + 1n).toBe(true);
          }
        },
      ),
      { numRuns: 300 },
    );
  });
});
