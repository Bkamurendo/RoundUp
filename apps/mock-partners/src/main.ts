import { buildServer } from './server.js';

const port = Number(process.env.MOCK_PARTNERS_PORT ?? 4100);
buildServer()
  .listen({ port, host: '0.0.0.0' })
  .catch((err: unknown) => {
    console.error(err);
    process.exit(1);
  });
