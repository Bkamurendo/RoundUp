import Fastify, { type FastifyInstance } from 'fastify';
import { registerFund } from './fund.js';
import { registerKyc, registerSms } from './kyc-sms.js';
import { type MockOptions, optionsFromEnv } from './options.js';
import { HttpError, MockState } from './state.js';
import { registerStorage } from './storage.js';
import { registerWallet } from './wallet.js';

/**
 * Simulated partner services (wallet, fund manager, KYC, SMS) with signed webhooks and
 * scenario endpoints under /mock (docs/INTEGRATIONS.md). For development and tests only.
 */
export function buildServer(
  overrides: Partial<MockOptions> = {},
): FastifyInstance & { state: MockState } {
  const base = optionsFromEnv();
  const opts: MockOptions = {
    ...base,
    ...overrides,
    delays: { ...base.delays, ...overrides.delays },
  };
  const state = new MockState(opts);
  const app = Fastify({ logger: false });

  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof HttpError) {
      return reply.code(err.status).send({ error: { code: err.code, message: err.message } });
    }
    const status = (err as { statusCode?: number }).statusCode ?? 500;
    return reply.code(status).send({
      error: {
        code: status === 500 ? 'INTERNAL' : 'BAD_REQUEST',
        message: err instanceof Error ? err.message : 'error',
      },
    });
  });

  app.get('/health', async () => ({ status: 'ok', service: 'mock-partners' }));

  registerWallet(app, state);
  registerFund(app, state);
  registerKyc(app, state);
  registerSms(app, state);
  registerStorage(app, state);

  // ---- Scenario controls (tests and demos) ----
  app.post<{ Body: { count?: number; reason?: string } }>(
    '/mock/scenarios/debit-failure',
    async (req) => {
      state.scenarios.debitFailures = {
        remaining: req.body?.count ?? 1,
        reason: req.body?.reason ?? 'DECLINED',
      };
      return state.scenarios;
    },
  );
  app.post<{ Body: { count?: number } }>('/mock/scenarios/fund-rejection', async (req) => {
    state.scenarios.fundRejections = req.body?.count ?? 1;
    return state.scenarios;
  });
  app.post<{ Body: { count?: number } }>('/mock/scenarios/payout-failure', async (req) => {
    state.scenarios.payoutFailures = req.body?.count ?? 1;
    return state.scenarios;
  });
  app.post<{ Body: { partnerRef?: string; deltaCents?: number } }>(
    '/mock/scenarios/statement-mismatch',
    async (req) => {
      state.scenarios.statementMismatch = {
        deltaCents: req.body?.deltaCents ?? 1,
        ...(req.body?.partnerRef ? { partnerRef: req.body.partnerRef } : {}),
      };
      return state.scenarios;
    },
  );
  app.post<{
    Body: Partial<Pick<MockOptions, 'debitFailureRate'>> & {
      delays?: Partial<MockOptions['delays']>;
    };
  }>('/mock/config', async (req) => {
    if (req.body?.debitFailureRate !== undefined) opts.debitFailureRate = req.body.debitFailureRate;
    Object.assign(opts.delays, req.body?.delays ?? {});
    return { debitFailureRate: opts.debitFailureRate, delays: opts.delays };
  });
  app.get('/mock/deliveries', async () => ({ deliveries: state.webhooks.deliveries }));
  app.post('/mock/reset', async () => {
    state.reset();
    return { reset: true };
  });

  app.addHook('onClose', async () => state.webhooks.close());
  return Object.assign(app, { state });
}
