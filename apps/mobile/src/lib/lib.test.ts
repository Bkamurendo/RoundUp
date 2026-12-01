import { describe, expect, it, vi } from 'vitest';
import { ApiClient, ApiError, NETWORK_ERROR, type TokenStore } from './api-client';
import { nextStep } from './flow';
import { parseUsd, statusLabel, usd } from './format';
import { pushPlan } from './push-plan';
import { buildReport } from './crash-report';

function memoryStore(
  init: Record<string, string> = {},
): TokenStore & { data: Record<string, string> } {
  const data = { ...init };
  return {
    data,
    get: async (k) => data[k] ?? null,
    set: async (k, v) => {
      data[k] = v;
    },
    remove: async (k) => {
      delete data[k];
    },
  };
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('ApiClient', () => {
  it('sends the access token and parses JSON', async () => {
    const fetchFn = vi.fn(async () => json(200, { ok: true }));
    const api = new ApiClient({
      baseUrl: 'http://api/',
      store: memoryStore({ 'rup.access': 'A' }),
      fetchFn,
    });
    expect(await api.get('/v1/me')).toEqual({ ok: true });
    const [url, init] = fetchFn.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('http://api/v1/me');
    expect((init.headers as Record<string, string>).authorization).toBe('Bearer A');
  });

  it('surfaces API error codes and details', async () => {
    const api = new ApiClient({
      baseUrl: 'http://api',
      store: memoryStore(),
      fetchFn: async () =>
        json(422, {
          error: { code: 'INSUFFICIENT_BALANCE', message: 'Too much', redeemableCents: 5 },
        }),
    });
    await expect(api.post('/v1/withdrawals')).rejects.toMatchObject({
      status: 422,
      code: 'INSUFFICIENT_BALANCE',
      details: { redeemableCents: 5 },
    });
  });

  it('turns network failures into a friendly error', async () => {
    const api = new ApiClient({
      baseUrl: 'http://api',
      store: memoryStore(),
      fetchFn: async () => {
        throw new TypeError('fetch failed');
      },
    });
    await expect(api.get('/v1/me')).rejects.toMatchObject({ code: NETWORK_ERROR, status: 0 });
  });

  it('refreshes once on 401 (bound to the device) and retries', async () => {
    const store = memoryStore({ 'rup.access': 'old', 'rup.refresh': 'R1', 'rup.device': 'dev-1' });
    const calls: string[] = [];
    const fetchFn = vi.fn(async (url: string, init?: RequestInit) => {
      calls.push(url);
      if (url.endsWith('/v1/auth/refresh')) {
        expect(JSON.parse(String(init?.body))).toEqual({ refreshToken: 'R1', deviceId: 'dev-1' });
        return json(200, { accessToken: 'new', refreshToken: 'R2' });
      }
      const auth = (init?.headers as Record<string, string>).authorization;
      return auth === 'Bearer new'
        ? json(200, { me: 1 })
        : json(401, { error: { code: 'TOKEN_INVALID' } });
    });
    const api = new ApiClient({
      baseUrl: 'http://api',
      store,
      fetchFn: fetchFn as unknown as typeof fetch,
    });
    const [a, b] = await Promise.all([api.get('/v1/me'), api.get('/v1/portfolio')]);
    expect(a).toEqual({ me: 1 });
    expect(b).toEqual({ me: 1 });
    expect(calls.filter((c) => c.endsWith('/refresh'))).toHaveLength(1);
    expect(store.data['rup.refresh']).toBe('R2');
  });

  it('signs out when refresh fails', async () => {
    const store = memoryStore({ 'rup.access': 'old', 'rup.refresh': 'R1', 'rup.device': 'd' });
    const onSignedOut = vi.fn();
    const api = new ApiClient({
      baseUrl: 'http://api',
      store,
      onSignedOut,
      fetchFn: async () => json(401, { error: { code: 'REFRESH_INVALID' } }),
    });
    await expect(api.get('/v1/me')).rejects.toMatchObject({ code: 'SESSION_EXPIRED' });
    expect(onSignedOut).toHaveBeenCalledOnce();
    expect(await api.isSignedIn()).toBe(false);
  });

  it('keeps a stable device id', async () => {
    const store = memoryStore();
    const api = new ApiClient({ baseUrl: 'x', store, randomId: () => 'rn-fixed' });
    expect(await api.deviceId()).toBe('rn-fixed');
    expect(await new ApiClient({ baseUrl: 'x', store }).deviceId()).toBe('rn-fixed');
    expect(new ApiError(1, 'X', 'y').name).toBe('ApiError');
  });
});

describe('nextStep (onboarding order)', () => {
  const done = { hasPin: true, requiredConsentsAccepted: true, kycTier: 1 };
  it('walks PIN → consents → KYC → link → home', () => {
    expect(nextStep({ ...done, hasPin: false }, { latestCase: null }, 0)).toBe('/onboarding/pin');
    expect(nextStep({ ...done, requiredConsentsAccepted: false }, { latestCase: null }, 0)).toBe(
      '/onboarding/consents',
    );
    expect(nextStep({ ...done, kycTier: 0 }, { latestCase: null }, 0)).toBe('/onboarding/kyc');
    expect(nextStep({ ...done, kycTier: 0 }, { latestCase: { status: 'SUBMITTED' } }, 0)).toBe(
      '/onboarding/kyc-pending',
    );
    expect(nextStep({ ...done, kycTier: 0 }, { latestCase: { status: 'NEEDS_REVIEW' } }, 0)).toBe(
      '/onboarding/kyc-pending',
    );
    expect(nextStep({ ...done, kycTier: 0 }, { latestCase: { status: 'REJECTED' } }, 0)).toBe(
      '/onboarding/kyc',
    );
    expect(nextStep(done, { latestCase: { status: 'APPROVED' } }, 0)).toBe('/onboarding/link');
    expect(nextStep(done, { latestCase: { status: 'APPROVED' } }, 1)).toBe('/(tabs)/home');
    expect(nextStep(done, { latestCase: null }, 1, 2)).toBe('/onboarding/kyc');
  });
});

describe('format', () => {
  it('formats cents', () => {
    expect(usd(355)).toBe('US$3.55');
    expect(usd(-40)).toBe('-US$0.40');
    expect(usd(123456789)).toBe('US$1,234,567.89');
  });
  it('parses typed amounts without floats', () => {
    expect(parseUsd('5')).toBe(500);
    expect(parseUsd('5.5')).toBe(550);
    expect(parseUsd('US$ 12.34')).toBe(1234);
    expect(parseUsd('$0.07')).toBe(7);
    expect(parseUsd('1.234')).toBeNull();
    expect(parseUsd('abc')).toBeNull();
  });
  it('labels statuses in plain language', () => {
    expect(statusLabel('SWEPT')).toBe('Invested');
    expect(statusLabel('ROLLED_OVER')).toBe('Carried to next week');
    expect(statusLabel('WHATEVER')).toBe('WHATEVER');
  });
});

describe('pushPlan', () => {
  const base = {
    isDevice: true,
    permission: 'undetermined' as const,
    canAskAgain: true,
    askedBefore: false,
    projectId: 'p1',
  };
  it('asks once, then registers when granted', () => {
    expect(pushPlan(base)).toEqual({ action: 'ask-permission' });
    expect(pushPlan({ ...base, askedBefore: true })).toEqual({
      action: 'skip',
      reason: 'already-asked',
    });
    expect(pushPlan({ ...base, permission: 'granted', askedBefore: true })).toEqual({
      action: 'register',
      projectId: 'p1',
    });
  });
  it('skips emulators, builds without a project id, and permanent refusals', () => {
    expect(pushPlan({ ...base, isDevice: false })).toMatchObject({ reason: 'not-a-device' });
    expect(pushPlan({ ...base, projectId: undefined })).toMatchObject({ reason: 'no-project-id' });
    expect(pushPlan({ ...base, permission: 'denied', canAskAgain: false })).toMatchObject({
      reason: 'denied',
    });
  });
});

describe('buildReport', () => {
  it('describes the error compactly with app context', () => {
    const err = new TypeError('boom');
    const r = buildReport(err, {
      fatal: true,
      appVersion: '1.2.0',
      platform: 'android',
      osVersion: 33,
      route: '/(tabs)/home',
      installId: 'rn-1',
      now: new Date('2027-01-01T00:00:00Z'),
    });
    expect(r).toMatchObject({
      message: 'TypeError: boom',
      fatal: true,
      appVersion: '1.2.0',
      platform: 'android',
      osVersion: '33',
      route: '/(tabs)/home',
      occurredAt: '2027-01-01T00:00:00.000Z',
    });
    expect(r.stack).toContain('boom');
  });
  it('accepts thrown non-errors and unknown platforms', () => {
    const r = buildReport('plain string', { fatal: false, appVersion: '1', platform: 'macos' });
    expect(r).toMatchObject({ message: 'Error: plain string', platform: 'web' });
    expect(r.message.length).toBeLessThanOrEqual(1000);
  });
});
