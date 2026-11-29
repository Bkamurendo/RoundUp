import { DomainError } from './errors.js';
import { CENTS_PER_DOLLAR, type Cents } from './money.js';

export type TxnDirection = 'OUT' | 'IN';
export type TxnCurrency = 'USD' | 'ZWG';
export type TxnKind = 'PAYMENT' | 'TRANSFER' | 'FEE' | 'REVERSAL';

/** A partner transaction as seen by the domain (mirrors `PartnerTransaction` in INTEGRATIONS.md). */
export interface TransactionEvent {
  readonly partnerEventId: string;
  readonly sourceRef: string;
  readonly direction: TxnDirection;
  readonly amountCents: Cents;
  readonly currency: TxnCurrency;
  readonly kind: TxnKind;
  readonly reversesEventId?: string;
  /** Partner reference of the counterparty account, when the partner provides it. */
  readonly counterpartyRef?: string;
}

export interface RoundUpSettings {
  /** Integer 1..maxMultiplier. */
  readonly multiplier: number;
  /** Maximum round-ups accrued per business week (cents). */
  readonly weeklyCapCents: Cents;
  /** Optional fixed weekly top-up (cents); 0 = none. Not counted against the weekly cap. */
  readonly topupCents: Cents;
  readonly paused: boolean;
}

export interface RoundUpPolicy {
  readonly maxMultiplier: number;
  /** OPEN-QUESTION: Q5 — ZiG handling. Safe default is false (ignore ZiG). */
  readonly acceptZwg: boolean;
  readonly minTopupCents: Cents;
  readonly maxTopupCents: Cents;
}

export const DEFAULT_ROUNDUP_POLICY: RoundUpPolicy = {
  maxMultiplier: 5,
  acceptZwg: false,
  minTopupCents: 100n,
  maxTopupCents: 5000n,
};

export interface RoundUpContext {
  readonly settings: RoundUpSettings;
  readonly policy: RoundUpPolicy;
  /** Round-ups already accrued (not cancelled) in the current business week. */
  readonly weekAccruedCents: Cents;
  /** Partner event IDs already processed for this partner (dedupe). */
  readonly seenEventIds: ReadonlySet<string>;
  /** Source refs the user currently has linked (active). */
  readonly linkedSourceRefs: ReadonlySet<string>;
}

export type SkipReason =
  | 'DUPLICATE_EVENT'
  | 'INVALID_AMOUNT'
  | 'SOURCE_NOT_LINKED'
  | 'INCOMING'
  | 'REVERSAL_EVENT'
  | 'NOT_A_PAYMENT'
  | 'OWN_ACCOUNT_TRANSFER'
  | 'UNSUPPORTED_CURRENCY'
  | 'PAUSED'
  | 'WHOLE_DOLLAR'
  | 'WEEKLY_CAP_REACHED';

export type RoundUpDecision =
  | {
      readonly kind: 'ROUNDUP';
      /** Amount to accrue (after multiplier and cap). Always > 0. */
      readonly roundupCents: Cents;
      /** Next whole dollar minus amount, before multiplier. */
      readonly baseRoundupCents: Cents;
      readonly multiplier: number;
      /** True when the weekly cap reduced the amount. */
      readonly capped: boolean;
    }
  | { readonly kind: 'SKIP'; readonly reason: SkipReason };

/** Next whole dollar minus the amount. Whole-dollar amounts → 0. */
export function baseRoundUp(amountCents: Cents): Cents {
  if (amountCents <= 0n) throw new DomainError('INVALID_AMOUNT', 'amount must be positive');
  const rem = amountCents % CENTS_PER_DOLLAR;
  return rem === 0n ? 0n : CENTS_PER_DOLLAR - rem;
}

