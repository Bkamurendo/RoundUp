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

/** The instant local midnight begins on `date` (YYYY-MM-DD) in `timeZone`. */
export function localMidnight(date: string, timeZone: string = BUSINESS_TZ): Date {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!m) throw new DomainError('INVALID_DATE', 'dates must be YYYY-MM-DD');
  const asUtc = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return new Date(asUtc - utcOffsetMinutes(new Date(asUtc), timeZone) * 60_000);
}

function nextDate(date: string): string {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10);
}

/** Monday–Friday and not a listed public holiday (YYYY-MM-DD). */
export function isWorkingDay(date: string, holidays: ReadonlySet<string> = new Set()): boolean {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return dow !== 0 && dow !== 6 && !holidays.has(date);
}

/**
 * When something requested at `start` is due if it must happen within `days` working days
 * (e.g. "withdrawals paid within 1 working day", "complaints acknowledged within 1 working
 * day"). A request on a working day is due at the same local time `days` working days later;
 * one made on a weekend or holiday is due at the end of the `days`-th working day after it.
 * OPEN-QUESTION: public holidays are configured (PUBLIC_HOLIDAYS), not looked up.
 */
export function workingDayDeadline(
  start: Date,
  days: number,
  opts: { timeZone?: string; holidays?: ReadonlySet<string> } = {},
): Date {
  if (!Number.isInteger(days) || days < 1)
    throw new DomainError('INVALID_AMOUNT', 'days must be a positive integer');
  const tz = opts.timeZone ?? BUSINESS_TZ;
  const holidays = opts.holidays ?? new Set<string>();
  const startDate = businessDate(start, tz);
  let date = startDate;
  for (let n = 0; n < days;) {
    date = nextDate(date);
    if (isWorkingDay(date, holidays)) n += 1;
  }
  if (!isWorkingDay(startDate, holidays)) return localMidnight(nextDate(date), tz);
  const timeOfDay = start.getTime() - localMidnight(startDate, tz).getTime();
  return new Date(localMidnight(date, tz).getTime() + timeOfDay);
}
