import { DomainError } from './errors.js';
import type { Cents } from './money.js';
import type { MicroUnits } from './units.js';

/** Ledger assets. USD_CENTS amounts are cents; FUND_UNITS amounts are micro-units. */
export type Asset = 'USD_CENTS' | 'FUND_UNITS';

export type AccountCode =
  | 'PENDING_ROUNDUPS'
  | 'COMMITMENTS_CONTRA'
  | 'IN_TRANSIT_TO_FUND'
  | 'FUND_UNITS_HELD'
  | 'FUND_UNITS_ISSUED'
  | 'EXTERNAL_USER_FUNDS';

interface AccountSpec {
  readonly asset: Asset;
  readonly owner: 'USER' | 'SYSTEM';
}

/** Account chart from DATA_MODEL.md. */
export const ACCOUNT_CHART: Readonly<Record<AccountCode, AccountSpec>> = {
  PENDING_ROUNDUPS: { asset: 'USD_CENTS', owner: 'USER' },
  COMMITMENTS_CONTRA: { asset: 'USD_CENTS', owner: 'SYSTEM' },
  IN_TRANSIT_TO_FUND: { asset: 'USD_CENTS', owner: 'USER' },
  FUND_UNITS_HELD: { asset: 'FUND_UNITS', owner: 'USER' },
  FUND_UNITS_ISSUED: { asset: 'FUND_UNITS', owner: 'SYSTEM' },
  EXTERNAL_USER_FUNDS: { asset: 'USD_CENTS', owner: 'SYSTEM' },
};

export type AccountRef =
  | { readonly ownerType: 'USER'; readonly ownerId: string; readonly code: AccountCode }
  | { readonly ownerType: 'SYSTEM'; readonly code: AccountCode };

export const userAccount = (userId: string, code: AccountCode): AccountRef => ({
  ownerType: 'USER',
  ownerId: userId,
  code,
});
export const systemAccount = (code: AccountCode): AccountRef => ({ ownerType: 'SYSTEM', code });

/** Stable string key for an account, e.g. "USER:u1:PENDING_ROUNDUPS" or "SYSTEM:COMMITMENTS_CONTRA". */
export function accountKey(ref: AccountRef): string {
  return ref.ownerType === 'USER' ? `USER:${ref.ownerId}:${ref.code}` : `SYSTEM:${ref.code}`;
}

export interface Posting {
  readonly account: AccountRef;
  /** Signed amount in the account's asset (cents or micro-units). */
  readonly amount: bigint;
}

export interface JournalInput {
  readonly journalId: string;
  readonly refType: string;
  readonly refId: string;
  readonly postings: readonly Posting[];
}

export interface Journal extends JournalInput {
  readonly entries: readonly (Posting & { readonly asset: Asset })[];
}

export class UnbalancedJournalError extends DomainError {
  constructor(message: string) {
    super('UNBALANCED_JOURNAL', message);
  }
}

/**
 * Build a journal, enforcing the double-entry invariant: for each asset, postings sum to zero.
 * Also rejects zero amounts, unknown codes and owner mismatches (e.g. a user-owned contra).
 */
export function createJournal(input: JournalInput): Journal {
  if (!input.journalId) throw new UnbalancedJournalError('journalId is required');
  if (input.postings.length < 2) {
    throw new UnbalancedJournalError('a journal needs at least two postings');
  }
  const totals = new Map<Asset, bigint>();
  const entries = input.postings.map((p) => {
    const spec = ACCOUNT_CHART[p.account.code];
    if (!spec) throw new UnbalancedJournalError(`unknown account code ${String(p.account.code)}`);
    if (spec.owner !== p.account.ownerType) {
      throw new UnbalancedJournalError(`${p.account.code} must be ${spec.owner}-owned`);
    }
    if (p.account.ownerType === 'USER' && !p.account.ownerId) {
      throw new UnbalancedJournalError('user account requires ownerId');
    }
    if (p.amount === 0n) throw new UnbalancedJournalError('zero-amount postings are not allowed');
    totals.set(spec.asset, (totals.get(spec.asset) ?? 0n) + p.amount);
    return { ...p, asset: spec.asset };
  });
  for (const [asset, total] of totals) {
    if (total !== 0n) {
      throw new UnbalancedJournalError(
        `journal ${input.journalId} ${asset} sums to ${total}, not 0`,
      );
    }
  }
  return { ...input, entries };
}

