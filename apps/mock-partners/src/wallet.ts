import type { PartnerTransaction } from '@roundup/adapters';
import type { FastifyInstance } from 'fastify';
import { PURCHASES } from './catalog.js';
import { type Debit, HttpError, mask, type MockState, type Source } from './state.js';

/** Accounts ending in these digits always fail debits with INSUFFICIENT_FUNDS. */
export const INSUFFICIENT_FUNDS_SUFFIX = '99';

interface GenerateBody {
  count?: number;
  /** Explicit transactions instead of random ones (deterministic tests). */
  transactions?: Partial<PartnerTransaction>[];
  duplicateDeliveryRate?: number;
  duplicateTransactionRate?: number;
  reversalRate?: number;
  zigRate?: number;
  incomingRate?: number;
  feeRate?: number;
}

export function registerWallet(app: FastifyInstance, s: MockState): void {
  const source = (ref: string): Source => {
    const src = s.sources.get(ref);
    if (!src) throw new HttpError(404, 'SOURCE_NOT_FOUND', 'unknown source');
    return src;
  };

  /**
   * The holder name the mock wallet reports: the name the same user gave at (mock) KYC. Wallet
   * 077 000 0098 belongs to someone else (name mismatch); 077 000 0097 shares no holder name.
   */
  const holderName = (flow: { userRef: string; account: string }) => {
    if (/770000097$/.test(flow.account)) return {};
    if (/770000098$/.test(flow.account)) return { holderName: 'Somebody Else' };
    const name = s.holderNames.get(flow.userRef);
    return name ? { holderName: name } : {};
  };

  app.post<{ Body: { userRef: string; account: string } }>('/wallet/links', async (req) => {
    const { userRef, account } = req.body ?? ({} as never);
    if (!userRef || !account)
      throw new HttpError(400, 'INVALID_REQUEST', 'userRef and account are required');
    const flowId = s.rng.id('flow');
    s.links.set(flowId, { flowId, userRef, account });
    return { flowId, redirectUrl: `https://mock-wallet.invalid/consent/${flowId}` };
  });

  // The mock user always approves consent; completing twice returns the same refs.
  app.post<{ Params: { flowId: string } }>('/wallet/links/:flowId/complete', async (req) => {
    const flow = s.links.get(req.params.flowId);
    if (!flow) throw new HttpError(404, 'FLOW_NOT_FOUND', 'unknown link flow');
    if (!flow.completed) {
      const sourceRef = s.rng.id('src');
      flow.completed = {
        sourceRef,
        consentRef: s.rng.id('cns'),
        mandateRef: s.rng.id('mdt'),
        maskedAccount: mask(flow.account),
        ...holderName(flow),
      };
      s.sources.set(sourceRef, {
        sourceRef,
        userRef: flow.userRef,
        account: flow.account,
        mandateRef: flow.completed.mandateRef,
        active: true,
        transactions: [],
      });
    }
    return flow.completed;
  });

  app.delete<{ Params: { sourceRef: string } }>('/wallet/sources/:sourceRef', async (req) => {
    source(req.params.sourceRef).active = false;
    return { revoked: true };
  });

  app.get<{ Params: { sourceRef: string }; Querystring: { since?: string } }>(
    '/wallet/sources/:sourceRef/transactions',
    async (req) => {
      const since = req.query.since ? new Date(req.query.since).getTime() : 0;
      return {
        transactions: source(req.params.sourceRef).transactions.filter(
          (t) => new Date(t.occurredAt).getTime() >= since,
        ),
      };
    },
  );

  app.post<{
    Body: {
      sourceRef: string;
      mandateRef: string;
      amountCents: number;
      idempotencyKey: string;
      destination: string;
      reference: string;
    };
  }>('/wallet/debits', async (req) => {
    const b = req.body ?? ({} as never);
    if (
      !b.idempotencyKey ||
      !b.sourceRef ||
      !Number.isInteger(b.amountCents) ||
      b.amountCents <= 0
    ) {
      throw new HttpError(
        400,
        'INVALID_REQUEST',
        'sourceRef, positive integer amountCents and idempotencyKey are required',
      );
    }
    if (b.destination !== 'FUND_COLLECTION') {
      throw new HttpError(
        400,
        'INVALID_DESTINATION',
        'debits may only pay the fund collection account',
      );
    }
    const existing = s.debitsByKey.get(b.idempotencyKey);
    if (existing) return { partnerRef: existing.partnerRef, status: existing.response };

    const src = s.sources.get(b.sourceRef);
    const debit: Debit = {
      partnerRef: s.rng.id('dbt'),
      idempotencyKey: b.idempotencyKey,
      sourceRef: b.sourceRef,
      amountCents: b.amountCents,
      reference: b.reference,
      status: 'PENDING',
      response: 'ACCEPTED',
    };
    s.debits.set(debit.partnerRef, debit);
    s.debitsByKey.set(b.idempotencyKey, debit);

    if (!src || !src.active || src.mandateRef !== b.mandateRef) {
      debit.status = 'FAILED';
      debit.failureReason = 'MANDATE_INVALID';
      debit.response = 'REJECTED';
      return { partnerRef: debit.partnerRef, status: 'REJECTED' };
    }

    let failure: string | undefined;
    if (src.account.endsWith(INSUFFICIENT_FUNDS_SUFFIX)) failure = 'INSUFFICIENT_FUNDS';
    else if (s.scenarios.debitFailures.remaining > 0) {
      s.scenarios.debitFailures.remaining -= 1;
      failure = s.scenarios.debitFailures.reason;
    } else if (s.rng.chance(s.opts.debitFailureRate)) failure = 'DECLINED';

    s.webhooks.later(s.opts.delays.debitMs, async () => {
      debit.status = failure ? 'FAILED' : 'SUCCEEDED';
      if (failure) debit.failureReason = failure;
      await s.webhooks.send('wallet', failure ? 'wallet.debit.failed' : 'wallet.debit.succeeded', {
        partnerRef: debit.partnerRef,
        idempotencyKey: debit.idempotencyKey,
        amountCents: debit.amountCents,
        ...(failure ? { failureReason: failure } : {}),
      });
    });
    return { partnerRef: debit.partnerRef, status: 'ACCEPTED' };
  });

  /** Scenario: the user withdraws consent at the partner (e.g. in the wallet app). */
  app.post<{ Params: { sourceRef: string } }>(
    '/mock/wallet/sources/:sourceRef/revoke-consent',
    async (req) => {
      const src = source(req.params.sourceRef);
      src.active = false;
      const eventId = await s.webhooks.send('wallet', 'wallet.consent.revoked', {
        sourceRef: src.sourceRef,
      });
      return { revoked: true, eventId };
    },
  );

  app.get<{ Params: { partnerRef: string } }>('/wallet/debits/:partnerRef', async (req) => {
    const d = s.debits.get(req.params.partnerRef);
    if (!d) throw new HttpError(404, 'DEBIT_NOT_FOUND', 'unknown debit');
    return { status: d.status, ...(d.failureReason ? { failureReason: d.failureReason } : {}) };
  });

  /**
   * Scenario: the source's owner makes purchases. Each transaction is delivered as a signed
   * `wallet.transaction` webhook; some deliveries are duplicated (same X-Event-Id) and some
   * transactions are re-sent under a new event id, as real partners do.
   */
  app.post<{ Params: { sourceRef: string }; Body: GenerateBody }>(
    '/mock/wallet/sources/:sourceRef/transactions',
    async (req) => {
      const src = source(req.params.sourceRef);
      const b = req.body ?? {};
      const r = s.rng;
      const txns: PartnerTransaction[] = [];
      const base = (): Pick<PartnerTransaction, 'partnerEventId' | 'sourceRef' | 'occurredAt'> => ({
        partnerEventId: r.id('txn'),
        sourceRef: src.sourceRef,
        occurredAt: new Date().toISOString(),
      });

      if (b.transactions) {
        for (const t of b.transactions) {
          txns.push({
            ...base(),
            direction: 'OUT',
            currency: 'USD',
            kind: 'PAYMENT',
            amountCents: 100,
            ...t,
          } as PartnerTransaction);
        }
      } else {
        for (let i = 0; i < (b.count ?? 10); i++) {
          const p = r.pick(PURCHASES);
          const prev = txns.filter((t) => t.kind === 'PAYMENT' && t.direction === 'OUT').at(-1);
          if (prev && r.chance(b.reversalRate ?? 0.1)) {
            txns.push({
              ...base(),
              direction: 'IN',
              currency: prev.currency,
              kind: 'REVERSAL',
              amountCents: prev.amountCents,
              reversesEventId: prev.partnerEventId,
            });
          } else if (r.chance(b.incomingRate ?? 0.05)) {
            txns.push({
              ...base(),
              direction: 'IN',
              currency: 'USD',
              kind: 'TRANSFER',
              amountCents: 2000,
              counterparty: 'Salary',
            });
          } else if (r.chance(b.feeRate ?? 0.05)) {
            txns.push({
              ...base(),
              direction: 'OUT',
              currency: 'USD',
              kind: 'FEE',
              amountCents: 15,
            });
          } else {
            const zig = r.chance(b.zigRate ?? 0.05);
            txns.push({
              ...base(),
              direction: 'OUT',
              currency: zig ? 'ZWG' : 'USD',
              kind: 'PAYMENT',
              amountCents: zig ? p.amountCents * 25 : p.amountCents,
              counterparty: p.counterparty,
            });
          }
        }
      }

      src.transactions.push(...txns);
      let duplicateDeliveries = 0;
      let duplicateTransactions = 0;
      for (const t of txns) {
        const eventId = await s.webhooks.send('wallet', 'wallet.transaction', { ...t });
        if (r.chance(b.duplicateDeliveryRate ?? 0.1)) {
          duplicateDeliveries += 1;
          await s.webhooks.send('wallet', 'wallet.transaction', { ...t }, eventId);
        }
        if (r.chance(b.duplicateTransactionRate ?? 0.05)) {
          duplicateTransactions += 1;
          await s.webhooks.send('wallet', 'wallet.transaction', { ...t });
        }
      }
      return { transactions: txns, duplicateDeliveries, duplicateTransactions };
    },
  );
}
