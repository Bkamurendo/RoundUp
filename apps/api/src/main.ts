import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { loadConfig } from '@roundup/shared';
import { AppModule } from './app.module.js';

async function bootstrap(): Promise<void> {
  // Fail fast on invalid configuration before any module initialises.
  const config = loadConfig();
  const app = await NestFactory.create(AppModule);
  app.setGlobalPrefix('v1');
  app.enableShutdownHooks();
  await app.listen(config.API_PORT);
}

bootstrap().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
