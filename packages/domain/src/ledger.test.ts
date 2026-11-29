import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  type AccountCode,
  accountKey,
  balanceOf,
  createJournal,
  deriveBalances,
  isBalanced,
  type Journal,
  type Posting,
  postDebitSucceeded,
  postRoundUpAccrued,
  postRoundUpCancelled,
  postUnitsAllocated,
  postUnitsRedeemed,
  systemAccount,
  UnbalancedJournalError,
  userAccount,
} from './ledger.js';

let seq = 0;
const ref = () => ({ journalId: `j${++seq}`, refType: 'TEST', refId: `r${seq}` });
const U = 'user-1';

describe('createJournal — invariants', () => {
  it('accepts a balanced journal and tags entries with assets', () => {
    const j = createJournal({
      ...ref(),
      postings: [
        { account: userAccount(U, 'PENDING_ROUNDUPS'), amount: 40n },
        { account: systemAccount('COMMITMENTS_CONTRA'), amount: -40n },
      ],
    });
    expect(j.entries.map((e) => e.asset)).toEqual(['USD_CENTS', 'USD_CENTS']);
    expect(isBalanced(j)).toBe(true);
  });

  it('rejects unbalanced journals', () => {
    expect(() =>
      createJournal({
        ...ref(),
        postings: [
          { account: userAccount(U, 'PENDING_ROUNDUPS'), amount: 40n },
          { account: systemAccount('COMMITMENTS_CONTRA'), amount: -39n },
        ],
      }),
    ).toThrow(UnbalancedJournalError);
  });

  it('balances each asset separately (cents cannot offset units)', () => {
    expect(() =>
      createJournal({
        ...ref(),
        postings: [
          { account: userAccount(U, 'IN_TRANSIT_TO_FUND'), amount: -100n },
          { account: userAccount(U, 'FUND_UNITS_HELD'), amount: 100n },
        ],
      }),
    ).toThrow(/USD_CENTS sums to -100/);
  });

  it.each<[string, Posting[]]>([
    ['fewer than two postings', [{ account: userAccount(U, 'PENDING_ROUNDUPS'), amount: 0n }]],
    [
      'zero amounts',
      [
        { account: userAccount(U, 'PENDING_ROUNDUPS'), amount: 0n },
        { account: systemAccount('COMMITMENTS_CONTRA'), amount: 0n },
      ],
    ],
    [
      'system accounts posted as user-owned',
      [
        { account: userAccount(U, 'COMMITMENTS_CONTRA'), amount: 1n },
        { account: userAccount(U, 'PENDING_ROUNDUPS'), amount: -1n },
      ],
    ],
    [
      'user accounts without an owner id',
      [
        { account: userAccount('', 'PENDING_ROUNDUPS'), amount: 1n },
        { account: systemAccount('COMMITMENTS_CONTRA'), amount: -1n },
      ],
    ],
    [
      'unknown account codes',
      [
        { account: systemAccount('NOPE' as AccountCode), amount: 1n },
        { account: systemAccount('COMMITMENTS_CONTRA'), amount: -1n },
      ],
    ],
  ])('rejects %s', (_label, postings) => {
    expect(() => createJournal({ ...ref(), postings })).toThrow(UnbalancedJournalError);
  });

  it('requires a journal id', () => {
    expect(() =>
      createJournal({
        journalId: '',
        refType: 'X',
        refId: 'y',
        postings: [
          { account: userAccount(U, 'PENDING_ROUNDUPS'), amount: 1n },
          { account: systemAccount('COMMITMENTS_CONTRA'), amount: -1n },
        ],
      }),
    ).toThrow('journalId');
  });

  it('isBalanced detects tampered entries', () => {
    const j = postRoundUpAccrued(ref(), U, 40n);
    const tampered = { entries: [j.entries[0]!, { ...j.entries[1]!, amount: -41n }] };
    expect(isBalanced(tampered)).toBe(false);
  });
});

describe('account keys', () => {
  it('are stable and distinguish owners', () => {
    expect(accountKey(userAccount('u1', 'PENDING_ROUNDUPS'))).toBe('USER:u1:PENDING_ROUNDUPS');
    expect(accountKey(systemAccount('COMMITMENTS_CONTRA'))).toBe('SYSTEM:COMMITMENTS_CONTRA');
  });
});

