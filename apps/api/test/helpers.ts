import 'reflect-metadata';
import { randomInt } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import type { MockNotificationAdapter } from '@roundup/adapters';
import { buildServer } from '@roundup/mock-partners';
import { type AppConfig, loadConfig } from '@roundup/shared';
import request from 'supertest';
import { inject } from 'vitest';
import { hashAdminToken, newAdminToken } from '../src/admin/admin-auth.js';
import { newTotpSecret, totpCode, totpStep } from '../src/admin/totp.js';
import { FieldCryptoService } from '../src/infra/field-crypto.service.js';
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
    // Per-app queue: workers of other test apps (other files/stacks) must not take our jobs.
    QUEUE_PREFIX: `roundup-test-${randomInt(1e9)}`,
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
  const config = testConfig(overrides);
  const moduleRef = await Test.createTestingModule({
    imports: [AppModule.register(config)],
  }).compile();
  const app = moduleRef.createNestApplication<NestExpressApplication>({
    logger: process.env.TEST_LOGS ? ['error'] : false,
    rawBody: true,
  });
  if (opts.trustProxy) app.set('trust proxy', true);
  configureApp(app, config);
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

// ---------- Full stack: API + mock partners wired together ----------

export const TEST_WEBHOOK_SECRET = 'test-webhook-secret';
export const CURRENT_CONSENT_VERSION = '2026-11-v1';

export interface Stack extends TestApp {
  mock: ReturnType<typeof buildServer>;
  mockUrl: string;
}

/** API (listening) + in-process mock partners that deliver webhooks back to it. */
export async function createStack(overrides: Record<string, string> = {}): Promise<Stack> {
  const mock = buildServer({
    webhookSecret: TEST_WEBHOOK_SECRET,
    delays: { debitMs: 0, orderMs: 0, payoutMs: 0, kycMs: 0 },
    webhookRetries: 2,
    // Each mock instance gets its own seed: partner refs must not collide across stacks
    // sharing one test database.
    seed: randomInt(1, 2 ** 31),
  });
  const mockUrl = await mock.listen({ port: 0, host: '127.0.0.1' });
  const t = await createTestApp({ MOCK_PARTNERS_URL: mockUrl, ...overrides });
  await t.app.listen(0, '127.0.0.1');
  const apiUrl = (await t.app.getUrl()).replace('[::1]', '127.0.0.1');
  mock.state.opts.apiWebhookUrl = `${apiUrl}/v1/webhooks`;
  return {
    ...t,
    mock,
    mockUrl,
    close: async () => {
      await mock.close();
      await t.close();
    },
  };
}

export async function waitFor(check: () => Promise<boolean>, ms = 15_000): Promise<void> {
  const until = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > until) throw new Error('timed out waiting for condition');
    await new Promise((r) => setTimeout(r, 50));
  }
}

export async function acceptConsents(t: TestApp, s: Session): Promise<void> {
  await t.http
    .post('/v1/me/consents')
    .set(...bearer(s))
    .send({
      consents: ['TERMS', 'RISK', 'DATA'].map((type) => ({
        type,
        version: CURRENT_CONSENT_VERSION,
      })),
    })
    .expect(200);
}

/** A random valid-format national ID ending in `last` (mock KYC: 0 reject, 9 review). */
export function testIdNumber(last: string): string {
  return `63-${String(Math.floor(Math.random() * 1e6)).padStart(6, '0')}K${Math.floor(Math.random() * 10).toString()}${last}`;
}

export async function setPinAndGetToken(t: TestApp, s: Session, pin = '4821'): Promise<string> {
  await t.http
    .post('/v1/auth/pin')
    .set(...bearer(s))
    .send({ pin })
    .expect(204);
  const r = await t.http
    .post('/v1/auth/pin/verify')
    .set(...bearer(s))
    .send({ pin })
    .expect(200);
  return r.body.pinToken as string;
}

/** Signed-in user with consents accepted and KYC completed by the mock provider. */
export async function verifiedUser(
  t: Stack,
  opts: { idLast?: string; dob?: string; waitForStatus?: string } = {},
): Promise<Session> {
  const s = await signIn(t);
  await acceptConsents(t, s);
  await t.http
    .post('/v1/kyc')
    .set(...bearer(s))
    .send({
      fullName: 'Tendai Moyo',
      dob: opts.dob ?? '1990-04-12',
      idNumber: testIdNumber(opts.idLast ?? '1'),
    })
    .expect(202);
  const want = opts.waitForStatus ?? 'APPROVED';
  await waitFor(
    async () =>
      (await t.prisma.kycCase.findFirst({ where: { userId: s.userId } }))?.status === want,
  );
  return s;
}

export async function createAdmin(t: TestApp, role: 'OPS' | 'COMPLIANCE' | 'ADMIN' | 'READ_ONLY') {
  const token = newAdminToken();
  const totpSecret = newTotpSecret();
  const email = `${role.toLowerCase()}-${randomInt(1e9)}@test.invalid`;
  const admin = await t.prisma.adminUser.create({
    data: {
      email,
      name: `Test ${role}`,
      role,
      tokenHash: hashAdminToken(token),
      totpSecretEnc: t.app.get(FieldCryptoService).encrypt(totpSecret),
    },
  });
  // Real two-factor sign-in: personal token + current authenticator code → session.
  const res = await t.http
    .post('/admin/v1/auth/session')
    .send({ email, token, code: totpCode(totpSecret, totpStep()) });
  if (res.status !== 200)
    throw new Error(`admin sign-in failed: ${res.status} ${JSON.stringify(res.body)}`);
  return {
    id: admin.id,
    email,
    token,
    totpSecret,
    session: res.body.session as string,
    auth: ['Authorization', `Bearer ${res.body.session}`] as [string, string],
  };
}
