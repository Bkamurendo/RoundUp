import { z } from 'zod';

const intFromEnv = (min = 0) => z.coerce.number().int().min(min);
const boolFromEnv = z.enum(['true', 'false', '1', '0']).transform((v) => v === 'true' || v === '1');
const adapterChoice = z.string().min(1).default('mock');
const placeholder = 'change-me';

/** Environment schema. Mirrors `.env.example`; validated at process start. */
export const envSchema = z
  .object({
    APP_NAME: z.string().min(1),
    NODE_ENV: z.enum(['development', 'test', 'staging', 'production']).default('development'),
    TZ_BUSINESS: z.string().default('Africa/Harare'),
    API_PORT: intFromEnv(1).default(4000),
    ADMIN_PORT: intFromEnv(1).default(3000),

    DATABASE_URL: z.url(),
    REDIS_URL: z.url(),

    JWT_ACCESS_SECRET: z.string().min(8),
    JWT_REFRESH_SECRET: z.string().min(8),
    ACCESS_TOKEN_TTL: z.string().default('15m'),
    REFRESH_TOKEN_TTL: z.string().default('30d'),
    OTP_TTL_SECONDS: intFromEnv(30).default(300),
    PIN_MAX_ATTEMPTS: intFromEnv(1).default(5),
    PIN_TOKEN_TTL_SECONDS: intFromEnv(30).default(300),
    OTP_MAX_VERIFY_ATTEMPTS: intFromEnv(1).default(5),
    OTP_REQUESTS_PER_WINDOW: intFromEnv(1).default(3),
    OTP_REQUEST_WINDOW_SECONDS: intFromEnv(60).default(900),
    OTP_IP_REQUESTS_PER_WINDOW: intFromEnv(1).default(20),
    DEFAULT_PHONE_REGION: z.string().length(2).default('ZW'),

    // Current published consent document versions. Users must accept these exact versions.
    TERMS_VERSION: z.string().min(1).default('2026-11-v1'),
    RISK_DISCLOSURE_VERSION: z.string().min(1).default('2026-11-v1'),
    DATA_CONSENT_VERSION: z.string().min(1).default('2026-11-v1'),

    DATA_ENCRYPTION_KEY: z.string().min(8),

    WALLET_ADAPTER: adapterChoice,
    FUND_ADAPTER: adapterChoice,
    KYC_ADAPTER: adapterChoice,
    NOTIFICATION_ADAPTER: adapterChoice,
    MOCK_PARTNERS_URL: z.url().default('http://localhost:4100'),
    WEBHOOK_SHARED_SECRET: z.string().min(8),
    /** Run BullMQ workers in this process (disable for API-only replicas). */
    WORKERS_ENABLED: boolFromEnv.default(true),
    QUEUE_PREFIX: z.string().min(1).default('roundup'),

    SWEEP_CRON: z.string().default('0 9 * * 5'),
    MIN_SWEEP_CENTS: intFromEnv(1).default(100),
    DEFAULT_WEEKLY_CAP_CENTS: intFromEnv(0).default(2000),
    MAX_MULTIPLIER: intFromEnv(1).default(5),
    DEBIT_RETRY_HOURS: intFromEnv(1).default(24),
    // OPEN-QUESTION: Q5 — ZiG handling. Safe default: ignore ZiG transactions.
    ACCEPT_ZWG_TRANSACTIONS: boolFromEnv.default(false),

    // OPEN-QUESTION: Q7 — exact tier limits. Defaults from COMPLIANCE_SECURITY.md.
    TIER1_MONTHLY_LIMIT_CENTS: intFromEnv(0).default(10000),
    TIER2_MONTHLY_LIMIT_CENTS: intFromEnv(0).default(100000),
    // Max weekly round-up cap a user may set, per KYC tier (PRD: "max set by KYC tier").
    // OPEN-QUESTION: values not specified; provisional defaults. Tier 0 uses the tier 1 maximum.
    TIER1_WEEKLY_CAP_MAX_CENTS: intFromEnv(0).default(2500),
    TIER2_WEEKLY_CAP_MAX_CENTS: intFromEnv(0).default(25000),
    /** Lowest KYC tier that may link a source and invest. */
    MIN_INVEST_TIER: z.coerce.number().int().min(1).max(2).default(1),
    /** AML: alert when a user has more than this many active sources. */
    AML_MAX_ACTIVE_SOURCES: intFromEnv(1).default(3),
    /** AML: alert on more than this many link/unlink actions in 30 days. */
    AML_MAX_LINK_CHANGES_30D: intFromEnv(1).default(4),
    /** AML: alert when the weekly top-up is ≥ this many times the user's average weekly round-ups… */
    AML_TOPUP_RATIO: intFromEnv(1).default(5),
    /** …and at least this amount (small top-ups are never unusual). */
    AML_TOPUP_MIN_CENTS: intFromEnv(0).default(2000),

    /** Browser origins allowed to call the user API (web builds only; native apps don't need CORS). */
    CORS_ORIGINS: z.string().default(''),

    // Admin console
    ADMIN_SESSION_TTL: z.string().default('8h'),
    /** Comma-separated IPs allowed to use the admin API; empty = any. */
    ADMIN_IP_ALLOWLIST: z.string().default(''),

    // Reconciliation
    RECON_CRON: z.string().default('30 6 * * *'),
    /** Debits/orders without a result after this long are checked with the partner. */
    RECON_STALE_HOURS: intFromEnv(1).default(24),

    // Throughput (M10 load test, docs/LOAD_TEST.md). Each parallel worker holds a DB connection.
    DATABASE_POOL_SIZE: intFromEnv(2).default(20),
    OUTBOX_BATCH_SIZE: intFromEnv(1).default(200),
    OUTBOX_CONCURRENCY: intFromEnv(1).default(16),
    SWEEP_PLAN_CONCURRENCY: intFromEnv(1).default(8),
    WEBHOOK_CONCURRENCY: intFromEnv(1).default(16),
    NOTIFY_CONCURRENCY: intFromEnv(1).default(10),
    /**
     * Push notifications for informational messages (SMS stays for security messages and as
     * the fallback): `notification` = the NOTIFICATION_ADAPTER's own push (mock in dev),
     * `expo` = Expo push service (production Android app), `off` = SMS only.
     */
    PUSH_ADAPTER: z.enum(['notification', 'expo', 'off']).default('notification'),
    /** Expo "enhanced security" access token (secret). Optional. */
    EXPO_ACCESS_TOKEN: z.string().default(''),

    // Monitoring (docs/MONITORING.md).
    LOG_FORMAT: z.enum(['text', 'json']).default('text'),
    /** Bearer token for GET /metrics (Prometheus). Empty = endpoint disabled. */
    METRICS_TOKEN: z.string().default(''),
    /** Where alerts are posted (Slack/Teams-compatible JSON). Empty = alerts are only logged. */
    ALERT_WEBHOOK_URL: z.union([z.url(), z.literal('')]).default(''),
    ALERT_CRON: z.string().default('*/5 * * * *'),
    ALERT_REPEAT_HOURS: intFromEnv(1).default(4),
    /** Hours after SWEEP_CRON by which the batch should have collected and ordered. */
    ALERT_SWEEP_HOURS: intFromEnv(1).default(6),
    /** Partner calls / webhooks waiting longer than this raise a backlog alert. */
    ALERT_BACKLOG_MINUTES: intFromEnv(1).default(15),
    ALERT_RECON_MAX_AGE_HOURS: intFromEnv(1).default(26),
    /** Withdrawals not paid after this long (the stated service level is 1 working day). */
    ALERT_WITHDRAWAL_HOURS: intFromEnv(1).default(48),
    /** App crashes (fatal errors) in the last hour above this raise APP_CRASHES. */
    ALERT_CRASHES_PER_HOUR: intFromEnv(1).default(20),

    // Pilot metrics (docs/PILOT_METRICS.md).
    /** Public holidays (YYYY-MM-DD, comma-separated) for "within 1 working day" measures.
     *  OPEN-QUESTION: confirm the list each year (Zimbabwe public holidays). */
    PUBLIC_HOLIDAYS: z
      .string()
      .default('')
      .refine((v) => v.split(',').every((d) => !d.trim() || /^\d{4}-\d{2}-\d{2}$/.test(d.trim())), {
        message: 'PUBLIC_HOLIDAYS must be YYYY-MM-DD dates separated by commas',
      }),
    /** Unit costs in US dollars for "cost per sweep transaction" (OPEN-QUESTION Q6/Q9). Empty =
     *  not yet known; the dashboard then shows counts only. */
    COST_PER_DEBIT_USD: z.union([z.string().regex(/^\d+(\.\d{1,6})?$/), z.literal('')]).default(''),
    COST_PER_SMS_USD: z.union([z.string().regex(/^\d+(\.\d{1,6})?$/), z.literal('')]).default(''),
    COST_PER_PUSH_USD: z.union([z.string().regex(/^\d+(\.\d{1,6})?$/), z.literal('')]).default(''),

    // Fund (Phase 1: one fund). Empty = the earliest active fund in the database.
    FUND_ID: z.union([z.uuid(), z.literal('')]).default(''),
    FUND_DOCUMENTS_URL: z.url().default('https://example.invalid/fund-documents'),
    MIN_WITHDRAWAL_CENTS: intFromEnv(1).default(100),
    // OPEN-QUESTION: Q11 — withdrawal service level the fund can commit to.
    WITHDRAWAL_SLA_TEXT: z.string().min(1).default('usually within 1 working day'),
    // OPEN-QUESTION: Q6/Q9 — actual fees (transfer fees/IMTT, revenue model). Shown before the
    // first investment and in settings (COMPLIANCE_SECURITY.md); replace once agreed.
    FEE_DISCLOSURE: z
      .string()
      .min(1)
      .default(
        "The fund's management fee is already reflected in the unit price (see the fund documents). Your wallet or bank may charge its usual fee for the weekly collection.",
      ),

    // Document storage for KYC uploads. OPEN-QUESTION: Q8 — hosting region / provider.
    STORAGE_ADAPTER: z.string().min(1).default('mock'),
    UPLOAD_URL_TTL_SECONDS: intFromEnv(60).default(600),
  })
  .superRefine((env, ctx) => {
    if (env.NODE_ENV !== 'production') return;
    if (Buffer.from(env.DATA_ENCRYPTION_KEY, 'base64').length !== 32) {
      ctx.addIssue({
        code: 'custom',
        path: ['DATA_ENCRYPTION_KEY'],
        message: 'must be 32 bytes, base64-encoded, in production',
      });
    }
    for (const key of [
      'JWT_ACCESS_SECRET',
      'JWT_REFRESH_SECRET',
      'DATA_ENCRYPTION_KEY',
      'WEBHOOK_SHARED_SECRET',
    ] as const) {
      if (env[key].startsWith(placeholder)) {
        ctx.addIssue({
          code: 'custom',
          path: [key],
          message: 'placeholder secret not allowed in production',
        });
      }
    }
  });

export type AppConfig = z.infer<typeof envSchema>;

export class ConfigError extends Error {
  constructor(public readonly issues: string[]) {
    super(`Invalid configuration:\n  - ${issues.join('\n  - ')}`);
    this.name = 'ConfigError';
  }
}

/**
 * Parse and validate configuration. Error messages name the variable only — never its value,
 * so secrets cannot leak into logs.
 */
export function loadConfig(source: Record<string, string | undefined> = process.env): AppConfig {
  const result = envSchema.safeParse(source);
  if (!result.success) {
    throw new ConfigError(result.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`));
  }
  return result.data;
}
