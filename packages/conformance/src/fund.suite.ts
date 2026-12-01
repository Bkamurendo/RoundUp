import { randomUUID } from 'node:crypto';
import type { FundEvent } from '@roundup/adapters';
import { parsePrice, parseUnits, valueInCents } from '@roundup/domain';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Delivery, FundHarness } from './harness.js';

/** What the platform relies on from the fund manager (docs/INTEGRATIONS.md). */
export function fundConformance(makeHarness: () => Promise<FundHarness>): void {
  describe('fund manager conformance', () => {
    let h: FundHarness;
    const parse = (d: Delivery): FundEvent => h.adapter.parseWebhook(d.headers, d.body);
    const event = <T extends FundEvent['type']>(type: T, partnerRef: string) =>
      h.inbox.waitFor((d) => {
        const e = parse(d);
        return e.type === type && 'partnerRef' in e && e.partnerRef === partnerRef
          ? (e as Extract<FundEvent, { type: T }>)
          : undefined;
      }, h.resultTimeoutMs);
    const today = () =>
      new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Harare' }).format(new Date());
    let subscription = '';

    beforeAll(async () => {
      h = await makeHarness();
    });
    afterAll(() => h?.close());

    it('publishes a daily price per unit (≤ 8 dp)', async () => {
      const p = await h.adapter.getPrice(today());
      expect(p.priceDate).toBe(today());
      expect(parsePrice(p.pricePerUnit)).toBeTruthy(); // throws on a malformed price
      expect(Number(p.pricePerUnit)).toBeGreaterThan(0);
    });

    it('subscriptions are idempotent and confirmed with units at a price', async () => {
      const key = `conformance:${randomUUID()}`;
      const input = { amountCents: 10_000, idempotencyKey: key, batchRef: 'conformance' };
      const first = await h.adapter.submitSubscription(input);
      expect(await h.adapter.submitSubscription(input)).toEqual(first); // retried: no 2nd order
      subscription = first.partnerRef;

      const confirmed = await event('ORDER_CONFIRMED', first.partnerRef);
      const units = parseUnits(confirmed.units); // ≤ 6 dp
      const price = parsePrice(confirmed.price);
      // Allocation relies on units × price ≈ the amount paid (fund rounding, at most a cent).
      const value = valueInCents(units, price);
      expect(Number(value)).toBeGreaterThanOrEqual(10_000 - 1);
      expect(Number(value)).toBeLessThanOrEqual(10_000);
      // Status query (used by reconciliation when a webhook is missed) agrees.
      expect(await h.adapter.getOrder(first.partnerRef)).toMatchObject({
        status: 'CONFIRMED',
        units: confirmed.units,
        price: confirmed.price,
      });
    });

    it('redemptions are idempotent, confirmed, then paid to the linked account', async () => {
      const input = {
        investorRef: await h.investorRef(),
        units: '1.500000',
        payoutDestination: await h.payoutDestination(),
        idempotencyKey: `conformance:${randomUUID()}`,
      };
      const first = await h.adapter.submitRedemption(input);
      expect(await h.adapter.submitRedemption(input)).toEqual(first);
      const confirmed = await event('ORDER_CONFIRMED', first.partnerRef);
      expect(parseUnits(confirmed.units)).toBe(1_500_000n);
      const paid = await h.inbox.waitFor((d) => {
        const e = parse(d);
        return (e.type === 'PAYOUT_PAID' || e.type === 'PAYOUT_FAILED') &&
          e.partnerRef === first.partnerRef
          ? e
          : undefined;
      }, h.resultTimeoutMs);
      expect(paid.type).toBe('PAYOUT_PAID');
    });

    it("the daily statement lists confirmed orders (reconciliation's source of truth)", async () => {
      const lines = await h.adapter.getStatement(today());
      expect(lines).toContainEqual(
        expect.objectContaining({
          partnerRef: subscription,
          type: 'SUBSCRIPTION',
          amountCents: 10_000,
          status: 'CONFIRMED',
        }),
      );
    });

    it('webhooks are authenticated: altered or unsigned deliveries are rejected', () => {
      const d = h.inbox.deliveries.find((x) => {
        try {
          return parse(x).type === 'ORDER_CONFIRMED';
        } catch {
          return false;
        }
      });
      expect(d).toBeDefined();
      expect(() => parse({ ...d!, body: `${d!.body} ` })).toThrow();
      expect(() => h.adapter.parseWebhook({}, d!.body)).toThrow();
      if (h.staleCopy) expect(() => parse(h.staleCopy!(d!))).toThrow();
    });
  });
}