/** True if every journal balances per asset (used by verification jobs and property tests). */
export function isBalanced(journal: Pick<Journal, 'entries'>): boolean {
  const totals = new Map<Asset, bigint>();
  for (const e of journal.entries) totals.set(e.asset, (totals.get(e.asset) ?? 0n) + e.amount);
  return [...totals.values()].every((t) => t === 0n);
}

/** Derive balances from journals. Balances are never stored or edited directly. */
export function deriveBalances(journals: Iterable<Journal>): Map<string, bigint> {
  const balances = new Map<string, bigint>();
  for (const j of journals) {
    for (const e of j.entries) {
      const key = accountKey(e.account);
      balances.set(key, (balances.get(key) ?? 0n) + e.amount);
    }
  }
  return balances;
}

export function balanceOf(balances: ReadonlyMap<string, bigint>, ref: AccountRef): bigint {
  return balances.get(accountKey(ref)) ?? 0n;
}

const positive = (name: string, v: bigint): void => {
  if (v <= 0n) throw new DomainError('INVALID_AMOUNT', `${name} must be positive`);
};

interface Ref {
  readonly journalId: string;
  readonly refType: string;
  readonly refId: string;
}

// ---- Posting templates (DATA_MODEL.md "Example postings") ----

/** Round-up accrued (memo): PENDING_ROUNDUPS +x / COMMITMENTS_CONTRA −x. */
export function postRoundUpAccrued(ref: Ref, userId: string, cents: Cents): Journal {
  positive('cents', cents);
  return createJournal({
    ...ref,
    postings: [
      { account: userAccount(userId, 'PENDING_ROUNDUPS'), amount: cents },
      { account: systemAccount('COMMITMENTS_CONTRA'), amount: -cents },
    ],
  });
}

/** Round-up cancelled (reversal/unlink): reverses the memo posting. */
export function postRoundUpCancelled(ref: Ref, userId: string, cents: Cents): Journal {
  positive('cents', cents);
  return createJournal({
    ...ref,
    postings: [
      { account: userAccount(userId, 'PENDING_ROUNDUPS'), amount: -cents },
      { account: systemAccount('COMMITMENTS_CONTRA'), amount: cents },
    ],
  });
}

/**
 * Debit succeeded: release the round-up memo for `roundupPortionCents` and record the full
 * debit (round-ups + top-up) as in transit to the fund.
 */
export function postDebitSucceeded(
  ref: Ref,
  userId: string,
  amountCents: Cents,
  roundupPortionCents: Cents,
): Journal {
  positive('amountCents', amountCents);
  if (roundupPortionCents < 0n || roundupPortionCents > amountCents) {
    throw new DomainError('INVALID_AMOUNT', 'round-up portion must be within the debit amount');
  }
  const postings: Posting[] = [];
  if (roundupPortionCents > 0n) {
    postings.push(
      { account: userAccount(userId, 'PENDING_ROUNDUPS'), amount: -roundupPortionCents },
      { account: systemAccount('COMMITMENTS_CONTRA'), amount: roundupPortionCents },
    );
  }
  postings.push(
    { account: userAccount(userId, 'IN_TRANSIT_TO_FUND'), amount: amountCents },
    { account: systemAccount('EXTERNAL_USER_FUNDS'), amount: -amountCents },
  );
  return createJournal({ ...ref, postings });
}

/** Units allocated at confirmed price: cash leg clears in-transit; units leg credits holdings. */
export function postUnitsAllocated(
  ref: Ref,
  userId: string,
  amountCents: Cents,
  units: MicroUnits,
): Journal {
  positive('amountCents', amountCents);
  positive('units', units);
  return createJournal({
    ...ref,
    postings: [
      { account: userAccount(userId, 'IN_TRANSIT_TO_FUND'), amount: -amountCents },
      { account: systemAccount('EXTERNAL_USER_FUNDS'), amount: amountCents },
      { account: userAccount(userId, 'FUND_UNITS_HELD'), amount: units },
      { account: systemAccount('FUND_UNITS_ISSUED'), amount: -units },
    ],
  });
}

/** Units redeemed (withdrawal): units leave the user's holding; payout is made by the fund. */
export function postUnitsRedeemed(ref: Ref, userId: string, units: MicroUnits): Journal {
  positive('units', units);
  return createJournal({
    ...ref,
    postings: [
      { account: userAccount(userId, 'FUND_UNITS_HELD'), amount: -units },
      { account: systemAccount('FUND_UNITS_ISSUED'), amount: units },
    ],
  });
}
