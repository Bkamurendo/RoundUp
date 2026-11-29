import Fastify, { type FastifyInstance } from 'fastify';

/**
 * Simulated partner services (wallet, fund, KYC, SMS). Behaviour per docs/INTEGRATIONS.md
 * is delivered in milestone M3; M0 provides the service shell.
 */
export function buildServer(): FastifyInstance {
  const app = Fastify({ logger: false });
  app.get('/health', async () => ({ status: 'ok', service: 'mock-partners' }));
  return app;
}
