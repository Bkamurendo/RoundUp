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
