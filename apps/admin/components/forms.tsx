import type { ReactNode } from 'react';
import { post } from '../lib/actions';

/** A server-action form posting to an admin API path, then returning to `back`. */
export function ActionForm(props: {
  path: string;
  back: string;
  done: string;
  children: ReactNode;
  submit: string;
  danger?: boolean;
}) {
  return (
    <form action={post} className="inline-form">
      <input type="hidden" name="_path" value={props.path} />
      <input type="hidden" name="_back" value={props.back} />
      <input type="hidden" name="_done" value={props.done} />
      {props.children}
      <button type="submit" className={props.danger ? 'danger' : undefined}>
        {props.submit}
      </button>
    </form>
  );
}

/** Reason field (the API requires ≥ 10 characters for audited actions). */
export function Reason({
  placeholder = 'Reason (recorded in the audit log)',
}: {
  placeholder?: string;
}) {
  return (
    <input
      name="reason"
      required
      minLength={10}
      maxLength={500}
      placeholder={placeholder}
      className="reason"
    />
  );
}

export function Notice({ ok, error }: { ok?: string | undefined; error?: string | undefined }) {
  if (error)
    return (
      <p className="notice error" role="alert">
        {error}
      </p>
    );
  if (ok)
    return (
      <p className="notice ok" role="status">
        {ok}
      </p>
    );
  return null;
}

export const one = (v: string | string[] | undefined): string | undefined =>
  Array.isArray(v) ? v[0] : v;
