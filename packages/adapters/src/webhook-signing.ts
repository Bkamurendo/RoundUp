import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Partner webhook signing (docs/INTEGRATIONS.md "Webhook rules"):
 *   X-Event-Id:  unique delivery/event id (dedupe key)
 *   X-Timestamp: unix seconds when signed
 *   X-Signature: hex HMAC-SHA256 over `${timestamp}.${eventId}.${rawBody}`
 * Including the timestamp and event id in the MAC stops replays with altered headers.
 */
export const WEBHOOK_TOLERANCE_SECONDS = 300;

export type SignedHeaders = Record<string, string> & {
  'X-Event-Id': string;
  'X-Timestamp': string;
  'X-Signature': string;
};

export class WebhookVerificationError extends Error {
  constructor(
    public readonly reason:
      'MISSING_HEADERS' | 'BAD_SIGNATURE' | 'STALE_TIMESTAMP' | 'INVALID_BODY',
  ) {
    super(`webhook rejected: ${reason}`);
    this.name = 'WebhookVerificationError';
  }
}

function mac(secret: string, timestamp: string, eventId: string, rawBody: string): string {
  return createHmac('sha256', secret).update(`${timestamp}.${eventId}.${rawBody}`).digest('hex');
}

export function signWebhook(
  secret: string,
  eventId: string,
  rawBody: string,
  now: Date = new Date(),
): SignedHeaders {
  const timestamp = String(Math.floor(now.getTime() / 1000));
  return {
    'X-Event-Id': eventId,
    'X-Timestamp': timestamp,
    'X-Signature': mac(secret, timestamp, eventId, rawBody),
  };
}

/** Case-insensitive header lookup over Node/Fetch-style header records. */
export function header(
  headers: Record<string, string | string[] | undefined>,
  name: string,
): string | undefined {
  const lower = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === lower) return Array.isArray(v) ? v[0] : v;
  }
  return undefined;
}

/** Verify signature and timestamp; returns the event id. Throws WebhookVerificationError. */
export function verifyWebhook(input: {
  secret: string;
  headers: Record<string, string | string[] | undefined>;
  rawBody: string;
  now?: Date;
  toleranceSeconds?: number;
}): { eventId: string; timestamp: number } {
  const eventId = header(input.headers, 'x-event-id');
  const ts = header(input.headers, 'x-timestamp');
  const sig = header(input.headers, 'x-signature');
  if (!eventId || !ts || !sig || !/^\d+$/.test(ts)) {
    throw new WebhookVerificationError('MISSING_HEADERS');
  }
  const expected = Buffer.from(mac(input.secret, ts, eventId, input.rawBody), 'hex');
  const actual = Buffer.from(sig, 'hex');
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
    throw new WebhookVerificationError('BAD_SIGNATURE');
  }
  const nowSec = Math.floor((input.now ?? new Date()).getTime() / 1000);
  const tolerance = input.toleranceSeconds ?? WEBHOOK_TOLERANCE_SECONDS;
  if (Math.abs(nowSec - Number(ts)) > tolerance) {
    throw new WebhookVerificationError('STALE_TIMESTAMP');
  }
  return { eventId, timestamp: Number(ts) };
}

/** Parse a verified raw body as a webhook envelope. */
export function parseEnvelope(rawBody: string): WebhookEnvelope {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    throw new WebhookVerificationError('INVALID_BODY');
  }
  if (
    typeof parsed !== 'object' ||
    parsed === null ||
    typeof (parsed as WebhookEnvelope).type !== 'string' ||
    typeof (parsed as WebhookEnvelope).data !== 'object'
  ) {
    throw new WebhookVerificationError('INVALID_BODY');
  }
  return parsed as WebhookEnvelope;
}

/** Envelope sent by (mock) partners. `data` depends on `type`. */
export interface WebhookEnvelope {
  readonly type: string;
  readonly occurredAt: string;
  readonly data: Record<string, unknown>;
}