/** Validate user-chosen settings against policy. Throws DomainError on violation. */
export function validateSettings(
  settings: RoundUpSettings,
  policy: RoundUpPolicy,
  tierWeeklyCapMaxCents?: Cents,
): void {
  const { multiplier, weeklyCapCents, topupCents } = settings;
  if (!Number.isInteger(multiplier) || multiplier < 1 || multiplier > policy.maxMultiplier) {
    throw new DomainError('INVALID_MULTIPLIER', `multiplier must be 1..${policy.maxMultiplier}`);
  }
  if (weeklyCapCents < 0n) {
    throw new DomainError('INVALID_WEEKLY_CAP', 'weekly cap must not be negative');
  }
  if (tierWeeklyCapMaxCents !== undefined && weeklyCapCents > tierWeeklyCapMaxCents) {
    throw new DomainError('INVALID_WEEKLY_CAP', 'weekly cap exceeds the KYC tier maximum');
  }
  if (
    topupCents !== 0n &&
    (topupCents < policy.minTopupCents || topupCents > policy.maxTopupCents)
  ) {
    throw new DomainError('INVALID_TOPUP', 'top-up must be 0 or within the allowed range');
  }
}

/**
 * Decide whether a transaction produces a round-up, and how much.
 * Pure: the caller supplies dedupe state, linked sources and this week's accrued total.
 */
export function decideRoundUp(txn: TransactionEvent, ctx: RoundUpContext): RoundUpDecision {
  const skip = (reason: SkipReason): RoundUpDecision => ({ kind: 'SKIP', reason });
  const { settings, policy } = ctx;

  if (ctx.seenEventIds.has(txn.partnerEventId)) return skip('DUPLICATE_EVENT');
  if (txn.amountCents <= 0n) return skip('INVALID_AMOUNT');
  if (!ctx.linkedSourceRefs.has(txn.sourceRef)) return skip('SOURCE_NOT_LINKED');
  if (txn.kind === 'REVERSAL') return skip('REVERSAL_EVENT');
  if (txn.direction !== 'OUT') return skip('INCOMING');
  if (txn.kind !== 'PAYMENT') return skip('NOT_A_PAYMENT');
  if (txn.counterpartyRef !== undefined && ctx.linkedSourceRefs.has(txn.counterpartyRef)) {
    return skip('OWN_ACCOUNT_TRANSFER');
  }
  // OPEN-QUESTION: Q5 — even when ZiG is accepted, conversion rules are undecided, so the
  // domain only computes USD round-ups. ZiG stays excluded until Q5 is answered.
  if (txn.currency !== 'USD') return skip('UNSUPPORTED_CURRENCY');
  if (settings.paused) return skip('PAUSED');

  validateSettings(settings, policy);
  const base = baseRoundUp(txn.amountCents);
  if (base === 0n) return skip('WHOLE_DOLLAR');

  const remaining = settings.weeklyCapCents - ctx.weekAccruedCents;
  if (remaining <= 0n) return skip('WEEKLY_CAP_REACHED');

  const multiplied = base * BigInt(settings.multiplier);
  const capped = multiplied > remaining;
  return {
    kind: 'ROUNDUP',
    roundupCents: capped ? remaining : multiplied,
    baseRoundupCents: base,
    multiplier: settings.multiplier,
    capped,
  };
}

export type RoundUpStatus = 'PENDING' | 'SWEPT' | 'CANCELLED' | 'ROLLED_OVER';

export type ReversalDecision =
  | { readonly action: 'CANCEL'; readonly roundupCents: Cents }
  | {
      readonly action: 'NONE';
      readonly reason: 'NO_ROUNDUP' | 'ALREADY_SWEPT' | 'ALREADY_CANCELLED';
    };

/**
 * A reversal cancels the matching round-up if it has not yet been swept.
 * Rolled-over round-ups are still un-swept, so they are cancelled too.
 */
export function decideReversal(
  original: { readonly status: RoundUpStatus; readonly roundupCents: Cents } | undefined,
): ReversalDecision {
  if (!original) return { action: 'NONE', reason: 'NO_ROUNDUP' };
  switch (original.status) {
    case 'PENDING':
    case 'ROLLED_OVER':
      return { action: 'CANCEL', roundupCents: original.roundupCents };
    case 'SWEPT':
      return { action: 'NONE', reason: 'ALREADY_SWEPT' };
    case 'CANCELLED':
      return { action: 'NONE', reason: 'ALREADY_CANCELLED' };
  }
}
