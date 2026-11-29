import { describe, expect, it } from 'vitest';
import { isWeakPin } from './auth/pin-policy.js';
import { normalisePhone } from './auth/phone.js';
import { durationToSeconds } from './common/duration.js';
import { FieldCrypto, masterKeyFrom } from './infra/field-crypto.service.js';

describe('FieldCrypto', () => {
  const c = new FieldCrypto(masterKeyFrom('dev-placeholder'));

  it('round-trips and uses a fresh IV each time', () => {
    const a = c.encrypt('+263771234567');
    const b = c.encrypt('+263771234567');
    expect(a).not.toBe(b);
    expect(a.startsWith('enc:v1:')).toBe(true);
    expect(c.decrypt(a)).toBe('+263771234567');
  });

  it('detects tampering', () => {
    const v = c.encrypt('secret');
    const raw = Buffer.from(v.slice(7), 'base64url');
    raw[raw.length - 1] = (raw[raw.length - 1] as number) ^ 1;
    expect(() => c.decrypt(`enc:v1:${raw.toString('base64url')}`)).toThrow();
    expect(() => c.decrypt('plain')).toThrow('not an encrypted value');
  });

  it('hashes deterministically, separated by purpose and key', () => {
    expect(c.hash('x', 'phone')).toBe(c.hash('x', 'phone'));
    expect(c.hash('x', 'phone')).not.toBe(c.hash('x', 'id'));
    expect(new FieldCrypto(masterKeyFrom('other')).hash('x', 'phone')).not.toBe(
      c.hash('x', 'phone'),
    );
  });

  it('uses a real 32-byte base64 key as-is', () => {
    const key = Buffer.alloc(32, 7);
    expect(masterKeyFrom(key.toString('base64')).equals(key)).toBe(true);
    expect(masterKeyFrom('short')).toHaveLength(32);
  });
});

describe('isWeakPin', () => {
  it.each(['1111', '000000', '1234', '3456', '123456', '9876', '654321'])('%s is weak', (p) =>
    expect(isWeakPin(p)).toBe(true),
  );
  it.each(['4821', '7392', '1357', '102938', '1243'])('%s is acceptable', (p) =>
    expect(isWeakPin(p)).toBe(false),
  );
});

describe('normalisePhone', () => {
  it('normalises Zimbabwean numbers to E.164', () => {
    expect(normalisePhone('077 123 4567', 'ZW')).toBe('+263771234567');
    expect(normalisePhone('+263 77 123 4567', 'ZW')).toBe('+263771234567');
  });
  it('rejects invalid numbers', () => {
    expect(() => normalisePhone('12345', 'ZW')).toThrow();
  });
});

describe('durationToSeconds', () => {
  it('parses units', () => {
    expect(durationToSeconds('90s')).toBe(90);
    expect(durationToSeconds('15m')).toBe(900);
    expect(durationToSeconds('12h')).toBe(43_200);
    expect(durationToSeconds('30d')).toBe(2_592_000);
    expect(() => durationToSeconds('soon')).toThrow();
  });
});
