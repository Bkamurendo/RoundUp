import { describe, expect, it } from 'vitest';
import {
  header,
  parseEnvelope,
  signWebhook,
  verifyWebhook,
  WebhookVerificationError,
} from './webhook-signing.js';

const SECRET = 's3cret';
const body = JSON.stringify({
  type: 'wallet.transaction',
  occurredAt: '2026-11-29T10:00:00Z',
  data: { a: 1 },
});
const now = new Date('2026-11-29T10:00:00Z');

const reason = (fn: () => unknown): string => {
  try {
    fn();
  } catch (e) {
    return (e as WebhookVerificationError).reason;
  }
  return 'NONE';
};

describe('webhook signing', () => {
  it('verifies a fresh, correctly signed delivery (headers in any case)', () => {
    const h = signWebhook(SECRET, 'evt-1', body, now);
    const lower = Object.fromEntries(Object.entries(h).map(([k, v]) => [k.toLowerCase(), v]));
    expect(verifyWebhook({ secret: SECRET, headers: lower, rawBody: body, now })).toEqual({
      eventId: 'evt-1',
      timestamp: 1_795_946_400,
    });
  });

  it('rejects tampered bodies, swapped event ids and wrong secrets', () => {
    const h = { ...signWebhook(SECRET, 'evt-1', body, now) };
    expect(
      reason(() => verifyWebhook({ secret: SECRET, headers: h, rawBody: `${body} `, now })),
    ).toBe('BAD_SIGNATURE');
    expect(
      reason(() =>
        verifyWebhook({
          secret: SECRET,
          headers: { ...h, 'X-Event-Id': 'evt-2' },
          rawBody: body,
          now,
        }),
      ),
    ).toBe('BAD_SIGNATURE');
    expect(reason(() => verifyWebhook({ secret: 'other', headers: h, rawBody: body, now }))).toBe(
      'BAD_SIGNATURE',
    );
    expect(
      reason(() =>
        verifyWebhook({
          secret: SECRET,
          headers: { ...h, 'X-Signature': 'abc' },
          rawBody: body,
          now,
        }),
      ),
    ).toBe('BAD_SIGNATURE');
  });

  it('enforces ±5 minute timestamp tolerance (replay protection)', () => {
    const h = signWebhook(SECRET, 'evt-1', body, now);
    const at = (s: number) => new Date(now.getTime() + s * 1000);
    expect(
      reason(() => verifyWebhook({ secret: SECRET, headers: h, rawBody: body, now: at(300) })),
    ).toBe('NONE');
    expect(
      reason(() => verifyWebhook({ secret: SECRET, headers: h, rawBody: body, now: at(301) })),
    ).toBe('STALE_TIMESTAMP');
    expect(
      reason(() => verifyWebhook({ secret: SECRET, headers: h, rawBody: body, now: at(-301) })),
    ).toBe('STALE_TIMESTAMP');
  });

  it('requires all headers', () => {
    const h = signWebhook(SECRET, 'evt-1', body, now);
    for (const k of ['X-Event-Id', 'X-Timestamp', 'X-Signature'] as const) {
      const partial: Record<string, string> = { ...h };
      delete partial[k];
      expect(
        reason(() => verifyWebhook({ secret: SECRET, headers: partial, rawBody: body, now })),
      ).toBe('MISSING_HEADERS');
    }
    expect(
      reason(() =>
        verifyWebhook({
          secret: SECRET,
          headers: { ...h, 'X-Timestamp': 'soon' },
          rawBody: body,
          now,
        }),
      ),
    ).toBe('MISSING_HEADERS');
  });

  it('parses envelopes and rejects malformed bodies', () => {
    expect(parseEnvelope(body).type).toBe('wallet.transaction');
    expect(reason(() => parseEnvelope('not json'))).toBe('INVALID_BODY');
    expect(reason(() => parseEnvelope('{"data":{}}'))).toBe('INVALID_BODY');
    expect(reason(() => parseEnvelope('{"type":"x"}'))).toBe('INVALID_BODY');
  });

  it('header() handles arrays and missing keys', () => {
    expect(header({ 'X-A': ['1', '2'] }, 'x-a')).toBe('1');
    expect(header({}, 'x-a')).toBeUndefined();
  });
});
