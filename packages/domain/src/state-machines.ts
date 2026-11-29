import { DomainError } from './errors.js';

export class IllegalTransitionError extends DomainError {
  constructor(
    public readonly machine: string,
    public readonly from: string,
    public readonly to: string,
  ) {
    super('ILLEGAL_TRANSITION', `${machine}: ${from} → ${to} is not allowed`);
  }
}

export interface StateMachine<S extends string> {
  readonly name: string;
  readonly initial: S;
  readonly states: readonly S[];
  canTransition(from: S, to: S): boolean;
  /** Returns `to` if legal, otherwise throws IllegalTransitionError. */
  transition(from: S, to: S): S;
  isTerminal(state: S): boolean;
}

export function defineStateMachine<S extends string>(
  name: string,
  initial: S,
  transitions: Readonly<Record<S, readonly S[]>>,
): StateMachine<S> {
  const states = Object.keys(transitions) as S[];
  return {
    name,
    initial,
    states,
    canTransition: (from, to) => transitions[from]?.includes(to) ?? false,
    transition(from, to) {
      if (!this.canTransition(from, to)) throw new IllegalTransitionError(name, from, to);
      return to;
    },
    isTerminal: (state) => (transitions[state]?.length ?? 0) === 0,
  };
}

export type DebitInstructionStatus =
  'PENDING' | 'SENT' | 'SUCCEEDED' | 'FAILED' | 'RETRY_SCHEDULED' | 'ROLLED_OVER';

export const DebitInstructionMachine = defineStateMachine<DebitInstructionStatus>(
  'DebitInstruction',
  'PENDING',
  {
    PENDING: ['SENT'],
    SENT: ['SUCCEEDED', 'FAILED'],
    FAILED: ['RETRY_SCHEDULED', 'ROLLED_OVER'],
    RETRY_SCHEDULED: ['SENT'],
    SUCCEEDED: [],
    ROLLED_OVER: [],
  },
);

export type FundOrderStatus = 'CREATED' | 'SUBMITTED' | 'CONFIRMED' | 'REJECTED';

export const FundOrderMachine = defineStateMachine<FundOrderStatus>('FundOrder', 'CREATED', {
  CREATED: ['SUBMITTED'],
  SUBMITTED: ['CONFIRMED', 'REJECTED'],
  CONFIRMED: [],
  REJECTED: [],
});

export type WithdrawalStatus =
  'REQUESTED' | 'ORDER_SUBMITTED' | 'UNITS_REDEEMED' | 'PAID' | 'FAILED';

export const WithdrawalMachine = defineStateMachine<WithdrawalStatus>('Withdrawal', 'REQUESTED', {
  REQUESTED: ['ORDER_SUBMITTED', 'FAILED'],
  ORDER_SUBMITTED: ['UNITS_REDEEMED', 'FAILED'],
  // A payout failure after redemption goes to the ops queue (ARCHITECTURE.md flow C).
  UNITS_REDEEMED: ['PAID', 'FAILED'],
  PAID: [],
  FAILED: [],
});

export type KycCaseStatus = 'NOT_STARTED' | 'SUBMITTED' | 'APPROVED' | 'REJECTED' | 'NEEDS_REVIEW';

export const KycCaseMachine = defineStateMachine<KycCaseStatus>('KycCase', 'NOT_STARTED', {
  NOT_STARTED: ['SUBMITTED'],
  SUBMITTED: ['APPROVED', 'REJECTED', 'NEEDS_REVIEW'],
  // Manual ops review resolves NEEDS_REVIEW (not in the spec's diagram — see DECISIONS.md).
  NEEDS_REVIEW: ['APPROVED', 'REJECTED'],
  APPROVED: [],
  REJECTED: [],
});

export type SweepBatchStatus = 'OPEN' | 'DEBITING' | 'ORDERING' | 'ALLOCATED' | 'CLOSED';

export const SweepBatchMachine = defineStateMachine<SweepBatchStatus>('SweepBatch', 'OPEN', {
  OPEN: ['DEBITING', 'CLOSED'],
  // DEBITING → CLOSED when no debit succeeded (nothing to order — see DECISIONS.md).
  DEBITING: ['ORDERING', 'CLOSED'],
  ORDERING: ['ALLOCATED'],
  // ALLOCATED → ORDERING when a retried debit succeeds after the first order (late order).
  ALLOCATED: ['ORDERING', 'CLOSED'],
  CLOSED: [],
});
