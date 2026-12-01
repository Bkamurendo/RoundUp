/**
 * API client for the RoundUp API (docs/API.md). Pure TypeScript (no React Native imports) so it
 * can be unit-tested: storage and fetch are injected.
 *
 * - Access tokens are short-lived; on a 401 the client rotates the refresh token once (bound to
 *   this device) and retries. If refresh fails the session is cleared and `onSignedOut` fires.
 * - Every request has a timeout (slow mobile networks) and errors carry the API's error code.
 */

export interface TokenStore {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  remove(key: string): Promise<void>;
}

export interface Tokens {
  accessToken: string;
  refreshToken: string;
}

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly details: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export const NETWORK_ERROR = 'NETWORK';
const KEYS = { access: 'rup.access', refresh: 'rup.refresh', device: 'rup.device' } as const;

export interface ApiClientOptions {
  baseUrl: string;
  store: TokenStore;
  fetchFn?: typeof fetch;
  timeoutMs?: number;
  onSignedOut?: () => void;
  randomId?: () => string;
}

export function randomDeviceId(): string {
  const bytes = new Uint8Array(16);
  const c = (globalThis as { crypto?: { getRandomValues?: (a: Uint8Array) => Uint8Array } }).crypto;
  if (c?.getRandomValues) c.getRandomValues(bytes);
  else for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  return `rn-${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}`;
}

export class ApiClient {
  private readonly fetchFn: typeof fetch;
  private refreshing: Promise<boolean> | null = null;

  constructor(private readonly opts: ApiClientOptions) {
    // Late-bound so tests (and RN's polyfilled fetch) are picked up at call time.
    this.fetchFn = opts.fetchFn ?? (((input, init) => fetch(input, init)) as typeof fetch);
  }

  /** Stable per-install device id: refresh tokens are bound to it. */
  async deviceId(): Promise<string> {
    const existing = await this.opts.store.get(KEYS.device);
    if (existing) return existing;
    const id = (this.opts.randomId ?? randomDeviceId)();
    await this.opts.store.set(KEYS.device, id);
    return id;
  }

  async isSignedIn(): Promise<boolean> {
    return (await this.opts.store.get(KEYS.refresh)) !== null;
  }

  async saveTokens(t: Tokens): Promise<void> {
    await this.opts.store.set(KEYS.access, t.accessToken);
    await this.opts.store.set(KEYS.refresh, t.refreshToken);
  }

  async signOut(): Promise<void> {
    await this.opts.store.remove(KEYS.access);
    await this.opts.store.remove(KEYS.refresh);
  }

  private async raw(
    method: string,
    path: string,
    body: unknown,
    headers: Record<string, string>,
  ): Promise<Response> {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), this.opts.timeoutMs ?? 15_000);
    try {
      return await this.fetchFn(`${this.opts.baseUrl.replace(/\/$/, '')}${path}`, {
        method,
        headers: {
          accept: 'application/json',
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
          ...headers,
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: ctrl.signal,
      });
    } catch {
      throw new ApiError(0, NETWORK_ERROR, 'No connection. Check your network and try again.');
    } finally {
      clearTimeout(timer);
    }
  }

  private async parse<T>(res: Response): Promise<T> {
    const text = await res.text();
    const json = text ? (JSON.parse(text) as unknown) : undefined;
    if (!res.ok) {
      const err = (json as { error?: Record<string, unknown> } | undefined)?.error ?? {};
      const { code, message, ...details } = err as { code?: string; message?: string };
      throw new ApiError(res.status, code ?? 'ERROR', message ?? 'Something went wrong', details);
    }
    return json as T;
  }

  /** Rotate tokens once; concurrent 401s share a single refresh. */
  private refresh(): Promise<boolean> {
    if (!this.refreshing) {
      this.refreshing = (async () => {
        const refreshToken = await this.opts.store.get(KEYS.refresh);
        if (!refreshToken) return false;
        const res = await this.raw(
          'POST',
          '/v1/auth/refresh',
          { refreshToken, deviceId: await this.deviceId() },
          {},
        );
        if (!res.ok) return false;
        await this.saveTokens((await res.json()) as Tokens);
        return true;
      })().finally(() => {
        this.refreshing = null;
      });
    }
    return this.refreshing;
  }

  /** Authenticated request (public endpoints simply ignore the header). */
  async request<T>(
    method: 'GET' | 'POST' | 'PUT' | 'DELETE',
    path: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ): Promise<T> {
    const send = async () => {
      const access = await this.opts.store.get(KEYS.access);
      return this.raw(method, path, body, {
        ...(access ? { authorization: `Bearer ${access}` } : {}),
        ...headers,
      });
    };
    let res = await send();
    if (
      res.status === 401 &&
      !path.startsWith('/v1/auth/otp') &&
      (await this.opts.store.get(KEYS.refresh))
    ) {
      const ok = await this.refresh().catch(() => false);
      if (!ok) {
        await this.signOut();
        this.opts.onSignedOut?.();
        throw new ApiError(401, 'SESSION_EXPIRED', 'Please sign in again.');
      }
      res = await send();
    }
    return this.parse<T>(res);
  }

  get<T>(path: string) {
    return this.request<T>('GET', path);
  }
  post<T>(path: string, body: unknown = {}, headers?: Record<string, string>) {
    return this.request<T>('POST', path, body, headers);
  }
  put<T>(path: string, body: unknown) {
    return this.request<T>('PUT', path, body);
  }
  del<T>(path: string, headers?: Record<string, string>) {
    return this.request<T>('DELETE', path, undefined, headers);
  }
}
