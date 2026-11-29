import { DomainError } from './errors.js';

export const BUSINESS_TZ = 'Africa/Harare';

/** Calendar date (YYYY-MM-DD) of `instant` in the business time zone. */
export function businessDate(instant: Date, timeZone: string = BUSINESS_TZ): string {
  if (Number.isNaN(instant.getTime())) throw new DomainError('INVALID_DATE', 'invalid date');
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(instant);
  const get = (t: string): string => parts.find((p) => p.type === t)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

/** ISO-8601 week key, e.g. "2026-W48", of `instant` in the business time zone. */
export function weekKey(instant: Date, timeZone: string = BUSINESS_TZ): string {
  const [y, m, d] = businessDate(instant, timeZone).split('-').map(Number) as [
    number,
    number,
    number,
  ];
  const date = new Date(Date.UTC(y, m - 1, d));
  const dayNum = date.getUTCDay() || 7; // Mon=1..Sun=7
  date.setUTCDate(date.getUTCDate() + 4 - dayNum); // Thursday of this ISO week
  const isoYear = date.getUTCFullYear();
  const yearStart = Date.UTC(isoYear, 0, 1);
  const week = Math.ceil(((date.getTime() - yearStart) / 86_400_000 + 1) / 7);
  return `${isoYear}-W${String(week).padStart(2, '0')}`;
}

/** UTC offset (minutes) of `timeZone` at `instant`, e.g. +120 for Africa/Harare. */
export function utcOffsetMinutes(instant: Date, timeZone: string = BUSINESS_TZ): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(instant);
  const n = (t: string): number => Number(parts.find((p) => p.type === t)?.value);
  const asUtc = Date.UTC(n('year'), n('month') - 1, n('day'), n('hour'), n('minute'), n('second'));
  return Math.round((asUtc - Math.floor(instant.getTime() / 1000) * 1000) / 60_000);
}

/** The instant the business month containing `instant` began (local midnight on the 1st). */
export function businessMonthStart(instant: Date, timeZone: string = BUSINESS_TZ): Date {
  const [y, m] = businessDate(instant, timeZone).split('-').map(Number) as [number, number];
  const localMidnightAsUtc = Date.UTC(y, m - 1, 1);
  const offset = utcOffsetMinutes(new Date(localMidnightAsUtc), timeZone);
  return new Date(localMidnightAsUtc - offset * 60_000);
}
