import { randomInt, randomUUID } from 'node:crypto';
import {
  MockPartnersFundAdapter,
  MockPartnersKycAdapter,
  MockPartnersWalletAdapter,
  signWebhook,
} from '@roundup/adapters';
import { buildServer } from '@roundup/mock-partners';
import { type Delivery, type FundHarness, type WalletHarness, WebhookInbox } from '../harness.js';

/**
 * Harness for the in-process mock partners (`apps/mock-partners`). It is also the example to
 * copy for a real partner: replace the server start-up with sandbox credentials and the hooks
 * (newAccount, approveConsent, spend) with what the partner's sandbox offers.
 */
const SECRET = 'conformance-webhook-secret';

async function startMock() {
  const inbox = await WebhookInbox.start();
  const server = buildServer({
    webhookSecret: SECRET,
    apiWebhookUrl: inbox.url,
    delays: { debitMs: 20, orderMs: 20, payoutMs: 20, kycMs: 0 },
    seed: randomInt(1, 2 ** 31),
  });
  const baseUrl = await server.listen({ port: 0, host: '127.0.0.1' });
  return {
    inbox,
    baseUrl,
    server,
    close: async () => {
      await server.close();
      await inbox.close();
    },
  };
}

/** Re-sign a delivery as if it had been captured 10 minutes ago and replayed. */
function stale(d: Delivery): Delivery {
  const eventId = String(d.headers['x-event-id']);
  const old = signWebhook(SECRET, eventId, d.body, new Date(Date.now() - 10 * 60_000));
  return {
    ...d,
    headers: {
      ...d.headers,
      'x-timestamp': old['X-Timestamp'],
      'x-signature': old['X-Signature'],
    },
  };
}

const wallet = () => `0771${String(randomInt(0, 1e6)).padStart(6, '0')}`.replace(/9[789]$/, '11'); // not a scenario number

export async function walletHarness(): Promise<WalletHarness> {
  const m = await startMock();
  const opts = { baseUrl: m.baseUrl, webhookSecret: SECRET };
  const kyc = new MockPartnersKycAdapter(opts);
  /** The mock wallet knows its customers from their (mock) KYC, like a real wallet does. */
  const identity = async (account: string) => {
    const userRef = randomUUID();
    const kycName = 'Rudo Chikore';
    await kyc.submit({ userRef, fullName: kycName, dob: '1991-06-02', idNumber: '63-123456A41' });
    return { account, userRef, kycName };
  };
  return {
    name: 'mock',
    adapter: new MockPartnersWalletAdapter(opts),
    inbox: m.inbox,
    resultTimeoutMs: 5_000,
    newAccount: () => identity(wallet()),
    failingAccount: () => identity(`${wallet().slice(0, -2)}99`), // mock: insufficient funds
    approveConsent: async () => undefined, // the mock user always approves
    spend: async (sourceRef, amountCents) => {
      await m.server.inject({
        method: 'POST',
        url: `/mock/wallet/sources/${sourceRef}/transactions`,
        payload: {
          transactions: [{ amountCents }],
          duplicateDeliveryRate: 0,
          duplicateTransactionRate: 0,
        },
      });
    },
    staleCopy: stale,
    capabilities: { holderName: true, transactionWebhooks: true, transactionPolling: true },
    close: m.close,
  };
}

export async function fundHarness(): Promise<FundHarness> {
  const m = await startMock();
  return {
    name: 'mock',
    adapter: new MockPartnersFundAdapter({ baseUrl: m.baseUrl, webhookSecret: SECRET }),
    inbox: m.inbox,
    resultTimeoutMs: 5_000,
    investorRef: async () => 'omnibus',
    payoutDestination: async () => ({ sourceRef: 'src_conformance', provider: 'MOCK' }),
    staleCopy: stale,
    close: m.close,
  };
}
