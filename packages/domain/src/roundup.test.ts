import { describe, expect, it } from 'vitest';
import { parseDollars } from './money.js';
import {
  baseRoundUp,
  decideReversal,
  decideRoundUp,
  DEFAULT_ROUNDUP_POLICY,
  type RoundUpContext,
  type RoundUpSettings,
  type TransactionEvent,
  validateSettings,
} from './roundup.js';

const settings: RoundUpSettings = {
  multiplier: 1,
  weeklyCapCents: 2000n,
  topupCents: 0n,
  paused: false,
};

const ctx = (over: Partial<RoundUpContext> = {}): RoundUpContext => ({
  settings,
  policy: DEFAULT_ROUNDUP_POLICY,
  weekAccruedCents: 0n,
  seenEventIds: new Set(),
  linkedSourceRefs: new Set(['src-1', 'src-2']),
  ...over,
});

let n = 0;
const txn = (amount: string, over: Partial<TransactionEvent> = {}): TransactionEvent => ({
  partnerEventId: `evt-${++n}`,
  sourceRef: 'src-1',
  direction: 'OUT',
  amountCents: parseDollars(amount),
  currency: 'USD',
  kind: 'PAYMENT',
  ...over,
});

const amountOf = (d: ReturnType<typeof decideRoundUp>): bigint =>
  d.kind === 'ROUNDUP' ? d.roundupCents : 0n;

describe('baseRoundUp — PRD examples', () => {
  it.each([
    ['2.60', 40n],
    ['1.00', 0n],
    ['12.30', 70n],
    ['9.20', 80n],
    ['0.01', 99n],
    ['0.99', 1n],
    ['100.00', 0n],
    ['1234.56', 44n],
  ])('US$%s → %i cents', (amount, expected) => {
    expect(baseRoundUp(parseDollars(amount))).toBe(expected);
  });

  it('rejects non-positive amounts', () => {
    expect(() => baseRoundUp(0n)).toThrow('amount must be positive');
    expect(() => baseRoundUp(-5n)).toThrow();
  });
});

describe('decideRoundUp — eligibility', () => {
  it('rounds up an outgoing USD payment (US$2.60 → US$0.40)', () => {
    expect(decideRoundUp(txn('2.60'), ctx())).toEqual({
      kind: 'ROUNDUP',
      roundupCents: 40n,
      baseRoundupCents: 40n,
      multiplier: 1,
      capped: false,
    });
  });

  it('US$12.30 → US$0.70', () => expect(amountOf(decideRoundUp(txn('12.30'), ctx()))).toBe(70n));

  it('whole-dollar payments produce nothing (US$1.00 → US$0.00)', () => {
    expect(decideRoundUp(txn('1.00'), ctx())).toEqual({ kind: 'SKIP', reason: 'WHOLE_DOLLAR' });
  });

  it.each<[string, Partial<TransactionEvent>, string]>([
    ['incoming payments', { direction: 'IN' }, 'INCOMING'],
    ['fees', { kind: 'FEE' }, 'NOT_A_PAYMENT'],
    ['transfers', { kind: 'TRANSFER' }, 'NOT_A_PAYMENT'],
    ['reversal events', { kind: 'REVERSAL', reversesEventId: 'x' }, 'REVERSAL_EVENT'],
    ['ZiG transactions', { currency: 'ZWG' }, 'UNSUPPORTED_CURRENCY'],
    ['unlinked sources', { sourceRef: 'someone-else' }, 'SOURCE_NOT_LINKED'],
    ['payments to own linked source', { counterpartyRef: 'src-2' }, 'OWN_ACCOUNT_TRANSFER'],
    ['zero amounts', { amountCents: 0n }, 'INVALID_AMOUNT'],
    ['negative amounts', { amountCents: -260n }, 'INVALID_AMOUNT'],
  ])('excludes %s', (_label, over, reason) => {
    expect(decideRoundUp(txn('2.60', over), ctx())).toEqual({ kind: 'SKIP', reason });
  });

  it('still excludes ZiG when ACCEPT_ZWG is on (conversion undecided, Q5)', () => {
    const policy = { ...DEFAULT_ROUNDUP_POLICY, acceptZwg: true };
    expect(decideRoundUp(txn('2.60', { currency: 'ZWG' }), ctx({ policy })).kind).toBe('SKIP');
  });

  it('allows payments to third-party counterparties', () => {
    expect(amountOf(decideRoundUp(txn('2.60', { counterpartyRef: 'shop-77' }), ctx()))).toBe(40n);
  });

  it('ignores duplicate deliveries of the same partner event', () => {
    const t = txn('2.60');
    expect(decideRoundUp(t, ctx({ seenEventIds: new Set([t.partnerEventId]) }))).toEqual({
      kind: 'SKIP',
      reason: 'DUPLICATE_EVENT',
    });
  });

  it('checks duplicates before anything else', () => {
    const t = txn('2.60', { direction: 'IN' });
    expect(decideRoundUp(t, ctx({ seenEventIds: new Set([t.partnerEventId]) }))).toMatchObject({
      reason: 'DUPLICATE_EVENT',
    });
  });
});

