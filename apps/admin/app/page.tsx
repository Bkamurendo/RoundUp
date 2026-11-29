import { appName } from '../lib/app-name';

export const dynamic = 'force-dynamic';

export default function Home() {
  return (
    <main>
      <h1>{appName()} — Ops console</h1>
      <p>Internal use only. Users, KYC, batches, reconciliation and audit arrive in M8.</p>
    </main>
  );
}
