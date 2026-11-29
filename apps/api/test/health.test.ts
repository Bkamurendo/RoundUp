import { afterAll, beforeAll, describe, it } from 'vitest';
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
});
