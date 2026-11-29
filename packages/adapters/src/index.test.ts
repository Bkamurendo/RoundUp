import { describe, expect, it } from 'vitest';
import { ADAPTER_KINDS } from './index.js';

describe('adapters package', () => {
  it('declares the partner adapter kinds', () => {
    expect(ADAPTER_KINDS).toEqual(['wallet', 'fund', 'kyc', 'notification']);
  });
});
