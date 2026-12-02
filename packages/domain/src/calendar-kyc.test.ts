import { describe, expect, it } from 'vitest';
import {
  businessDate,
  isWorkingDay,
  localMidnight,
  weekKey,
  workingDayDeadline,
} from './calendar.js';
import {
  ageOn,
  canInvest,
  compareNames,
  DEFAULT_TIER_POLICY,
  isAdult,
  tierRemainingCents,
} from './kyc.js';

describe('calendar (Africa/Harare, UTC+2)', () => {
  it('uses the business time zone for dates', () => {
    expect(businessDate(new Date('2026-11-27T21:59:00Z'))).toBe('2026-11-27');
    expect(businessDate(new Date('2026-11-27T22:00:00Z'))).toBe('2026-11-28');
  });

  it('produces ISO week keys', () => {
    expect(weekKey(new Date('2026-11-27T07:00:00Z'))).toBe('2026-W48');
    expect(weekKey(new Date('2026-01-01T10:00:00Z'))).toBe('2026-W01');
    expect(weekKey(new Date('2021-01-03T10:00:00Z'))).toBe('2020-W53'); // ISO year boundary
    expect(weekKey(new Date('2024-12-30T10:00:00Z'))).toBe('2025-W01');
  });

  it('Sunday 23:30 Harare belongs to the same ISO week as the preceding Monday', () => {
    expect(weekKey(new Date('2026-11-29T21:30:00Z'))).toBe('2026-W48');
    expect(weekKey(new Date('2026-11-29T22:30:00Z'))).toBe('2026-W49'); // Monday 00:30 Harare
  });

  it('supports other zones and rejects invalid dates', () => {
    expect(businessDate(new Date('2026-11-27T23:00:00Z'), 'UTC')).toBe('2026-11-27');
    expect(() => weekKey(new Date('nope'))).toThrow();
  });
});

describe('KYC tiers', () => {
  it('tier 0 cannot invest; tiers 1 and 2 can', () => {
    expect(canInvest(0)).toBe(false);
    expect(canInvest(1)).toBe(true);
    expect(canInvest(2)).toBe(true);
  });

  it('respects a configured minimum tier', () => {
    expect(canInvest(1, { ...DEFAULT_TIER_POLICY, minInvestTier: 2 })).toBe(false);
  });

  it('computes remaining monthly allowance, never negative', () => {
    expect(tierRemainingCents(1, 2500n)).toBe(7500n);
    expect(tierRemainingCents(1, 12_000n)).toBe(0n);
    expect(tierRemainingCents(2, 0n)).toBe(100_000n);
    expect(tierRemainingCents(0, 0n)).toBe(0n);
  });
});

describe('age checks (18+)', () => {
  it('computes whole years, honouring birthdays', () => {
    expect(ageOn('2008-11-29', '2026-11-29')).toBe(18);
    expect(ageOn('2008-11-30', '2026-11-29')).toBe(17);
    expect(ageOn('2008-12-01', '2026-11-29')).toBe(17);
    expect(ageOn('2008-10-30', '2026-11-29')).toBe(18);
  });
  it('rejects under-18s', () => {
    expect(isAdult('2008-11-29', '2026-11-29')).toBe(true);
    expect(isAdult('2008-11-30', '2026-11-29')).toBe(false);
  });
  it('rejects malformed dates', () => {
    expect(() => ageOn('29/11/2008', '2026-11-29')).toThrow();
    expect(() => ageOn('2008-11-29', 'today')).toThrow();
  });
});

describe('business month', async () => {
  const { businessMonthStart, utcOffsetMinutes } = await import('./calendar.js');
  it('Harare is UTC+2', () => {
    expect(utcOffsetMinutes(new Date('2026-06-15T12:00:00Z'))).toBe(120);
    expect(utcOffsetMinutes(new Date('2026-06-15T12:00:00Z'), 'UTC')).toBe(0);
  });
  it('month starts at local midnight on the 1st', () => {
    expect(businessMonthStart(new Date('2026-11-29T10:00:00Z')).toISOString()).toBe(
      '2026-10-31T22:00:00.000Z',
    );
    // 30 Nov 23:30 Harare is still November; 30 Nov 22:30 UTC is 1 Dec 00:30 Harare.
    expect(businessMonthStart(new Date('2026-11-30T21:30:00Z')).toISOString()).toBe(
      '2026-10-31T22:00:00.000Z',
    );
    expect(businessMonthStart(new Date('2026-11-30T22:30:00Z')).toISOString()).toBe(
      '2026-11-30T22:00:00.000Z',
    );
    expect(
      businessMonthStart(new Date('2026-03-10T12:00:00Z'), 'Europe/London').toISOString(),
    ).toBe('2026-03-01T00:00:00.000Z');
  });
});

