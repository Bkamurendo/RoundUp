'use client';

import { useActionState } from 'react';
import { signIn } from '../../lib/actions';

export function LoginForm() {
  const [state, action, pending] = useActionState(signIn, null);
  return (
    <form action={action} className="stack">
      <label>
        Email
        <input name="email" type="email" required autoComplete="username" />
      </label>
      <label>
        Personal token
        <input name="token" type="password" required autoComplete="current-password" />
      </label>
      <label>
        Authenticator code
        <input
          name="code"
          inputMode="numeric"
          pattern="\d{6}"
          maxLength={6}
          required
          autoComplete="one-time-code"
        />
      </label>
      <button type="submit" disabled={pending}>
        Sign in
      </button>
      {state?.error ? (
        <p className="notice error" role="alert">
          {state.error}
        </p>
      ) : null}
    </form>
  );
}
