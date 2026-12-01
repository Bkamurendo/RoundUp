/**
 * Writes the OpenAPI document generated from code to docs/openapi.json.
 * Run with `pnpm --filter @roundup/api openapi`. No database connection is made.
 */
import 'reflect-metadata';
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Test } from '@nestjs/testing';
import { loadConfig } from '@roundup/shared';
import { buildOpenApi, configureApp } from './app.js';
import { AppModule } from './app.module.js';
import { PrismaService } from './infra/prisma.service.js';
import { RedisService } from './infra/redis.service.js';
import { JobsSchedulerService } from './jobs/jobs-scheduler.service.js';
import { WebhookQueueService } from './webhooks/webhook-queue.service.js';

async function main(): Promise<void> {
  const config = loadConfig({
    APP_NAME: 'Round-up platform',
    DATABASE_URL: 'postgresql://openapi:openapi@localhost:5432/openapi',
    REDIS_URL: 'redis://localhost:6379',
    JWT_ACCESS_SECRET: 'openapi-only',
    JWT_REFRESH_SECRET: 'openapi-only',
    DATA_ENCRYPTION_KEY: 'openapi-only',
    WEBHOOK_SHARED_SECRET: 'openapi-only',
    WORKERS_ENABLED: 'false',
  });
  const moduleRef = await Test.createTestingModule({ imports: [AppModule.register(config)] })
    .overrideProvider(PrismaService)
    .useValue({})
    .overrideProvider(RedisService)
    .useValue({})
    .overrideProvider(WebhookQueueService)
    .useValue({})
    .overrideProvider(JobsSchedulerService)
    .useValue({})
    .compile();
  const app = moduleRef.createNestApplication({ logger: false });
  configureApp(app, config);
  const doc = buildOpenApi(app, config.APP_NAME);
  const out = resolve(__dirname, '../../../docs/openapi.json');
  writeFileSync(out, `${JSON.stringify(doc, null, 2)}\n`);
  console.warn(`Wrote ${out}`);
}

main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
