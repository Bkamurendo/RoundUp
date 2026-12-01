import 'server-only';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';

/** httpOnly cookie holding the admin session JWT (issued after token + authenticator sign-in). */
export const SESSION_COOKIE = 'rup_admin_session';

export const apiUrl = (): string =>
  (process.env.ADMIN_API_URL ?? 'http://localhost:4000').replace(/\/$/, '');

export class ApiCallError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

async function call<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
  const session = (await cookies()).get(SESSION_COOKIE)?.value;
  if (!session) redirect('/login');
  const res = await fetch(`${apiUrl()}${path}`, {
    method,
    cache: 'no-store',
    headers: {
      authorization: `Bearer ${session}`,
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  if (res.status === 401) redirect('/login?expired=1');
  const json = (await res.json().catch(() => ({}))) as {
    error?: { code?: string; message?: string };
  };
  if (!res.ok) {
    throw new ApiCallError(
      res.status,
      json.error?.code ?? 'ERROR',
      json.error?.message ?? res.statusText,
    );
  }
  return json as T;
}

export const apiGet = <T>(path: string) => call<T>('GET', path);
export const apiPost = <T>(path: string, body: unknown = {}) => call<T>('POST', path, body);

export interface Me {
  id: string;
  email: string;
  name: string;
  role: 'OPS' | 'COMPLIANCE' | 'ADMIN' | 'READ_ONLY';
}

/** Mirrors the API's role checks so the console only offers actions the role may take. */
export const can = {
  decideKyc: (r: Me['role']) => r === 'OPS' || r === 'COMPLIANCE' || r === 'ADMIN',
  unmask: (r: Me['role']) => r === 'OPS' || r === 'COMPLIANCE' || r === 'ADMIN',
  opsAction: (r: Me['role']) => r === 'OPS' || r === 'ADMIN',
  resolveBreak: (r: Me['role']) => r === 'OPS' || r === 'COMPLIANCE' || r === 'ADMIN',
  aml: (r: Me['role']) => r === 'COMPLIANCE' || r === 'ADMIN',
  viewAml: (r: Me['role']) => r !== 'OPS',
  audit: (r: Me['role']) => r === 'OPS' || r === 'COMPLIANCE' || r === 'ADMIN',
};
