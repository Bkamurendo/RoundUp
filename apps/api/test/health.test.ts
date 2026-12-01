import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from './helpers.js';

describe('GET /v1/health', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(() => t.close());

  it('reports ok with the configured app name', async () => {
    await t.http.get('/v1/health').expect(200).expect({ status: 'ok', app: 'TestApp' });
  });

  it('sends security headers and no framework banner', async () => {
    const res = await t.http.get('/v1/health').expect(200);
    expect(res.headers).toMatchObject({
      'x-content-type-options': 'nosniff',
      'x-frame-options': 'DENY',
      'referrer-policy': 'no-referrer',
      'content-security-policy': "default-src 'none'; frame-ancestors 'none'",
      'cache-control': 'no-store',
    });
    expect(res.headers['x-powered-by']).toBeUndefined();
    expect(res.headers['strict-transport-security']).toBeUndefined(); // test env: no TLS
  });

  it('applies the headers to errors too', async () => {
    const res = await t.http.get('/v1/nope').expect(404);
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.body).not.toHaveProperty('stack');
  });
});
