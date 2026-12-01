import 'reflect-metadata';
import { ConsoleLogger, type INestApplication, RequestMethod } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, type OpenAPIObject, SwaggerModule } from '@nestjs/swagger';
import { type AppConfig, loadConfig } from '@roundup/shared';
import { AppModule } from './app.module.js';
import { HttpExceptionFilter } from './common/http-exception.filter.js';
import { securityHeaders } from './common/security-headers.js';
import { MetricsService } from './monitoring/metrics.service.js';

/** Apply global settings shared by the server, tests and the OpenAPI generator. */
export function configureApp(app: INestApplication, config: AppConfig): void {
  const http = app.getHttpAdapter().getInstance() as { disable?: (setting: string) => void };
  http.disable?.('x-powered-by');
  // HSTS only where TLS terminates in front of us (staging/production).
  app.use(securityHeaders({ hsts: ['staging', 'production'].includes(config.NODE_ENV) }));
  // Admin routes carry their own /admin/v1 prefix (docs/API.md).
  app.setGlobalPrefix('v1', {
    exclude: [
      { path: 'admin/v1/{*path}', method: RequestMethod.ALL },
      { path: 'metrics', method: RequestMethod.GET },
    ],
  });
  app.use(app.get(MetricsService).middleware());
  app.useGlobalFilters(new HttpExceptionFilter());
  app.enableShutdownHooks();
}

export async function createApp(config?: AppConfig): Promise<NestExpressApplication> {
  const cfg = config ?? loadConfig();
  const app = await NestFactory.create<NestExpressApplication>(AppModule.register(cfg), {
    // JSON lines in production (LOG_FORMAT=json) for the log pipeline; messages are masked.
    logger: new ConsoleLogger({
      json: cfg.LOG_FORMAT === 'json',
      logLevels: ['error', 'warn', 'log'],
    }),
    rawBody: true, // webhook signatures are computed over the exact bytes received
  });
  app.set('trust proxy', 'loopback');
  const origins = cfg.CORS_ORIGINS.split(',')
    .map((o) => o.trim())
    .filter(Boolean);
  if (origins.length) {
    // Web build of the mobile app only. Bearer tokens (no cookies), so no credentials mode.
    app.enableCors({
      origin: origins,
      allowedHeaders: ['authorization', 'content-type', 'x-pin-token', 'idempotency-key'],
      maxAge: 600,
    });
  }
  configureApp(app, cfg);
  return app;
}

export function buildOpenApi(app: INestApplication, appName: string): OpenAPIObject {
  const doc = new DocumentBuilder()
    .setTitle(`${appName} API`)
    .setDescription('Round-up investing platform API (v1). Amounts are integer US cents.')
    .setVersion('1')
    .addBearerAuth()
    .addApiKey({ type: 'apiKey', in: 'header', name: 'X-PIN-Token' }, 'pin-token')
    .build();
  return SwaggerModule.createDocument(app, doc);
}
