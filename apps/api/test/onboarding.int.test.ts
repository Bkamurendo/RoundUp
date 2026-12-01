import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  bearer,
  createTestApp,
  newDeviceId,
  randomPhone,
  requestOtp,
  signIn,
  type TestApp,
} from './helpers.js';

const CURRENT = '2026-11-v1';

describe('M2 acceptance: sign up via OTP, set PIN, accept consents — audited', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(() => t.close());

  it('completes onboarding end to end', async () => {
    // 1. Sign up with phone + OTP
    const s = await signIn(t);
    expect(s.isNew).toBe(true);
    expect(s.accessToken).toBeTruthy();
    expect(s.refreshToken).toHaveLength(43);

    let me = await t.http
      .get('/v1/me')
      .set(...bearer(s))
      .expect(200);
    expect(me.body).toMatchObject({
      id: s.userId,
      phoneMasked: `*********${s.phone.e164.slice(-3)}`,
      status: 'ACTIVE',
      kycTier: 0,
      hasPin: false,
      requiredConsentsAccepted: false,
      limits: { monthlyInvestmentLimitCents: 0, monthlyInvestmentLimitDisplay: 'US$0.00' },
    });

    // 2. Set PIN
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
    expect(pin.body).toMatchObject({ expiresIn: 300 });
    expect(pin.body.pinToken).toBeTruthy();

    // 3. Accept consents (terms, risk disclosure, data)
    const consents = await t.http
      .post('/v1/me/consents')
      .set(...bearer(s))
      .send({
        consents: [
          { type: 'TERMS', version: CURRENT },
          { type: 'RISK', version: CURRENT },
          { type: 'DATA', version: CURRENT },
        ],
      })
      .expect(200);
    expect(consents.body.consents.every((c: { upToDate: boolean }) => c.upToDate)).toBe(true);

    me = await t.http
      .get('/v1/me')
      .set(...bearer(s))
      .expect(200);
    expect(me.body).toMatchObject({ hasPin: true, requiredConsentsAccepted: true });
    expect(me.body.consents[0]).toMatchObject({ type: 'TERMS', acceptedVersion: CURRENT });
    expect(me.body.consents[0].acceptedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);

    // 4. Every step is in the append-only audit log, without secrets
    const audit = await t.prisma.auditLog.findMany({
      where: { actorId: s.userId },
      orderBy: { id: 'asc' },
    });
    expect(audit.map((a) => a.action)).toEqual([
      'USER_SIGNED_UP',
      'PIN_SET',
      'CONSENT_GRANTED',
      'CONSENT_GRANTED',
      'CONSENT_GRANTED',
    ]);
    const auditText = JSON.stringify(audit, (_k, v) => (typeof v === 'bigint' ? v.toString() : v));
    expect(auditText).not.toContain('4821');
    expect(auditText).not.toContain(s.phone.e164);
    expect(auditText).not.toContain(s.phone.local);

    // Consents stored with version + timestamp
    const rows = await t.prisma.consent.findMany({ where: { userId: s.userId } });
    expect(rows).toHaveLength(3);
    expect(rows.every((r) => r.version === CURRENT && r.grantedAt instanceof Date)).toBe(true);

    // Default round-up settings created with sign-up
    const settings = await t.prisma.roundUpSettings.findUniqueOrThrow({
      where: { userId: s.userId },
    });
    expect(settings).toMatchObject({
      multiplier: 1,
      weeklyCapCents: 2000n,
      topupCents: 0n,
      paused: false,
    });
  });

  it('encrypts the phone number at rest and stores only a lookup hash', async () => {
    const s = await signIn(t);
    const user = await t.prisma.user.findUniqueOrThrow({ where: { id: s.userId } });
    expect(user.phoneEnc.startsWith('enc:v1:')).toBe(true);
    expect(user.phoneEnc).not.toContain(s.phone.e164.slice(4));
    expect(user.phoneHash).toMatch(/^[0-9a-f]{64}$/);
    expect(user.pinHash).toBeNull();
  });

  it('records the OTP notification without its code', async () => {
    const phone = randomPhone();
    const since = new Date();
    const code = await requestOtp(t, phone);
    // Other test files share the database and send OTPs too: check every recent OTP record.
    const rows = await t.prisma.notification.findMany({
      where: { template: 'OTP', createdAt: { gte: since } },
    });
    expect(rows).toContainEqual(expect.objectContaining({ channel: 'SMS', status: 'SENT' }));
    expect(JSON.stringify(rows)).not.toContain(code);
  });

  it('signs an existing user back in, alerting only on a new device', async () => {
    const first = await signIn(t);
    t.sms.clear();

    const sameDevice = await signIn(t, first.phone, first.deviceId);
    expect(sameDevice).toMatchObject({ userId: first.userId, isNew: false });
    expect(t.sms.lastTo(first.phone.e164, 'NEW_DEVICE_LOGIN')).toBeUndefined();

    const otherDevice = await signIn(t, first.phone, newDeviceId());
    expect(otherDevice.userId).toBe(first.userId);
    expect(t.sms.lastTo(first.phone.e164, 'NEW_DEVICE_LOGIN')).toBeDefined();

    const actions = await t.prisma.auditLog.findMany({
      where: { actorId: first.userId },
      select: { action: true },
    });
    expect(actions.map((a) => a.action)).toEqual([
      'USER_SIGNED_UP',
      'USER_SIGNED_IN',
      'USER_SIGNED_IN',
    ]);
  });

  it('accepts local and international phone formats as the same user', async () => {
    const phone = randomPhone();
    const a = await signIn(t, phone);
    const b = await signIn(t, { local: phone.e164, e164: phone.e164 });
    expect(b.userId).toBe(a.userId);
  });
});
