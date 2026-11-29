import { describe, expect, it } from 'vitest';
import {
  DebitInstructionMachine,
  defineStateMachine,
  FundOrderMachine,
  IllegalTransitionError,
  KycCaseMachine,
  type StateMachine,
  SweepBatchMachine,
  WithdrawalMachine,
} from './state-machines.js';

/** Walk a path, asserting every step is legal. */
function walk<S extends string>(m: StateMachine<S>, path: S[]): S {
  let s = path[0] as S;
  for (const next of path.slice(1)) s = m.transition(s, next);
  return s;
}

/** Every (from,to) pair not in `allowed` must throw. */
function expectOnly<S extends string>(m: StateMachine<S>, allowed: [S, S][]): void {
  const ok = new Set(allowed.map(([a, b]) => `${a}>${b}`));
  for (const from of m.states) {
    for (const to of m.states) {
      if (ok.has(`${from}>${to}`)) expect(m.canTransition(from, to)).toBe(true);
      else expect(() => m.transition(from, to)).toThrow(IllegalTransitionError);
    }
  }
}

describe('DebitInstruction', () => {
  const m = DebitInstructionMachine;
  it('starts PENDING', () => expect(m.initial).toBe('PENDING'));
  it('happy path', () => expect(walk(m, ['PENDING', 'SENT', 'SUCCEEDED'])).toBe('SUCCEEDED'));
  it('fail → retry → succeed', () =>
    expect(walk(m, ['PENDING', 'SENT', 'FAILED', 'RETRY_SCHEDULED', 'SENT', 'SUCCEEDED'])).toBe(
      'SUCCEEDED',
    ));
  it('fail → retry → fail → roll over', () =>
    expect(
      walk(m, ['PENDING', 'SENT', 'FAILED', 'RETRY_SCHEDULED', 'SENT', 'FAILED', 'ROLLED_OVER']),
    ).toBe('ROLLED_OVER'));
  it('rejects every other transition', () =>
    expectOnly(m, [
      ['PENDING', 'SENT'],
      ['SENT', 'SUCCEEDED'],
      ['SENT', 'FAILED'],
      ['FAILED', 'RETRY_SCHEDULED'],
      ['FAILED', 'ROLLED_OVER'],
      ['RETRY_SCHEDULED', 'SENT'],
    ]));
  it('terminal states', () => {
    expect(m.isTerminal('SUCCEEDED')).toBe(true);
    expect(m.isTerminal('ROLLED_OVER')).toBe(true);
    expect(m.isTerminal('FAILED')).toBe(false);
  });
});

describe('FundOrder', () => {
  it('rejects every other transition', () =>
    expectOnly(FundOrderMachine, [
      ['CREATED', 'SUBMITTED'],
      ['SUBMITTED', 'CONFIRMED'],
      ['SUBMITTED', 'REJECTED'],
    ]));
});

describe('Withdrawal', () => {
  it('happy path', () =>
    expect(
      walk(WithdrawalMachine, ['REQUESTED', 'ORDER_SUBMITTED', 'UNITS_REDEEMED', 'PAID']),
    ).toBe('PAID'));
  it('rejects every other transition', () =>
    expectOnly(WithdrawalMachine, [
      ['REQUESTED', 'ORDER_SUBMITTED'],
      ['REQUESTED', 'FAILED'],
      ['ORDER_SUBMITTED', 'UNITS_REDEEMED'],
      ['ORDER_SUBMITTED', 'FAILED'],
      ['UNITS_REDEEMED', 'PAID'],
      ['UNITS_REDEEMED', 'FAILED'],
    ]));
});

describe('KycCase', () => {
  it('review path', () =>
    expect(walk(KycCaseMachine, ['NOT_STARTED', 'SUBMITTED', 'NEEDS_REVIEW', 'APPROVED'])).toBe(
      'APPROVED',
    ));
  it('rejects every other transition', () =>
    expectOnly(KycCaseMachine, [
      ['NOT_STARTED', 'SUBMITTED'],
      ['SUBMITTED', 'APPROVED'],
      ['SUBMITTED', 'REJECTED'],
      ['SUBMITTED', 'NEEDS_REVIEW'],
      ['NEEDS_REVIEW', 'APPROVED'],
      ['NEEDS_REVIEW', 'REJECTED'],
    ]));
});

describe('SweepBatch', () => {
  it('happy path', () =>
    expect(walk(SweepBatchMachine, ['OPEN', 'DEBITING', 'ORDERING', 'ALLOCATED', 'CLOSED'])).toBe(
      'CLOSED',
    ));
  it('rejects every other transition', () =>
    expectOnly(SweepBatchMachine, [
      ['OPEN', 'DEBITING'],
      ['OPEN', 'CLOSED'],
      ['DEBITING', 'ORDERING'],
      ['DEBITING', 'CLOSED'],
      ['ORDERING', 'ALLOCATED'],
      ['ALLOCATED', 'ORDERING'],
      ['ALLOCATED', 'CLOSED'],
    ]));
});

describe('defineStateMachine', () => {
  it('error carries machine and states', () => {
    try {
      FundOrderMachine.transition('CONFIRMED', 'CREATED');
      expect.unreachable();
    } catch (e) {
      expect(e).toMatchObject({
        code: 'ILLEGAL_TRANSITION',
        machine: 'FundOrder',
        from: 'CONFIRMED',
        to: 'CREATED',
      });
    }
  });
  it('unknown states are never legal', () => {
    const m = defineStateMachine<'A' | 'B'>('T', 'A', { A: ['B'], B: [] });
    expect(m.canTransition('X' as 'A', 'B')).toBe(false);
    expect(m.isTerminal('X' as 'A')).toBe(true);
  });
});
