import { describe, expect, it } from 'vitest';
import { buildServer } from './server.js';

describe('mock-partners', () => {
  it('serves a health check', async () => {
    const app = buildServer();
    const res = await app.inject({ method: 'GET', url: '/health' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: 'ok', service: 'mock-partners' });
    await app.close();
  });
});
