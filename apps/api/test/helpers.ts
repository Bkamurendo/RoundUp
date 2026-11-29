import 'reflect-metadata';
import { randomInt } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import type { MockNotificationAdapter } from '@roundup/adapters';
import { type AppConfig, loadConfig } from '@roundup/shared';
import request from 'supertest';
import { inject } from 'vitest';
import { configureApp } from '../src/app.js';
import { AppModule } from '../src/app.module.js';
import { PrismaService } from '../src/infra/prisma.service.js';
import { NOTIFICATION_ADAPTER } from '../src/notifications/notifications.service.js';

export function testConfig(overrides: Record<string, string> = {}): AppConfig {
  return loadConfig({
    APP_NAME: 'TestApp',
    NODE_ENV: 'test',
    DATABASE_URL: inject('databaseUrl'),
    REDIS_URL: inject('redisUrl'),
    JWT_ACCESS_SECRET: 'test-access-secret',
    JWT_REFRESH_SECRET: 'test-refresh-secret',
    DATA_ENCRYPTION_KEY: 'test-encryption-key',
    WEBHOOK_SHARED_SECRET: 'test-webhook-secret',
    // All test files share one client IP; tests of the per-IP limit use X-Forwarded-For.
    OTP_IP_REQUESTS_PER_WINDOW: '100000',
    NOTIFICATION_ADAPTER: 'memory',
    QUEUE_PREFIX: 'roundup-test',
    ...overrides,
  });
}

export interface TestApp {
  app: INestApplication;
  http: ReturnType<typeof request>;
  sms: MockNotificationAdapter;
  prisma: PrismaService;
  close: () => Promise<void>;
}

export async function createTestApp(
  overrides: Record<string, string> = {},
  opts: { trustProxy?: boolean } = {},
): Promise<TestApp> {
  const moduleRef = await Test.createTestingModule({
    imports: [AppModule.register(testConfig(overrides))],
  }).compile();
  const app = moduleRef.createNestApplication<NestExpressApplication>({
    logger: false,
    rawBody: true,
  });
  if (opts.trustProxy) app.set('trust proxy', true);
  configureApp(app);
  await app.init();
  return {
    app,
    http: request(app.getHttpServer()),
    sms: app.get<MockNotificationAdapter>(NOTIFICATION_ADAPTER),
    prisma: app.get(PrismaService),
    close: () => app.close(),
  };
}

/** A random valid Zimbabwean mobile number (local format) and its E.164 form. */
export function randomPhone(): { local: string; e164: string } {
  const rest = String(randomInt(0, 10_000_000)).padStart(7, '0');
  return { local: `077${rest}`, e164: `+26377${rest}` };
}

let deviceSeq = 0;
export const newDeviceId = (): string =>
  `test-device-${process.pid}-${++deviceSeq}-${randomInt(1e9)}`;

/** Request an OTP and read it back from the mock SMS outbox. */
export async function requestOtp(
  t: TestApp,
  phone: { local: string; e164: string },
): Promise<string> {
  await t.http.post('/v1/auth/otp/request').send({ phone: phone.local }).expect(202);
  const code = t.sms.lastTo(phone.e164, 'OTP')?.vars.code;
  if (!code) throw new Error('OTP not sent');
  return code;
}

export interface Session {
  userId: string;
  accessToken: string;
  refreshToken: string;
  deviceId: string;
  phone: { local: string; e164: string };
  isNew: boolean;
}

export async function signIn(
  t: TestApp,
  phone = randomPhone(),
  deviceId = newDeviceId(),
): Promise<Session> {
  const code = await requestOtp(t, phone);
  const res = await t.http
    .post('/v1/auth/otp/verify')
    .send({ phone: phone.local, code, deviceId })
    .expect(200);
  return {
    userId: res.body.user.id,
    accessToken: res.body.accessToken,
    refreshToken: res.body.refreshToken,
    deviceId,
    phone,
    isNew: res.body.user.isNew,
  };
}

export const bearer = (s: Pick<Session, 'accessToken'>): [string, string] => [
  'Authorization',
  `Bearer ${s.accessToken}`,
];
