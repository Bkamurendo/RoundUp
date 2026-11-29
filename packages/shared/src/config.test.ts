import { describe, expect, it } from 'vitest';
import { ConfigError, loadConfig } from './config.js';

const base = {
  APP_NAME: 'TestApp',
  DATABASE_URL: 'postgresql://u:p@localhost:5432/db',
  REDIS_URL: 'redis://localhost:6379',
  JWT_ACCESS_SECRET: 'change-me-access',
  JWT_REFRESH_SECRET: 'change-me-refresh',
  DATA_ENCRYPTION_KEY: 'change-me-key',
  WEBHOOK_SHARED_SECRET: 'change-me-hook',
};

describe('loadConfig', () => {
  it('applies defaults', () => {
    const c = loadConfig(base);
    expect(c.APP_NAME).toBe('TestApp');
    expect(c.MIN_SWEEP_CENTS).toBe(100);
    expect(c.ACCEPT_ZWG_TRANSACTIONS).toBe(false);
    expect(c.TZ_BUSINESS).toBe('Africa/Harare');
  });

  it('coerces numbers and booleans', () => {
    const c = loadConfig({ ...base, MAX_MULTIPLIER: '3', ACCEPT_ZWG_TRANSACTIONS: 'true' });
    expect(c.MAX_MULTIPLIER).toBe(3);
    expect(c.ACCEPT_ZWG_TRANSACTIONS).toBe(true);
  });

  it('requires APP_NAME (brand is never hard-coded)', () => {
    const { APP_NAME: _omit, ...rest } = base;
    expect(() => loadConfig(rest)).toThrow(ConfigError);
  });

  it('rejects placeholder secrets in production without echoing values', () => {
    try {
      loadConfig({ ...base, NODE_ENV: 'production' });
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(ConfigError);
      const msg = (e as Error).message;
      expect(msg).toContain('JWT_ACCESS_SECRET');
      expect(msg).not.toContain('change-me-access');
    }
  });
});
