export interface Delays {
  /** Wallet debit → result webhook. */
  debitMs: number;
  /** Fund order → confirmation webhook. */
  orderMs: number;
  /** Redemption confirmed → payout webhook. */
  payoutMs: number;
  /** KYC submission → result webhook. */
  kycMs: number;
}

export interface MockOptions {
  webhookSecret: string;
  /** Base URL of the platform's webhook endpoints, e.g. http://localhost:4000/v1/webhooks */
  apiWebhookUrl: string;
  /** Fund id used in the fund webhook path. */
  fundId: string;
  delays: Delays;
  /** Probability (0..1) that a debit fails randomly. Default 0. */
  debitFailureRate: number;
  /** Seed for the random generator (deterministic scenarios). */
  seed: number;
  /** Delivery retries for non-2xx webhook responses. */
  webhookRetries: number;
  /** Override delivery (tests). Returns the HTTP status the receiver answered with. */
  webhookSink?: (req: {
    url: string;
    headers: Record<string, string>;
    body: string;
  }) => Promise<number>;
}

export const DEFAULT_FUND_ID = '00000000-0000-4000-8000-000000000001';

export function optionsFromEnv(env: Record<string, string | undefined> = process.env): MockOptions {
  const num = (v: string | undefined, d: number) => (v === undefined || v === '' ? d : Number(v));
  return {
    webhookSecret: env.WEBHOOK_SHARED_SECRET ?? 'change-me',
    apiWebhookUrl: env.API_WEBHOOK_URL ?? 'http://localhost:4000/v1/webhooks',
    fundId: env.MOCK_FUND_ID ?? DEFAULT_FUND_ID,
    delays: {
      debitMs: num(env.MOCK_DEBIT_DELAY_MS, 2000),
      orderMs: num(env.MOCK_ORDER_DELAY_MS, 3000),
      payoutMs: num(env.MOCK_PAYOUT_DELAY_MS, 3000),
      kycMs: num(env.MOCK_KYC_DELAY_MS, 2000),
    },
    debitFailureRate: num(env.MOCK_DEBIT_FAILURE_RATE, 0),
    seed: num(env.MOCK_SEED, 42),
    webhookRetries: num(env.MOCK_WEBHOOK_RETRIES, 3),
  };
}
