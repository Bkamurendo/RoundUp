import { randomInt } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { RedisService } from '../src/infra/redis.service.js';
import {
  bearer,
  createTestApp,
  newDeviceId,
  randomPhone,
  requestOtp,
  signIn,
  type TestApp,
} from './helpers.js';

describe('OTP', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(() => t.close());

  it('rejects invalid phone numbers with the standard error shape', async () => {
    const res = await t.http.post('/v1/auth/otp/request').send({ phone: '0123456' }).expect(400);
    expect(res.body).toMatchObject({ error: { code: 'VALIDATION_FAILED' } });
  });

  it('rejects malformed bodies', async () => {
    const res = await t.http.post('/v1/auth/otp/verify').send({ phone: '0771234567' }).expect(400);
    expect(res.body.error.code).toBe('VALIDATION_FAILED');
    expect(res.body.error.fields.map((f: { path: string }) => f.path)).toEqual(
      expect.arrayContaining(['code', 'deviceId']),
    );
  });

  it('a code is single-use', async () => {
    const phone = randomPhone();
    const code = await requestOtp(t, phone);
    const body = { phone: phone.local, code, deviceId: newDeviceId() };
    await t.http.post('/v1/auth/otp/verify').send(body).expect(200);
    const again = await t.http.post('/v1/auth/otp/verify').send(body).expect(400);
    expect(again.body.error.code).toBe('OTP_INVALID');
  });

  it('a new request replaces the previous code', async () => {
    const phone = randomPhone();
    const first = await requestOtp(t, phone);
    const second = await requestOtp(t, phone);
    if (first !== second) {
      await t.http
        .post('/v1/auth/otp/verify')
        .send({ phone: phone.local, code: first, deviceId: newDeviceId() })
        .expect(400);
    }
    await t.http
      .post('/v1/auth/otp/verify')
      .send({ phone: phone.local, code: second, deviceId: newDeviceId() })
      .expect(200);
  });

  it('invalidates the code after 5 wrong attempts', async () => {
    const phone = randomPhone();
    const code = await requestOtp(t, phone);
    const wrong = code === '000000' ? '111111' : '000000';
    for (let i = 0; i < 5; i++) {
      await t.http
        .post('/v1/auth/otp/verify')
        .send({ phone: phone.local, code: wrong, deviceId: newDeviceId() })
        .expect(400);
    }
    await t.http
      .post('/v1/auth/otp/verify')
      .send({ phone: phone.local, code, deviceId: newDeviceId() })
      .expect(400);
  });

  it('rate-limits code requests per phone', async () => {
    const phone = randomPhone();
    for (let i = 0; i < 3; i++) {
      await t.http.post('/v1/auth/otp/request').send({ phone: phone.local }).expect(202);
    }
    const res = await t.http.post('/v1/auth/otp/request').send({ phone: phone.local }).expect(429);
    expect(res.body.error).toMatchObject({ code: 'RATE_LIMITED', retryAfterSeconds: 900 });
  });

  it('responds identically for registered and unregistered numbers', async () => {
    const registered = await signIn(t);
    const a = await t.http
      .post('/v1/auth/otp/request')
      .send({ phone: registered.phone.local })
      .expect(202);
    const b = await t.http
      .post('/v1/auth/otp/request')
      .send({ phone: randomPhone().local })
      .expect(202);
    expect(a.body).toEqual(b.body);
  });
});

describe('OTP rate limit per IP', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await createTestApp({ OTP_IP_REQUESTS_PER_WINDOW: '2' }, { trustProxy: true });
  });
  afterAll(() => t.close());

  it('blocks a single client requesting codes for many numbers', async () => {
    const ip = `203.0.113.${randomInt(1, 255)}`;
    const fresh = `198.51.100.${randomInt(1, 255)}`;
    const send = (from: string) =>
      t.http
        .post('/v1/auth/otp/request')
        .set('X-Forwarded-For', from)
        .send({ phone: randomPhone().local });
    await t.app.get(RedisService).del(`otp:req:ip:${ip}`, `otp:req:ip:${fresh}`);
    expect((await send(ip)).status).toBe(202);
    expect((await send(ip)).status).toBe(202);
    const blocked = await send(ip);
    expect(blocked.status).toBe(429);
    expect(blocked.body.error.code).toBe('RATE_LIMITED');
    expect((await send(fresh)).status).toBe(202);
  });
});