describe('posting templates — full lifecycle (DATA_MODEL.md examples)', () => {
  it('accrue → cancel → debit → allocate → redeem yields correct derived balances', () => {
    const journals: Journal[] = [
      postRoundUpAccrued(ref(), U, 40n), // bread US$2.60
      postRoundUpAccrued(ref(), U, 70n), // groceries US$12.30
      postRoundUpAccrued(ref(), U, 80n), // ZESA US$9.20
      postRoundUpAccrued(ref(), U, 30n), // later reversed
      postRoundUpCancelled(ref(), U, 30n),
    ];
    let b = deriveBalances(journals);
    expect(balanceOf(b, userAccount(U, 'PENDING_ROUNDUPS'))).toBe(190n);
    expect(balanceOf(b, systemAccount('COMMITMENTS_CONTRA'))).toBe(-190n);

    // Weekly debit US$3.55 = 190 round-ups + 165 top-up
    journals.push(postDebitSucceeded(ref(), U, 355n, 190n));
    b = deriveBalances(journals);
    expect(balanceOf(b, userAccount(U, 'PENDING_ROUNDUPS'))).toBe(0n);
    expect(balanceOf(b, systemAccount('COMMITMENTS_CONTRA'))).toBe(0n);
    expect(balanceOf(b, userAccount(U, 'IN_TRANSIT_TO_FUND'))).toBe(355n);
    expect(balanceOf(b, systemAccount('EXTERNAL_USER_FUNDS'))).toBe(-355n);

    // Units allocated 3.512345
    journals.push(postUnitsAllocated(ref(), U, 355n, 3_512_345n));
    b = deriveBalances(journals);
    expect(balanceOf(b, userAccount(U, 'IN_TRANSIT_TO_FUND'))).toBe(0n);
    expect(balanceOf(b, systemAccount('EXTERNAL_USER_FUNDS'))).toBe(0n);
    expect(balanceOf(b, userAccount(U, 'FUND_UNITS_HELD'))).toBe(3_512_345n);
    expect(balanceOf(b, systemAccount('FUND_UNITS_ISSUED'))).toBe(-3_512_345n);

    // Withdraw all
    journals.push(postUnitsRedeemed(ref(), U, 3_512_345n));
    b = deriveBalances(journals);
    expect(balanceOf(b, userAccount(U, 'FUND_UNITS_HELD'))).toBe(0n);
    expect(balanceOf(b, systemAccount('FUND_UNITS_ISSUED'))).toBe(0n);

    expect(journals.every(isBalanced)).toBe(true);
  });

  it('a top-up-only debit has no pending-release leg', () => {
    const j = postDebitSucceeded(ref(), U, 500n, 0n);
    expect(j.entries).toHaveLength(2);
    expect(j.entries.some((e) => e.account.code === 'PENDING_ROUNDUPS')).toBe(false);
  });

  it('templates reject invalid amounts', () => {
    expect(() => postRoundUpAccrued(ref(), U, 0n)).toThrow('positive');
    expect(() => postRoundUpCancelled(ref(), U, -1n)).toThrow('positive');
    expect(() => postDebitSucceeded(ref(), U, 0n, 0n)).toThrow('positive');
    expect(() => postDebitSucceeded(ref(), U, 100n, 101n)).toThrow('within');
    expect(() => postDebitSucceeded(ref(), U, 100n, -1n)).toThrow('within');
    expect(() => postUnitsAllocated(ref(), U, 100n, 0n)).toThrow('positive');
    expect(() => postUnitsRedeemed(ref(), U, 0n)).toThrow('positive');
  });

  it('unknown accounts have zero balance', () => {
    expect(balanceOf(new Map(), userAccount('nobody', 'FUND_UNITS_HELD'))).toBe(0n);
  });
});

describe('property: random journals always sum to zero', () => {
  const userId = fc.constantFrom('u1', 'u2', 'u3');
  const cents = fc.bigInt({ min: 1n, max: 10_000_000n });

  const op = fc.oneof(
    fc.record({ t: fc.constant('accrue' as const), u: userId, c: cents }),
    fc.record({ t: fc.constant('cancel' as const), u: userId, c: cents }),
    fc
      .record({
        t: fc.constant('debit' as const),
        u: userId,
        c: cents,
        f: fc.double({ min: 0, max: 1, noNaN: true }),
      })
      .map((r) => ({ ...r, portion: (r.c * BigInt(Math.floor(r.f * 1000))) / 1000n })),
    fc.record({ t: fc.constant('alloc' as const), u: userId, c: cents, units: cents }),
    fc.record({ t: fc.constant('redeem' as const), u: userId, units: cents }),
  );

  it('every template journal balances, and the whole ledger nets to zero per asset', () => {
    fc.assert(
      fc.property(fc.array(op, { minLength: 1, maxLength: 60 }), (ops) => {
        const journals = ops.map((o) => {
          switch (o.t) {
            case 'accrue':
              return postRoundUpAccrued(ref(), o.u, o.c);
            case 'cancel':
              return postRoundUpCancelled(ref(), o.u, o.c);
            case 'debit':
              return postDebitSucceeded(ref(), o.u, o.c, o.portion);
            case 'alloc':
              return postUnitsAllocated(ref(), o.u, o.c, o.units);
            case 'redeem':
              return postUnitsRedeemed(ref(), o.u, o.units);
          }
        });
        expect(journals.every(isBalanced)).toBe(true);
        const totals = { USD_CENTS: 0n, FUND_UNITS: 0n };
        for (const j of journals) for (const e of j.entries) totals[e.asset] += e.amount;
        expect(totals).toEqual({ USD_CENTS: 0n, FUND_UNITS: 0n });
      }),
      { numRuns: 300 },
    );
  });

  it('arbitrary posting sets are accepted only when balanced per asset', () => {
    const codes: AccountCode[] = ['PENDING_ROUNDUPS', 'IN_TRANSIT_TO_FUND', 'FUND_UNITS_HELD'];
    const posting = fc.record({
      code: fc.constantFrom(...codes),
      amount: fc.bigInt({ min: -1000n, max: 1000n }).filter((x) => x !== 0n),
    });
    fc.assert(
      fc.property(fc.array(posting, { minLength: 2, maxLength: 8 }), (ps) => {
        const postings = ps.map((p) => ({ account: userAccount('u', p.code), amount: p.amount }));
        const sums = new Map<string, bigint>();
        for (const p of ps) {
          const asset = p.code === 'FUND_UNITS_HELD' ? 'U' : 'C';
          sums.set(asset, (sums.get(asset) ?? 0n) + p.amount);
        }
        const balanced = [...sums.values()].every((s) => s === 0n);
        if (balanced) expect(isBalanced(createJournal({ ...ref(), postings }))).toBe(true);
        else expect(() => createJournal({ ...ref(), postings })).toThrow(UnbalancedJournalError);
      }),
      { numRuns: 300 },
    );
  });
});
