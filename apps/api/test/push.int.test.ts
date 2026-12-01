import { MOCK_UNREGISTERED_PUSH_TOKEN } from '@roundup/adapters';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  acceptConsents,
  bearer,
  createStack,
  type Session,
  signIn,
  type Stack,
  testIdNumber,
  waitFor,
} from './helpers.js';

let t: Stack;
beforeAll(async () => {
  t = await createStack();
});
afterAll(() => t.close());

const token = () => `ExponentPushToken[${Math.random().toString(36).slice(2, 14)}]`;
const setToken = (s: Session, value: string) =>
  t.http
    .put('/v1/me/push-token')
    .set(...bearer(s))
    .send({ token: value });
const deviceOf = (s: Session) =>
  t.prisma.device.findFirstOrThrow({ where: { userId: s.userId, deviceKey: s.deviceId } });

/** Submit tier 1 KYC and wait until the result has been applied (sends KYC_RESULT). */
async function verify(s: Session) {
  await t.http
    .post('/v1/kyc')
    .set(...bearer(s))
    .send({ fullName: 'Tendai Moyo', dob: '1990-04-12', idNumber: testIdNumber('1') })
    .expect(202);
  await waitFor(
    async () =>
      (await t.prisma.notification.count({
        where: { userId: s.userId, template: 'KYC_RESULT' },
      })) > 0,
  );
}

describe('push notifications', () => {
  it('stores the token encrypted against the signed-in device; validates input', async () => {
    const s = await signIn(t);
    const value = token();
    await setToken(s, value).expect(204);
    const d = await deviceOf(s);
    expect(d.pushTokenEnc?.startsWith('enc:v1:')).toBe(true);
    expect(JSON.stringify(d)).not.toContain(value);
    await setToken(s, 'has spaces in it').expect(400);
    await t.http.put('/v1/me/push-token').send({ token: value }).expect(401);

    await t.http
      .delete('/v1/me/push-token')
      .set(...bearer(s))
      .expect(204);
    expect((await deviceOf(s)).pushTokenEnc).toBeNull();
  });

  it('informational messages go by push (no amounts on the lock screen), not SMS', async () => {
    const s = await signIn(t);
    await acceptConsents(t, s);
    const value = token();
    await setToken(s, value).expect(204);
    await verify(s);

    const push = t.sms.pushes.find((p) => p.token === value);
    expect(push).toMatchObject({ title: "You're verified" });
    expect(push!.body).not.toMatch(/US\$|\d/);
    expect(t.sms.lastTo(s.phone.e164, 'KYC_RESULT')).toBeUndefined();
    expect(
      await t.prisma.notification.findFirst({
        where: { userId: s.userId, template: 'KYC_RESULT' },
      }),
    ).toMatchObject({ channel: 'PUSH', status: 'SENT' });
  });

  it('security messages always go by SMS, even with a push token', async () => {
    const s = await signIn(t);
    await setToken(s, token()).expect(204);
    t.sms.clear();
    await signIn(t, s.phone); // a new device for the same phone
    expect(t.sms.lastTo(s.phone.e164, 'NEW_DEVICE_LOGIN')).toBeDefined();
    expect(t.sms.pushes).toHaveLength(0);
  });

  it('a token the push service no longer accepts is dropped and SMS is used instead', async () => {
    const s = await signIn(t);
    await acceptConsents(t, s);
    await setToken(s, MOCK_UNREGISTERED_PUSH_TOKEN).expect(204);
    await verify(s);
    expect(t.sms.lastTo(s.phone.e164, 'KYC_RESULT')).toBeDefined();
    expect((await deviceOf(s)).pushTokenEnc).toBeNull();
  });

  it('a token moves with the phone: another account signing in takes it over', async () => {
    const a = await signIn(t);
    const b = await signIn(t);
    const shared = token();
    await setToken(a, shared).expect(204);
    await setToken(b, shared).expect(204);
    expect((await deviceOf(a)).pushTokenEnc).toBeNull();
    expect((await deviceOf(b)).pushTokenEnc).not.toBeNull();
  });
});
