/** Display helpers. Amounts arrive from the API as integer cents; never use floats for money. */

export function usd(cents: number): string {
  const neg = cents < 0;
  const abs = Math.abs(Math.trunc(cents));
  const dollars = Math.floor(abs / 100)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${neg ? '-' : ''}US$${dollars}.${String(abs % 100).padStart(2, '0')}`;
}

/** Parse a user-typed dollar amount ("5", "5.5", "5.50", "US$5") into cents; null if invalid. */
export function parseUsd(input: string): number | null {
  const m = /^\s*(?:US\$|\$)?\s*(\d{1,7})(?:\.(\d{1,2}))?\s*$/.exec(input);
  if (!m) return null;
  return Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0'));
}

export function shortDate(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    timeZone: 'Africa/Harare',
  });
}

export function dateTime(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleString('en-GB', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'Africa/Harare',
  });
}

const STATUS_LABELS: Record<string, string> = {
  PENDING: 'Pending',
  SWEPT: 'Invested',
  CANCELLED: 'Cancelled',
  ROLLED_OVER: 'Carried to next week',
  SENT: 'Processing',
  SUCCEEDED: 'Collected',
  FAILED: 'Failed',
  RETRY_SCHEDULED: 'Retrying',
  CONFIRMED: 'Done',
  REQUESTED: 'Requested',
  ORDER_SUBMITTED: 'With the fund',
  UNITS_REDEEMED: 'Paying out',
  PAID: 'Paid',
};
export const statusLabel = (s: string): string => STATUS_LABELS[s] ?? s;

/** Random idempotency key for one user action (not secret; just unique). */
export function randomKey(): string {
  const bytes = new Uint8Array(16);
  const c = (globalThis as { crypto?: { getRandomValues?: (a: Uint8Array) => Uint8Array } }).crypto;
  if (c?.getRandomValues) c.getRandomValues(bytes);
  else for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  return `app-${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}`;
}
