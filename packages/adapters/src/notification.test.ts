import { describe, expect, it } from 'vitest';
import { MockNotificationAdapter } from './notification.js';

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
