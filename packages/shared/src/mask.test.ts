import { describe, expect, it } from 'vitest';
import { maskIdNumber, maskPhone } from './mask.js';

describe('masking', () => {
  it('masks phone numbers to last 3 digits', () => {
    expect(maskPhone('+263 77 123 4567')).toBe('*********567');
    expect(maskPhone('12')).toBe('***');
  });
  it('masks ID numbers to last 2 chars', () => {
    expect(maskIdNumber('63-123456A78')).toBe('**********78');
    expect(maskIdNumber('1')).toBe('**');
  });
});

describe('scrubText', () => {
  it('removes personal data and secrets from free text', async () => {
    const { scrubText } = await import('./mask.js');
    const out = scrubText(
      'TypeError at /v1/me for tendai@example.com (+263 77 123 4567, ID 63-123456A42, acct 0771234567) ' +
        'Bearer abc.def auth=eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig key=0123456789abcdef0123456789abcdef01',
    );
    for (const secret of [
      'tendai@example.com',
      '123 4567',
      '63-123456A42',
      '0771234567',
      'abc.def',
      'eyJhbGci',
      '0123456789abcdef',
    ])
      expect(out).not.toContain(secret);
    expect(out).toContain('TypeError at /v1/me');
  });
  it('keeps ordinary stack frames readable', async () => {
    const { scrubText } = await import('./mask.js');
    const frame = 'at HomeScreen (src/app/(tabs)/home.tsx:42:13)';
    expect(scrubText(frame)).toBe(frame);
  });
});
