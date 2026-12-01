import type { PartnerTransaction } from '@roundup/adapters';
import type { MockOptions } from './options.js';
import { Rng } from './rng.js';
import { WebhookDispatcher } from './webhooks.js';

export interface LinkFlow {
  flowId: string;
  userRef: string;
  account: string;
  completed?: {
    sourceRef: string;
    consentRef: string;
    mandateRef: string;
    maskedAccount: string;
    holderName?: string;
  };
}

export interface Source {
  sourceRef: string;
  userRef: string;
  account: string;
  mandateRef: string;
  active: boolean;
  transactions: PartnerTransaction[];
}

export interface Debit {
  partnerRef: string;
  idempotencyKey: string;
  sourceRef: string;
  amountCents: number;
  reference: string;
  status: 'PENDING' | 'SUCCEEDED' | 'FAILED';
  /** Synchronous answer returned to the caller (repeated for idempotent retries). */
  response: 'ACCEPTED' | 'REJECTED';
  failureReason?: string;
}

export interface FundOrder {
  partnerRef: string;
  idempotencyKey: string;
  type: 'SUBSCRIPTION' | 'REDEMPTION';
  amountCents: number;
  units: string;
  price: string;
  status: 'PENDING' | 'CONFIRMED' | 'REJECTED';
  confirmedDate?: string;
  payout?: 'PENDING' | 'PAID' | 'FAILED';
}

export interface KycCase {
  caseRef: string;
  status: 'PENDING' | 'APPROVED' | 'REJECTED' | 'NEEDS_REVIEW';
  reason?: string;
  /** Sanctions / politically-exposed-person screening (COMPLIANCE_SECURITY.md). */
  screening?: { sanctions: boolean; pep: boolean };
}

export interface Sms {
  to: string;
  template: string;
  vars: Record<string, string>;
  at: string;
}

export interface Scenarios {
  debitFailures: { remaining: number; reason: string };
  fundRejections: number;
  payoutFailures: number;
  /** Adds `deltaCents` to the statement line of `partnerRef` (or the first line) — for M8 recon. */
  statementMismatch?: { partnerRef?: string; deltaCents: number };
}

/** All mock partner state lives in memory; `POST /mock/reset` clears it. */
export class MockState {
  links = new Map<string, LinkFlow>();
  sources = new Map<string, Source>();
  debits = new Map<string, Debit>();
  debitsByKey = new Map<string, Debit>();
  orders = new Map<string, FundOrder>();
  ordersByKey = new Map<string, FundOrder>();
  kycCases = new Map<string, KycCase>();
  /** Name each userRef gave at KYC: the mock wallet's own record of who holds the account. */
  holderNames = new Map<string, string>();
  sms: Sms[] = [];
  /** Push notifications sent to test devices (GET /mock/push). */
  pushes: { token: string; title: string; body: string; at: string }[] = [];
  objects = new Map<string, { contentType: string; size: number; at: string }>();
  scenarios: Scenarios = {
    debitFailures: { remaining: 0, reason: 'DECLINED' },
    fundRejections: 0,
    payoutFailures: 0,
  };
  rng: Rng;
  readonly webhooks: WebhookDispatcher;

  constructor(public readonly opts: MockOptions) {
    this.rng = new Rng(opts.seed);
    this.webhooks = new WebhookDispatcher(opts);
  }

  reset(): void {
    this.links.clear();
    this.sources.clear();
    this.debits.clear();
    this.debitsByKey.clear();
    this.orders.clear();
    this.ordersByKey.clear();
    this.kycCases.clear();
    this.holderNames.clear();
    this.sms = [];
    this.pushes = [];
    this.objects.clear();
    this.scenarios = {
      debitFailures: { remaining: 0, reason: 'DECLINED' },
      fundRejections: 0,
      payoutFailures: 0,
    };
    this.rng = new Rng(this.opts.seed);
    this.webhooks.resetLog();
  }
}

export const mask = (account: string): string =>
  account.length <= 4 ? '****' : `${'*'.repeat(account.length - 4)}${account.slice(-4)}`;

export class HttpError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
  }
}
