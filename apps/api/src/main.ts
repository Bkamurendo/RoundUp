import 'reflect-metadata';
import { SwaggerModule } from '@nestjs/swagger';
import { loadConfig } from '@roundup/shared';
import { buildOpenApi, createApp } from './app.js';

async function bootstrap(): Promise<void> {
  // Fail fast on invalid configuration before any module initialises.
  const config = loadConfig();
  const app = await createApp(config);
  if (config.NODE_ENV !== 'production') {
    SwaggerModule.setup('docs', app, buildOpenApi(app, config.APP_NAME));
  }
  await app.listen(config.API_PORT);
}

bootstrap().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
