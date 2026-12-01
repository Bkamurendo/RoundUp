'use server';

import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { ApiCallError, apiPost, apiUrl, SESSION_COOKIE } from './api';

const str = (fd: FormData, k: string) => String(fd.get(k) ?? '').trim();

/** Sign in: email + personal token + authenticator code → httpOnly session cookie. */
export async function signIn(
  _prev: { error?: string } | null,
  fd: FormData,
): Promise<{ error?: string }> {
  const res = await fetch(`${apiUrl()}/admin/v1/auth/session`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      email: str(fd, 'email'),
      token: str(fd, 'token'),
      code: str(fd, 'code'),
    }),
    cache: 'no-store',
  });
  const body = (await res.json().catch(() => ({}))) as {
    session?: string;
    expiresIn?: number;
    error?: { message?: string };
  };
  if (!res.ok || !body.session) return { error: body.error?.message ?? 'Sign-in failed' };
  (await cookies()).set(SESSION_COOKIE, body.session, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'strict',
    path: '/',
    maxAge: body.expiresIn ?? 8 * 3600,
  });
  redirect('/');
}

export async function signOut(): Promise<void> {
  (await cookies()).delete(SESSION_COOKIE);
  redirect('/login');
}

/**
 * Generic POST for forms: `path` and `back` come from hidden inputs; every other field is sent
 * as the JSON body. Redirects back with ?ok= or ?error= so the page shows the outcome.
 */
export async function post(fd: FormData): Promise<void> {
  const path = str(fd, '_path');
  const back = str(fd, '_back') || '/';
  if (!path.startsWith('/admin/v1/')) throw new Error('invalid action path');
  const body: Record<string, unknown> = {};
  for (const [k, v] of fd.entries()) {
    if (k.startsWith('_') || k.startsWith('$')) continue;
    const s = String(v).trim();
    if (s !== '') body[k] = s;
  }
  let outcome: string;
  try {
    await apiPost(path, body);
    outcome = `ok=${encodeURIComponent(str(fd, '_done') || 'Done')}`;
  } catch (err) {
    if (err instanceof ApiCallError)
      outcome = `error=${encodeURIComponent(`${err.code}: ${err.message}`)}`;
    else throw err;
  }
  revalidatePath(back.split('?')[0] ?? '/');
  redirect(`${back}${back.includes('?') ? '&' : '?'}${outcome}`);
}

/** Unmask/export: the result is returned to the client component once, never put in a URL. */
export async function reveal(
  _prev: unknown,
  fd: FormData,
): Promise<{ data?: unknown; error?: string }> {
  const path = str(fd, '_path');
  if (!path.startsWith('/admin/v1/')) return { error: 'invalid action' };
  try {
    return { data: await apiPost(path, { reason: str(fd, 'reason') }) };
  } catch (err) {
    if (err instanceof ApiCallError) return { error: `${err.code}: ${err.message}` };
    throw err;
  }
}