describe('tokens', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(() => t.close());

  it('requires a bearer token', async () => {
    const res = await t.http.get('/v1/me').expect(401);
    expect(res.body).toEqual({
      error: { code: 'UNAUTHORIZED', message: 'Authentication required' },
    });
    await t.http.get('/v1/me').set('Authorization', 'Bearer not-a-jwt').expect(401);
  });

  it('rejects a PIN token used as an access token', async () => {
    const s = await signIn(t);
    await t.http
      .post('/v1/auth/pin')
      .set(...bearer(s))
      .send({ pin: '4821' })
      .expect(204);
    const pin = await t.http
      .post('/v1/auth/pin/verify')
      .set(...bearer(s))
      .send({ pin: '4821' })
      .expect(200);
    await t.http.get('/v1/me').set('Authorization', `Bearer ${pin.body.pinToken}`).expect(401);
  });

  it('rotates refresh tokens and detects reuse', async () => {
    const s = await signIn(t);
    const r1 = await t.http
      .post('/v1/auth/refresh')
      .send({ refreshToken: s.refreshToken, deviceId: s.deviceId })
      .expect(200);
    expect(r1.body.refreshToken).not.toBe(s.refreshToken);
    await t.http.get('/v1/me').set('Authorization', `Bearer ${r1.body.accessToken}`).expect(200);

    // Replaying the old token revokes the whole family, including the newest token.
    const replay = await t.http
      .post('/v1/auth/refresh')
      .send({ refreshToken: s.refreshToken, deviceId: s.deviceId })
      .expect(401);
    expect(replay.body.error.code).toBe('REFRESH_INVALID');
    await t.http
      .post('/v1/auth/refresh')
      .send({ refreshToken: r1.body.refreshToken, deviceId: s.deviceId })
      .expect(401);

    const audit = await t.prisma.auditLog.findFirst({
      where: { entityId: s.userId, action: 'REFRESH_TOKEN_REUSE_DETECTED' },
    });
    expect(audit).not.toBeNull();
  });

  it('binds refresh tokens to the device', async () => {
    const s = await signIn(t);
    await t.http
      .post('/v1/auth/refresh')
      .send({ refreshToken: s.refreshToken, deviceId: newDeviceId() })
      .expect(401);
    // The legitimate device can still refresh.
    await t.http
      .post('/v1/auth/refresh')
      .send({ refreshToken: s.refreshToken, deviceId: s.deviceId })
      .expect(200);
  });

  it('locks out suspended users', async () => {
    const s = await signIn(t);
    await t.prisma.user.update({ where: { id: s.userId }, data: { status: 'SUSPENDED' } });
    const res = await t.http
      .get('/v1/me')
      .set(...bearer(s))
      .expect(403);
    expect(res.body.error.code).toBe('ACCOUNT_INACTIVE');
    await t.http
      .post('/v1/auth/refresh')
      .send({ refreshToken: s.refreshToken, deviceId: s.deviceId })
      .expect(403);
    const code = await requestOtp(t, s.phone);
    await t.http
      .post('/v1/auth/otp/verify')
      .send({ phone: s.phone.local, code, deviceId: s.deviceId })
      .expect(403);
  });
});

