import { randomUUID } from 'node:crypto';
import type { WalletAdapter, WalletEvent } from '@roundup/adapters';
import { compareNames } from '@roundup/domain';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Delivery, TestAccount, WalletHarness } from './harness.js';

/**
 * What the platform relies on from a wallet/bank partner (docs/INTEGRATIONS.md, CLAUDE.md rules
 * 3–4). Each check names the platform behaviour that breaks if it fails.
 */
export function walletConformance(makeHarness: () => Promise<WalletHarness>): void {
  describe('wallet partner conformance', () => {
    let h: WalletHarness;
    let owner: TestAccount;
    let linked: Awaited<ReturnType<WalletAdapter['completeLink']>>;

    const parse = (d: Delivery): WalletEvent => h.adapter.parseWebhook(d.headers, d.body);
    const debit = (
      sourceRef: string,
      mandateRef: string,
      amountCents: number,
      key = randomUUID(),
    ) =>
      h.adapter.requestDebit({
        sourceRef,
        mandateRef,
        amountCents,
        idempotencyKey: `conformance:${key}`,
        destination: 'FUND_COLLECTION',
        reference: 'conformance-test',
      });
    /** Final outcome of a debit: from its webhook, confirmed by a status query. */
    async function outcome(partnerRef: string) {
      const event = await h.inbox.waitFor((d) => {
        const e = parse(d);
        return e.type === 'DEBIT_RESULT' && e.partnerRef === partnerRef ? e : undefined;
      }, h.resultTimeoutMs);
      return { event, status: await h.adapter.getDebitStatus(partnerRef) };
    }
    async function link(account: TestAccount) {
      const flow = await h.adapter.startLink({
        userRef: account.userRef,
        account: account.account,
      });
      await h.approveConsent(flow);
      return { flow, link: await h.adapter.completeLink(flow.flowId) };
    }

    beforeAll(async () => {
      h = await makeHarness();
      owner = await h.newAccount();
    });
    afterAll(() => h?.close());

    it('links with consent and a debit mandate; completing again returns the same refs', async () => {
      const r = await link(owner);
      linked = r.link;
      expect(r.flow.flowId).toBeTruthy();
      for (const ref of [linked.sourceRef, linked.consentRef, linked.mandateRef])
        expect(ref).toEqual(expect.any(String));
      // Platform: stores the masked account for display; the full number must not leak.
      expect(linked.maskedAccount).not.toContain(owner.account.replace(/\D/g, '').slice(0, -4));
      // Platform: confirm is retried on timeouts, so completing twice must be safe.
      expect(await h.adapter.completeLink(r.flow.flowId)).toMatchObject({
        sourceRef: linked.sourceRef,
        mandateRef: linked.mandateRef,
      });
    });

    it('shares the account holder name for the KYC name match (or the link goes to review)', () => {
      if (!h.capabilities.holderName) {
        // Allowed, but every link is flagged SOURCE_NAME_UNVERIFIED for compliance review.
        expect(linked.holderName).toBeUndefined();
        return;
      }
      expect(compareNames(owner.kycName, linked.holderName)).toBe('MATCHED');
    });

    it('debits are idempotent by key: a retried request never charges twice', async () => {
      const key = randomUUID();
      const first = await debit(linked.sourceRef, linked.mandateRef, 137, key);
      const retry = await debit(linked.sourceRef, linked.mandateRef, 137, key);
      expect(first.status).toBe('ACCEPTED');
      expect(retry).toEqual(first);
      const other = await debit(linked.sourceRef, linked.mandateRef, 137);
      expect(other.partnerRef).not.toBe(first.partnerRef);

      const { event, status } = await outcome(first.partnerRef);
      expect(event).toMatchObject({ type: 'DEBIT_RESULT', status: 'SUCCEEDED' });
      expect(status).toBe('SUCCEEDED');
      expect(event.eventId).toBeTruthy(); // the platform de-duplicates on this
    });

    it('a debit that cannot be paid fails with a reason', async (ctx) => {
      if (!h.failingAccount) return ctx.skip();
      const poor = await h.failingAccount();
      const { link: l } = await link(poor);
      const res = await debit(l.sourceRef, l.mandateRef, 500);
      if (res.status === 'REJECTED') return; // refused synchronously: also handled
      const { event, status } = await outcome(res.partnerRef);
      expect(event).toMatchObject({ status: 'FAILED', failureReason: expect.any(String) });
      expect(status).toBe('FAILED');
    });

    it('webhooks are authenticated: altered or unsigned deliveries are rejected', async () => {
      const d = h.inbox.deliveries.find((x) => {
        try {
          return parse(x).type === 'DEBIT_RESULT';
        } catch {
          return false;
        }
      });
      expect(d, 'a debit result webhook was received').toBeDefined();
      const altered = { ...d!, body: d!.body.replace(/"(SUCCEEDED|succeeded)"/, '"FAILED"') + ' ' };
      expect(() => parse(altered)).toThrow();
      expect(() => h.adapter.parseWebhook({}, d!.body)).toThrow();
      if (h.staleCopy) expect(() => parse(h.staleCopy!(d!))).toThrow();
    });

    it('purchases arrive as transactions (webhook and/or polling)', async (ctx) => {
      if (!h.spend) return ctx.skip();
      const since = new Date(Date.now() - 60_000);
      await h.spend(linked.sourceRef, 1_050);
      const isMine = (t: { sourceRef: string; amountCents: number }) =>
        t.sourceRef === linked.sourceRef && t.amountCents === 1_050;
      if (h.capabilities.transactionWebhooks) {
        const e = await h.inbox.waitFor((d) => {
          const ev = parse(d);
          return ev.type === 'TRANSACTION' && isMine(ev.transaction) ? ev : undefined;
        }, h.resultTimeoutMs);
        // Platform: amounts are integer cents; round-ups need direction, kind and currency.
        expect(e.transaction).toMatchObject({
          direction: 'OUT',
          kind: 'PAYMENT',
          currency: 'USD',
          partnerEventId: expect.any(String),
        });
        expect(Number.isInteger(e.transaction.amountCents)).toBe(true);
      }
      if (h.capabilities.transactionPolling) {
        expect(h.adapter.fetchTransactions, 'fetchTransactions is implemented').toBeDefined();
        const txns = await h.adapter.fetchTransactions!(linked.sourceRef, since);
        expect(txns.some(isMine)).toBe(true);
      }
      expect(h.capabilities.transactionWebhooks || h.capabilities.transactionPolling).toBe(true);
    });

    it('revoking the link stops further debits', async () => {
      await h.adapter.revokeLink(linked.sourceRef);
      const res = await debit(linked.sourceRef, linked.mandateRef, 100);
      if (res.status === 'REJECTED') return;
      const { status } = await outcome(res.partnerRef);
      expect(status).toBe('FAILED');
    });
  });
}