describe('decideRoundUp — multiplier, pause, cap', () => {
  it.each([
    [1, 40n],
    [2, 80n],
    [3, 120n],
    [5, 200n],
  ])('multiplier ×%i on US$2.60 → %i cents', (multiplier, expected) => {
    const d = decideRoundUp(txn('2.60'), ctx({ settings: { ...settings, multiplier } }));
    expect(d).toMatchObject({ kind: 'ROUNDUP', roundupCents: expected, baseRoundupCents: 40n });
  });

  it('multiplier on a whole-dollar payment is still zero', () => {
    const d = decideRoundUp(txn('5.00'), ctx({ settings: { ...settings, multiplier: 5 } }));
    expect(d).toEqual({ kind: 'SKIP', reason: 'WHOLE_DOLLAR' });
  });

  it('rejects multipliers outside 1..max', () => {
    for (const multiplier of [0, 6, 1.5, -1]) {
      expect(() =>
        decideRoundUp(txn('2.60'), ctx({ settings: { ...settings, multiplier } })),
      ).toThrow('multiplier');
    }
  });

  it('accrues nothing while paused', () => {
    const d = decideRoundUp(txn('2.60'), ctx({ settings: { ...settings, paused: true } }));
    expect(d).toEqual({ kind: 'SKIP', reason: 'PAUSED' });
  });

  it('caps the round-up at the remaining weekly allowance', () => {
    const d = decideRoundUp(txn('2.60'), ctx({ weekAccruedCents: 1990n }));
    expect(d).toMatchObject({ kind: 'ROUNDUP', roundupCents: 10n, capped: true });
  });

  it('applies the cap after the multiplier', () => {
    const d = decideRoundUp(
      txn('2.60'),
      ctx({ settings: { ...settings, multiplier: 5 }, weekAccruedCents: 1900n }),
    );
    expect(d).toMatchObject({ roundupCents: 100n, capped: true });
  });

  it('exactly reaching the cap is not "capped"', () => {
    const d = decideRoundUp(txn('2.60'), ctx({ weekAccruedCents: 1960n }));
    expect(d).toMatchObject({ roundupCents: 40n, capped: false });
  });

  it('skips once the cap is reached or exceeded', () => {
    expect(decideRoundUp(txn('2.60'), ctx({ weekAccruedCents: 2000n }))).toMatchObject({
      reason: 'WEEKLY_CAP_REACHED',
    });
    expect(decideRoundUp(txn('2.60'), ctx({ weekAccruedCents: 2500n }))).toMatchObject({
      reason: 'WEEKLY_CAP_REACHED',
    });
  });

  it('a zero weekly cap stops all round-ups', () => {
    const d = decideRoundUp(txn('2.60'), ctx({ settings: { ...settings, weeklyCapCents: 0n } }));
    expect(d).toMatchObject({ reason: 'WEEKLY_CAP_REACHED' });
  });

  it('accumulates a realistic week, stopping at the cap', () => {
    const s = { ...settings, multiplier: 3, weeklyCapCents: 500n };
    const amounts = ['2.60', '1.00', '12.30', '9.20', '3.15', '4.45', '7.05'];
    let accrued = 0n;
    const seen = new Set<string>();
    for (const a of amounts) {
      const t = txn(a);
      const d = decideRoundUp(
        t,
        ctx({ settings: s, weekAccruedCents: accrued, seenEventIds: seen }),
      );
      seen.add(t.partnerEventId);
      accrued += amountOf(d);
    }
    // ×3: 120 + 0 + 210 + 240(capped to 170) → 500, rest skipped
    expect(accrued).toBe(500n);
  });
});

describe('validateSettings', () => {
  const p = DEFAULT_ROUNDUP_POLICY;
  it('accepts defaults and valid top-ups', () => {
    expect(() => validateSettings(settings, p)).not.toThrow();
    expect(() => validateSettings({ ...settings, topupCents: 100n }, p)).not.toThrow();
    expect(() => validateSettings({ ...settings, topupCents: 5000n }, p)).not.toThrow();
  });
  it('rejects top-ups outside US$1–US$50', () => {
    expect(() => validateSettings({ ...settings, topupCents: 99n }, p)).toThrow('top-up');
    expect(() => validateSettings({ ...settings, topupCents: 5001n }, p)).toThrow('top-up');
  });
  it('rejects negative caps and caps above the tier maximum', () => {
    expect(() => validateSettings({ ...settings, weeklyCapCents: -1n }, p)).toThrow('negative');
    expect(() => validateSettings(settings, p, 1000n)).toThrow('tier');
    expect(() => validateSettings(settings, p, 2000n)).not.toThrow();
  });
});

describe('decideReversal', () => {
  it('cancels a pending round-up', () => {
    expect(decideReversal({ status: 'PENDING', roundupCents: 40n })).toEqual({
      action: 'CANCEL',
      roundupCents: 40n,
    });
  });
  it('cancels a rolled-over (un-swept) round-up', () => {
    expect(decideReversal({ status: 'ROLLED_OVER', roundupCents: 70n })).toMatchObject({
      action: 'CANCEL',
    });
  });
  it('does nothing once swept', () => {
    expect(decideReversal({ status: 'SWEPT', roundupCents: 40n })).toEqual({
      action: 'NONE',
      reason: 'ALREADY_SWEPT',
    });
  });
  it('is idempotent for already-cancelled round-ups', () => {
    expect(decideReversal({ status: 'CANCELLED', roundupCents: 40n })).toMatchObject({
      reason: 'ALREADY_CANCELLED',
    });
  });
  it('handles reversals of transactions that produced no round-up', () => {
    expect(decideReversal(undefined)).toEqual({ action: 'NONE', reason: 'NO_ROUNDUP' });
  });
});
