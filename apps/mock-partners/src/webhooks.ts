import { randomUUID } from 'node:crypto';
import { signWebhook } from '@roundup/adapters';
import type { MockOptions } from './options.js';

export interface Delivery {
  eventId: string;
  type: string;
  url: string;
  attempts: number;
  status: number | null;
  redelivery: boolean;
  at: string;
}

export type Channel = 'wallet' | 'fund' | 'kyc';

/** Signs and delivers webhooks to the platform, with retries and a delivery log. */
export class WebhookDispatcher {
  readonly deliveries: Delivery[] = [];
  private readonly sentIds = new Set<string>();
  private readonly timers = new Set<NodeJS.Timeout>();

  constructor(private readonly opts: MockOptions) {}

  private url(channel: Channel): string {
    const base = this.opts.apiWebhookUrl.replace(/\/$/, '');
    return channel === 'fund' ? `${base}/fund/${this.opts.fundId}` : `${base}/${channel}/mock`;
  }

  /**
   * Deliver an event now. Returns the event id. With `eventId` set, the same event is re-sent
   * (a duplicate delivery the receiver must ignore).
   */
  async send(
    channel: Channel,
    type: string,
    data: Record<string, unknown>,
    eventId: string = randomUUID(),
  ): Promise<string> {
    const body = JSON.stringify({ type, occurredAt: new Date().toISOString(), data });
    const url = this.url(channel);
    // O(1): a load test sends 100,000+ events.
    const redelivery = this.sentIds.has(eventId);
    this.sentIds.add(eventId);
    const record: Delivery = {
      eventId,
      type,
      url,
      attempts: 0,
      status: null,
      redelivery,
      at: new Date().toISOString(),
    };
    this.deliveries.push(record);

    for (let attempt = 0; attempt <= this.opts.webhookRetries; attempt++) {
      record.attempts += 1;
      const headers = {
        'content-type': 'application/json',
        ...signWebhook(this.opts.webhookSecret, eventId, body),
      };
      try {
        record.status = this.opts.webhookSink
          ? await this.opts.webhookSink({ url, headers, body })
          : (await fetch(url, { method: 'POST', headers, body, signal: AbortSignal.timeout(5000) }))
              .status;
      } catch {
        record.status = null;
      }
      if (record.status !== null && record.status >= 200 && record.status < 300) break;
      if (attempt < this.opts.webhookRetries) await this.sleep(100 * 2 ** attempt);
    }
    return eventId;
  }

  /** Deliver after `ms` (simulates partner processing time). */
  later(ms: number, fn: () => Promise<unknown>): void {
    const t = setTimeout(() => {
      this.timers.delete(t);
      fn().catch(() => undefined);
    }, ms);
    this.timers.add(t);
  }

  /** Forget the delivery log (POST /mock/reset). */
  resetLog(): void {
    this.deliveries.length = 0;
    this.sentIds.clear();
  }

  get pending(): number {
    return this.timers.size;
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const t = setTimeout(() => {
        this.timers.delete(t);
        resolve();
      }, ms);
      this.timers.add(t);
    });
  }

  close(): void {
    for (const t of this.timers) clearTimeout(t);
    this.timers.clear();
  }
}
