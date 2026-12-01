'use client';

import { useActionState } from 'react';
import { reveal } from '../lib/actions';

/**
 * Unmask / export personal data. A reason is required and audited by the API; the result is shown
 * in this component only (never stored in the URL or page cache).
 */
export function RevealForm({ path, label }: { path: string; label: string }) {
  const [state, action, pending] = useActionState(reveal, null);
  return (
    <div className="reveal">
      <form action={action} className="inline-form">
        <input type="hidden" name="_path" value={path} />
        <input
          name="reason"
          required
          minLength={10}
          maxLength={500}
          placeholder="Reason (audited)"
          className="reason"
        />
        <button type="submit" disabled={pending}>
          {label}
        </button>
      </form>
      {state?.error ? <p className="notice error">{state.error}</p> : null}
      {state?.data ? <pre className="revealed">{JSON.stringify(state.data, null, 2)}</pre> : null}
    </div>
  );
}
