import { appName } from '../../lib/app-name';
import { LoginForm } from './login-form';

export const dynamic = 'force-dynamic';

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const sp = await searchParams;
  return (
    <main className="login">
      <h1>{appName()} — Ops console</h1>
      <p className="muted">
        Internal use only. Sign in with your personal token and authenticator code.
      </p>
      {sp.expired ? (
        <p className="notice error">Your session ended. Please sign in again.</p>
      ) : null}
      <LoginForm />
    </main>
  );
}
