import { describe, expect, it, vi } from 'vitest';
import { ExpoPushAdapter, MockNotificationAdapter, PushTokenInvalidError } from './notification.js';

describe('MockNotificationAdapter', () => {
  it('records messages and finds the latest per recipient/template', async () => {
    const a = new MockNotificationAdapter();
    await a.sendSms('+263770000001', 'OTP', { code: '111111' });
    await a.sendSms('+263770000001', 'SECURITY_ALERT', {});
    await a.sendSms('+263770000001', 'OTP', { code: '222222' });
    expect(a.lastTo('+263770000001', 'OTP')?.vars.code).toBe('222222');
    expect(a.lastTo('+263770000001')?.template).toBe('OTP');
    expect(a.lastTo('+263770000009')).toBeUndefined();
    a.clear();
    expect(a.outbox).toHaveLength(0);
  });

  it('bounds the outbox size', async () => {
    const a = new MockNotificationAdapter(2);
    for (const n of ['1', '2', '3']) await a.sendSms(n, 'T', {});
    expect(a.outbox.map((m) => m.to)).toEqual(['2', '3']);
  });
});

describe('ExpoPushAdapter', () => {
  const reply = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

  it('sends title and body to the token, with the access token when configured', async () => {
    const fetchFn = vi.fn(async () => reply({ data: { status: 'ok', id: 'ticket-1' } }));
    const push = new ExpoPushAdapter({ accessToken: 'secret', fetchFn: fetchFn as typeof fetch });
    await push.sendPush('ExponentPushToken[x]', 'Title', 'Body');
    const [url, init] = fetchFn.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://exp.host/--/api/v2/push/send');
    expect(JSON.parse(String(init.body))).toMatchObject({
      to: 'ExponentPushToken[x]',
      title: 'Title',
      body: 'Body',
    });
    expect((init.headers as Record<string, string>).authorization).toBe('Bearer secret');
  });

  it('reports an unregistered device so the token is dropped', async () => {
    const push = new ExpoPushAdapter({
      fetchFn: (async () =>
        reply({
          data: { status: 'error', details: { error: 'DeviceNotRegistered' } },
        })) as typeof fetch,
    });
    await expect(push.sendPush('t', 'a', 'b')).rejects.toBeInstanceOf(PushTokenInvalidError);
  });

  it('other failures are ordinary errors (the caller falls back to SMS)', async () => {
    const rateLimited = new ExpoPushAdapter({
      fetchFn: (async () =>
        reply({
          data: { status: 'error', details: { error: 'MessageRateExceeded' } },
        })) as typeof fetch,
    });
    await expect(rateLimited.sendPush('t', 'a', 'b')).rejects.toThrow('MessageRateExceeded');
    const down = new ExpoPushAdapter({ fetchFn: (async () => reply({}, 503)) as typeof fetch });
    await expect(down.sendPush('t', 'a', 'b')).rejects.toThrow('HTTP 503');
  });
});
