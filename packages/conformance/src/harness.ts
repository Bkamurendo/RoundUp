import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { FundAdapter, PayoutDestination, WalletAdapter } from '@roundup/adapters';

/** A webhook as the partner delivered it: headers and the exact raw body. */
export interface Delivery {
  headers: IncomingHttpHeaders;
  body: string;
  receivedAt: Date;
}

/**
 * Local HTTP endpoint that records partner webhooks. Against a real sandbox, expose it publicly
 * (e.g. a tunnel) and register `publicUrl` with the partner.
 */
export class WebhookInbox {
  private constructor(
    private readonly server: Server,
    readonly url: string,
    readonly deliveries: Delivery[],
  ) {}

  static async start(port = 0, host = '127.0.0.1'): Promise<WebhookInbox> {
    const deliveries: Delivery[] = [];
    const server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        deliveries.push({
          headers: req.headers,
          body: Buffer.concat(chunks).toString('utf8'),
          receivedAt: new Date(),
        });
        res.writeHead(200, { 'content-type': 'application/json' }).end('{"ok":true}');
      });
    });
    await new Promise<void>((r) => server.listen(port, host, r));
    const { port: p } = server.address() as AddressInfo;
    return new WebhookInbox(server, `http://${host}:${p}`, deliveries);
  }

  /** Wait for a delivery that `match` accepts (it may parse; throwing means "not this one"). */
  async waitFor<T>(match: (d: Delivery) => T | undefined, timeoutMs: number): Promise<T> {
    const until = Date.now() + timeoutMs;
    let seen = 0;
    for (;;) {
      for (; seen < this.deliveries.length; seen++) {
        try {
          const v = match(this.deliveries[seen]!);
          if (v !== undefined) return v;
        } catch {
          /* not a delivery for this check */
        }
      }
      if (Date.now() > until) throw new Error(`no matching webhook within ${timeoutMs} ms`);
      await new Promise((r) => setTimeout(r, 50));
      seen = 0; // re-scan: matches may depend on state the test learnt meanwhile
    }
  }

  close(): Promise<void> {
    return new Promise((r) => this.server.close(() => r()));
  }
}

export interface TestAccount {
  /** Wallet number / bank account in the partner sandbox. */
  account: string;
  /** Our reference for the owner (as the platform would send it). */
  userRef: string;
  /** The owner's verified (KYC) name, for the name-match check. */
  kycName: string;
}

/**
 * Everything the wallet suite needs from one partner sandbox. Write one per partner in
 * `src/targets/` (see `targets/mock.ts`). Optional members unlock optional checks.
 */
export interface WalletHarness {
  name: string;
  adapter: WalletAdapter;
  inbox: WebhookInbox;
  /** Longest a sandbox takes to send an async result (debit outcome, transaction). */
  resultTimeoutMs: number;
  /** A sandbox account that can pay a small debit, owned by a test identity. */
  newAccount(): Promise<TestAccount>;
  /** A sandbox account whose debits fail (insufficient funds), if the sandbox has one. */
  failingAccount?(): Promise<TestAccount>;
  /** Do the partner's consent step as the user would (automated, or a manual prompt). */
  approveConsent(flow: { flowId: string; redirectUrl?: string }): Promise<void>;
  /** Make the account holder spend, so a transaction event is produced. */
  spend?(sourceRef: string, amountCents: number): Promise<void>;
  /** The same delivery signed with a timestamp too old to accept (replay check). */
  staleCopy?(d: Delivery): Delivery;
  capabilities: {
    /** Partner shares the account holder's name when linking (needed for the name match). */
    holderName: boolean;
    /** Partner pushes transaction webhooks (OPEN_QUESTIONS Q1). */
    transactionWebhooks: boolean;
    /** Partner offers transaction polling (Q1 fallback). */
    transactionPolling: boolean;
  };
  close(): Promise<void>;
}

export interface FundHarness {
  name: string;
  adapter: FundAdapter;
  inbox: WebhookInbox;
  resultTimeoutMs: number;
  /** Investor reference for redemptions (omnibus or per-user register, Q3). */
  investorRef(): Promise<string>;
  payoutDestination(): Promise<PayoutDestination>;
  staleCopy?(d: Delivery): Delivery;
  close(): Promise<void>;
}