describe('PIN', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(() => t.close());

  it.each(['1111', '1234', '987654', '000000'])('rejects weak PIN %s', async (pin) => {
    const s = await signIn(t);
    const res = await t.http
      .post('/v1/auth/pin')
      .set(...bearer(s))
      .send({ pin })
      .expect(400);
    expect(res.body.error.code).toBe('VALIDATION_FAILED');
  });

  it('can only be set once and is stored hashed', async () => {
    const s = await signIn(t);
    await t.http
      .post('/v1/auth/pin')
      .set(...bearer(s))
      .send({ pin: '4821' })
      .expect(204);
    const again = await t.http
      .post('/v1/auth/pin')
      .set(...bearer(s))
      .send({ pin: '7392' })
      .expect(409);
    expect(again.body.error.code).toBe('PIN_ALREADY_SET');
    const user = await t.prisma.user.findUniqueOrThrow({ where: { id: s.userId } });
    expect(user.pinHash).toMatch(/^\$argon2id\$/);
  });

  it('verify requires a PIN to be set', async () => {
    const s = await signIn(t);
    const res = await t.http
      .post('/v1/auth/pin/verify')
      .set(...bearer(s))
      .send({ pin: '4821' })
      .expect(409);
    expect(res.body.error.code).toBe('PIN_NOT_SET');
  });

  it('a correct PIN resets the failure counter', async () => {
    const s = await signIn(t);
    await t.http
      .post('/v1/auth/pin')
      .set(...bearer(s))
      .send({ pin: '4821' })
      .expect(204);
    await t.http
      .post('/v1/auth/pin/verify')
      .set(...bearer(s))
      .send({ pin: '9999' })
      .expect(401);
    await t.http
      .post('/v1/auth/pin/verify')
      .set(...bearer(s))
      .send({ pin: '4821' })
      .expect(200);
    const res = await t.http
      .post('/v1/auth/pin/verify')
      .set(...bearer(s))
      .send({ pin: '9999' })
      .expect(401);
    expect(res.body.error.attemptsRemaining).toBe(4);
  });

  it('locks after 5 failures, alerts the user and audits', async () => {
    const s = await signIn(t);
    await t.http
      .post('/v1/auth/pin')
      .set(...bearer(s))
      .send({ pin: '4821' })
      .expect(204);
    const remaining: number[] = [];
    for (let i = 0; i < 4; i++) {
      const r = await t.http
        .post('/v1/auth/pin/verify')
        .set(...bearer(s))
        .send({ pin: '9999' })
        .expect(401);
      remaining.push(r.body.error.attemptsRemaining);
    }
    expect(remaining).toEqual([4, 3, 2, 1]);
    const fifth = await t.http
      .post('/v1/auth/pin/verify')
      .set(...bearer(s))
      .send({ pin: '9999' })
      .expect(423);
    expect(fifth.body.error.code).toBe('PIN_LOCKED');

    // Even the correct PIN is refused once locked.
    await t.http
      .post('/v1/auth/pin/verify')
      .set(...bearer(s))
      .send({ pin: '4821' })
      .expect(423);
    expect(t.sms.lastTo(s.phone.e164, 'PIN_LOCKED')).toBeDefined();
    const audit = await t.prisma.auditLog.findFirst({
      where: { entityId: s.userId, action: 'PIN_LOCKED' },
    });
    expect(audit).toMatchObject({ actorType: 'SYSTEM' });
    const me = await t.http
      .get('/v1/me')
      .set(...bearer(s))
      .expect(200);
    expect(me.body.pinLocked).toBe(true);
  });
});

describe('consents', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(() => t.close());

  it('rejects outdated versions', async () => {
    const s = await signIn(t);
    const res = await t.http
      .post('/v1/me/consents')
      .set(...bearer(s))
      .send({ consents: [{ type: 'TERMS', version: '2025-01-v0' }] })
      .expect(409);
    expect(res.body.error.code).toBe('CONSENT_VERSION_OUTDATED');
  });

  it('rejects duplicate types in one request', async () => {
    const s = await signIn(t);
    await t.http
      .post('/v1/me/consents')
      .set(...bearer(s))
      .send({
        consents: [
          { type: 'TERMS', version: '2026-11-v1' },
          { type: 'TERMS', version: '2026-11-v1' },
        ],
      })
      .expect(400);
  });

  it('is idempotent for the same version', async () => {
    const s = await signIn(t);
    const body = { consents: [{ type: 'RISK', version: '2026-11-v1' }] };
    await t.http
      .post('/v1/me/consents')
      .set(...bearer(s))
      .send(body)
      .expect(200);
    await t.http
      .post('/v1/me/consents')
      .set(...bearer(s))
      .send(body)
      .expect(200);
    expect(await t.prisma.consent.count({ where: { userId: s.userId } })).toBe(1);
    expect(
      await t.prisma.auditLog.count({ where: { actorId: s.userId, action: 'CONSENT_GRANTED' } }),
    ).toBe(1);
  });

  it('a newly published version makes consent out of date', async () => {
    const s = await signIn(t);
    await t.http
      .post('/v1/me/consents')
      .set(...bearer(s))
      .send({ consents: [{ type: 'TERMS', version: '2026-11-v1' }] })
      .expect(200);
    const v2 = await createTestApp({ TERMS_VERSION: '2027-01-v2' });
    try {
      const me = await v2.http
        .get('/v1/me')
        .set(...bearer(s))
        .expect(200);
      expect(me.body.consents[0]).toMatchObject({
        type: 'TERMS',
        acceptedVersion: '2026-11-v1',
        currentVersion: '2027-01-v2',
        upToDate: false,
      });
    } finally {
      await v2.close();
    }
  });
});
