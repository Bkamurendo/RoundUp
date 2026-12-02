import Link from 'next/link';
import type { ReactNode } from 'react';
import { apiGet, can, type Me } from '../../lib/api';
import { signOut } from '../../lib/actions';
import { appName } from '../../lib/app-name';

export const dynamic = 'force-dynamic';

export default async function ConsoleLayout({ children }: { children: ReactNode }) {
  const me = await apiGet<Me>('/admin/v1/me');
  const nav: [string, string, boolean][] = [
    ['/', 'Overview', true],
    ['/users', 'Users', true],
    ['/kyc', 'KYC review', true],
    ['/sweeps', 'Batches', true],
    ['/reconciliation', 'Reconciliation', true],
    ['/aml', 'AML alerts', can.viewAml(me.role)],
    ['/withdrawals', 'Withdrawals', true],
    ['/tickets', 'Tickets', true],
    ['/pilot', 'Pilot metrics', true],
    ['/app-errors', 'App errors', true],
    ['/audit', 'Audit log', can.audit(me.role)],
  ];
  return (
    <div className="shell">
      <header>
        <strong>{appName()} ops</strong>
        <nav>
          {nav
            .filter(([, , show]) => show)
            .map(([href, label]) => (
              <Link key={href} href={href}>
                {label}
              </Link>
            ))}
        </nav>
        <span className="who">
          {me.name} · <span className="role">{me.role}</span>
          <form action={signOut}>
            <button type="submit" className="link">
              Sign out
            </button>
          </form>
        </span>
      </header>
      <main>{children}</main>
    </div>
  );
}