describe('compareNames (payment source holder vs KYC name)', () => {
  it('matches the same name regardless of case, order, accents and punctuation', () => {
    expect(compareNames('Tendai Moyo', 'TENDAI MOYO')).toBe('MATCHED');
    expect(compareNames('Tendai Moyo', 'Moyo, Tendai')).toBe('MATCHED');
    expect(compareNames('Chipo Ndlovu-Sibanda', 'chipo ndlovu sibanda')).toBe('MATCHED');
    expect(compareNames('Thérèse Dube', 'Therese Dube')).toBe('MATCHED');
  });
  it('allows a missing middle name but needs at least two agreeing words', () => {
    expect(compareNames('Tendai Rufaro Moyo', 'Tendai Moyo')).toBe('MATCHED');
    expect(compareNames('Tendai Moyo', 'Tendai Rufaro Moyo')).toBe('MATCHED');
    expect(compareNames('Tendai Moyo', 'Moyo')).toBe('MISMATCHED');
  });
  it('flags different people', () => {
    expect(compareNames('Tendai Moyo', 'Farai Moyo')).toBe('MISMATCHED');
    expect(compareNames('Tendai Moyo', 'Tendai Moyo Chikwanha Extra')).toBe('MATCHED');
    expect(compareNames('Tendai Moyo', 'Tendai Chikwanha')).toBe('MISMATCHED');
  });
  it('is UNVERIFIED when the partner gives no usable name', () => {
    expect(compareNames('Tendai Moyo', undefined)).toBe('UNVERIFIED');
    expect(compareNames('Tendai Moyo', '  ')).toBe('UNVERIFIED');
    expect(compareNames('Tendai Moyo', '1234')).toBe('UNVERIFIED');
    expect(compareNames('', 'Tendai Moyo')).toBe('UNVERIFIED');
  });
});

describe('workingDayDeadline (Harare, UTC+2)', () => {
  const at = (iso: string) => new Date(iso);
  it('a weekday request is due at the same time the next working day', () => {
    // Tue 10:00 → Wed 10:00
    expect(workingDayDeadline(at('2026-12-01T08:00:00Z'), 1).toISOString()).toBe(
      '2026-12-02T08:00:00.000Z',
    );
    // Fri 16:00 → Mon 16:00
    expect(workingDayDeadline(at('2026-12-04T14:00:00Z'), 1).toISOString()).toBe(
      '2026-12-07T14:00:00.000Z',
    );
  });
  it('a weekend request is due at the end of the next working day', () => {
    // Sat → end of Mon (Tue 00:00 Harare)
    expect(workingDayDeadline(at('2026-12-05T09:00:00Z'), 1).toISOString()).toBe(
      '2026-12-07T22:00:00.000Z',
    );
  });
  it('skips configured public holidays', () => {
    // Thu 24 Dec 10:00, Christmas + Boxing Day weekend → Mon 28 Dec 10:00
    const holidays = new Set(['2026-12-25']);
    expect(workingDayDeadline(at('2026-12-24T08:00:00Z'), 1, { holidays }).toISOString()).toBe(
      '2026-12-28T08:00:00.000Z',
    );
    expect(isWorkingDay('2026-12-25', holidays)).toBe(false);
    expect(isWorkingDay('2026-12-28', holidays)).toBe(true);
  });
  it('counts several working days and rejects nonsense', () => {
    expect(workingDayDeadline(at('2026-12-04T14:00:00Z'), 3).toISOString()).toBe(
      '2026-12-09T14:00:00.000Z',
    );
    expect(() => workingDayDeadline(at('2026-12-04T14:00:00Z'), 0)).toThrow();
    expect(() => localMidnight('2026/12/04')).toThrow();
  });
});
