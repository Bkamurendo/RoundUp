import { describe, expect, it } from 'vitest';
import { consentsSchema, otpVerifySchema, pinSchema } from './api.js';
import { redact } from './redact.js';

describe('redact', () => {
  it('removes secrets and masks personal data, deeply', () => {
    expect(
      redact({
        pin: '1234',
        otpCode: '123456',
        refreshToken: 'abc',
        phone: '+263771234567',
        idNumber: '63-123456A78',
        nested: [{ accessToken: 'x', amountCents: 355n, at: new Date('2026-01-01T00:00:00Z') }],
        name: 'kept',
        idempotencyKey: 'sweep:b1:u1',
        accountCode: 'PENDING_ROUNDUPS',
        code: '000000',
      }),
    ).toEqual({
      pin: '[redacted]',
      otpCode: '[redacted]',
      refreshToken: '[redacted]',
      phone: '*********567',
      idNumber: '[redacted]',
      nested: [{ accessToken: '[redacted]', amountCents: '355', at: '2026-01-01T00:00:00.000Z' }],
      name: 'kept',
      idempotencyKey: 'sweep:b1:u1',
      accountCode: 'PENDING_ROUNDUPS',
      code: '[redacted]',
    });
  });

  it('passes primitives through and bounds depth', () => {
    expect(redact(5)).toBe(5);
    expect(redact(null)).toBeNull();
    let deep: Record<string, unknown> = {};
    const root = deep;
    for (let i = 0; i < 12; i++) deep = (deep.next = {}) as Record<string, unknown>;
    expect(JSON.stringify(redact(root))).toContain('[depth]');
  });
});

describe('API schemas', () => {
  it('accepts valid bodies', () => {
    expect(pinSchema.safeParse({ pin: '4821' }).success).toBe(true);
    expect(
      otpVerifySchema.safeParse({ phone: '0771234567', code: '123456', deviceId: 'device-abc-1' })
        .success,
    ).toBe(true);
    expect(consentsSchema.safeParse({ consents: [{ type: 'TERMS', version: 'v1' }] }).success).toBe(
      true,
    );
  });
  it('rejects invalid bodies', () => {
    expect(pinSchema.safeParse({ pin: '12' }).success).toBe(false);
    expect(pinSchema.safeParse({ pin: '1234567' }).success).toBe(false);
    expect(pinSchema.safeParse({ pin: 'abcd' }).success).toBe(false);
    expect(
      otpVerifySchema.safeParse({ phone: '0771234567', code: '12345', deviceId: 'device-abc-1' })
        .success,
    ).toBe(false);
    expect(
      consentsSchema.safeParse({ consents: [{ type: 'DEBIT_MANDATE', version: 'v1' }] }).success,
    ).toBe(false);
    expect(consentsSchema.safeParse({ consents: [] }).success).toBe(false);
  });
});

describe('M4 schemas and masks', async () => {
  const { kycSubmitSchema, normaliseIdNumber, sourceStartSchema } = await import('./api.js');
  const { maskName, maskAccount } = await import('./mask.js');

  it('validates KYC submissions; documents come as a pair', () => {
    const base = { fullName: 'Tendai Moyo', dob: '1990-04-12', idNumber: '63-123456A78' };
    expect(kycSubmitSchema.safeParse(base).success).toBe(true);
    expect(kycSubmitSchema.safeParse({ ...base, idNumber: '63 1234567 K 01' }).success).toBe(true);
    expect(kycSubmitSchema.safeParse({ ...base, idNumber: 'ABC' }).success).toBe(false);
    expect(
      kycSubmitSchema.safeParse({
        ...base,
        idImageUploadId: '6f1c1e0a-6c7a-4f43-9b7e-1b2c3d4e5f60',
      }).success,
    ).toBe(false);
  });

  it('normalises ID numbers and masks names/accounts', () => {
    expect(normaliseIdNumber('63-123456 a-78')).toBe('63123456A78');
    expect(maskName('Tendai  Moyo')).toBe('T***** M***');
    expect(maskName(null)).toBeNull();
    expect(maskAccount('0771234567')).toBe('******4567');
    expect(maskAccount('123')).toBe('****');
    expect(
      sourceStartSchema.safeParse({ provider: 'mock', type: 'WALLET', account: '0771234567' })
        .success,
    ).toBe(true);
    expect(
      sourceStartSchema.safeParse({ provider: 'Mock!', type: 'WALLET', account: '0771234567' })
        .success,
    ).toBe(false);
  });
});
