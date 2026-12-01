import Decimal from 'decimal.js';
import type { FastifyInstance } from 'fastify';
import { type FundOrder, HttpError, type MockState } from './state.js';

const PRICE_EPOCH = Date.UTC(2026, 0, 1);
const priceCache = new Map<number, Decimal>();

/** Deterministic NAV: US$1.00000000 on 2026-01-01, drifting up 0.5–2.5 bp per day. */
export function priceOn(date: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!m) throw new HttpError(400, 'INVALID_DATE', 'date must be YYYY-MM-DD');
  const day = Math.max(
    0,
    Math.round((Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!) - PRICE_EPOCH) / 86_400_000),
  );
  let p = priceCache.get(day);
  if (!p) {
    p = new Decimal(1);
    for (let i = 1; i <= day; i++)
      p = p.mul(new Decimal(1).plus(new Decimal(((i * 7919) % 5) + 1).div(200_000)));
    priceCache.set(day, p);
  }
  return p.toDecimalPlaces(8, Decimal.ROUND_HALF_UP).toFixed(8);
}

/** The fund's business date (Africa/Harare), used for confirmations and statements. */
export const today = (now: Date = new Date()): string =>
  new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Harare',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);

export function registerFund(app: FastifyInstance, s: MockState): void {
  app.get<{ Params: { date: string } }>('/fund/prices/:date', async (req) => ({
    priceDate: req.params.date,
    pricePerUnit: priceOn(req.params.date),
  }));

  app.post<{ Body: { amountCents: number; idempotencyKey: string; batchRef: string } }>(
    '/fund/subscriptions',
    async (req) => {
      const b = req.body ?? ({} as never);
      if (!b.idempotencyKey || !Number.isInteger(b.amountCents) || b.amountCents <= 0) {
        throw new HttpError(
          400,
          'INVALID_REQUEST',
          'positive integer amountCents and idempotencyKey are required',
        );
      }
      const existing = s.ordersByKey.get(b.idempotencyKey);
      if (existing) return { partnerRef: existing.partnerRef };

      const order: FundOrder = {
        partnerRef: s.rng.id('sub'),
        idempotencyKey: b.idempotencyKey,
        type: 'SUBSCRIPTION',
        amountCents: b.amountCents,
        units: '0',
        price: '0',
        status: 'PENDING',
      };
      s.orders.set(order.partnerRef, order);
      s.ordersByKey.set(order.idempotencyKey, order);

      s.webhooks.later(s.opts.delays.orderMs, async () => {
        if (s.scenarios.fundRejections > 0) {
          s.scenarios.fundRejections -= 1;
          order.status = 'REJECTED';
          await s.webhooks.send('fund', 'fund.order.rejected', {
            partnerRef: order.partnerRef,
            reason: 'REJECTED_BY_FUND',
          });
          return;
        }
        const date = today();
        order.price = priceOn(date);
        order.units = new Decimal(order.amountCents)
          .div(100)
          .div(order.price)
          .toDecimalPlaces(6, Decimal.ROUND_DOWN)
          .toFixed(6);
        order.status = 'CONFIRMED';
        order.confirmedDate = date;
        await s.webhooks.send('fund', 'fund.order.confirmed', {
          partnerRef: order.partnerRef,
          units: order.units,
          price: order.price,
        });
      });
      return { partnerRef: order.partnerRef };
    },
  );

  app.post<{
    Body: {
      investorRef: string;
      units: string;
      payoutDestination: unknown;
      idempotencyKey: string;
    };
  }>('/fund/redemptions', async (req) => {
    const b = req.body ?? ({} as never);
    if (
      !b.idempotencyKey ||
      !/^\d+(\.\d{1,6})?$/.test(String(b.units)) ||
      new Decimal(b.units).lte(0)
    ) {
      throw new HttpError(
        400,
        'INVALID_REQUEST',
        'positive units (≤ 6 dp) and idempotencyKey are required',
      );
    }
    const existing = s.ordersByKey.get(b.idempotencyKey);
    if (existing) return { partnerRef: existing.partnerRef };

    const order: FundOrder = {
      partnerRef: s.rng.id('red'),
      idempotencyKey: b.idempotencyKey,
      type: 'REDEMPTION',
      amountCents: 0,
      units: new Decimal(b.units).toFixed(6),
      price: '0',
      status: 'PENDING',
      payout: 'PENDING',
    };
    s.orders.set(order.partnerRef, order);
    s.ordersByKey.set(order.idempotencyKey, order);

    s.webhooks.later(s.opts.delays.orderMs, async () => {
      if (s.scenarios.fundRejections > 0) {
        s.scenarios.fundRejections -= 1;
        order.status = 'REJECTED';
        order.payout = 'FAILED';
        await s.webhooks.send('fund', 'fund.order.rejected', {
          partnerRef: order.partnerRef,
          reason: 'REJECTED_BY_FUND',
        });
        return;
      }
      const date = today();
      order.price = priceOn(date);
      order.amountCents = new Decimal(order.units)
        .mul(order.price)
        .mul(100)
        .toDecimalPlaces(0, Decimal.ROUND_DOWN)
        .toNumber();
      order.status = 'CONFIRMED';
      order.confirmedDate = date;
      await s.webhooks.send('fund', 'fund.order.confirmed', {
        partnerRef: order.partnerRef,
        units: order.units,
        price: order.price,
        amountCents: order.amountCents,
      });
      s.webhooks.later(s.opts.delays.payoutMs, async () => {
        const fail = s.scenarios.payoutFailures > 0;
        if (fail) s.scenarios.payoutFailures -= 1;
        order.payout = fail ? 'FAILED' : 'PAID';
        await s.webhooks.send('fund', fail ? 'fund.payout.failed' : 'fund.payout.paid', {
          partnerRef: order.partnerRef,
          amountCents: order.amountCents,
          ...(fail ? { reason: 'DESTINATION_UNAVAILABLE' } : {}),
        });
      });
    });
    return { partnerRef: order.partnerRef };
  });

  app.get<{ Params: { partnerRef: string } }>('/fund/orders/:partnerRef', async (req) => {
    const o = s.orders.get(req.params.partnerRef);
    if (!o) throw new HttpError(404, 'ORDER_NOT_FOUND', 'unknown order');
    return o.status === 'CONFIRMED'
      ? { status: o.status, units: o.units, price: o.price }
      : { status: o.status };
  });

  app.get<{ Params: { date: string } }>('/fund/statements/:date', async (req) => {
    const lines = [...s.orders.values()]
      .filter((o) => o.confirmedDate === req.params.date)
      .map((o) => ({
        partnerRef: o.partnerRef,
        type: o.type,
        amountCents: o.amountCents,
        units: o.units,
        price: o.price,
        status: o.status,
        date: req.params.date,
      }));
    const mm = s.scenarios.statementMismatch;
    if (mm && lines.length > 0) {
      const line = lines.find((l) => l.partnerRef === mm.partnerRef) ?? lines[0]!;
      line.amountCents += mm.deltaCents;
    }
    return { lines };
  });

  // OPEN-QUESTION: Q3 — per-user investor register (disabled by default in the platform).
  app.post<{ Body: { userRef: string } }>('/fund/investors', async (req) => {
    if (!req.body?.userRef) throw new HttpError(400, 'INVALID_REQUEST', 'userRef is required');
    return { investorRef: s.rng.id('inv') };
  });
}
