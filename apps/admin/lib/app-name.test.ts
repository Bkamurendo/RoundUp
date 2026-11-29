import { describe, expect, it } from 'vitest';
import { appName } from './app-name';

describe('appName', () => {
  it('uses APP_NAME when set', () => expect(appName({ APP_NAME: 'Acme' })).toBe('Acme'));
  it('falls back to a neutral name', () => expect(appName({})).toBe('Round-up platform'));
});
