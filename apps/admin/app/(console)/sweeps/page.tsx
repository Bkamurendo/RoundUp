import Link from 'next/link';
import { apiGet, can, type Me } from '../../../lib/api';
import { ActionForm, Notice, one } from '../../../components/forms';

interface Batch {
  id: string;
  weekKey: string;
  status: string;
  scheduledFor: string;
  totals: { users?: number; debits?: number; rolledOver?: number; instructedCents?: string };
}

export default async function SweepsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const sp = await searchParams;
  const [{ batches }, me] = await Promise.all([
    apiGet<{ batches: Batch[] }>('/admin/v1/sweeps'),
    apiGet<Me>('/admin/v1/me'),
  ]);
  return (
    <>
      <h1>Sweep batches</h1>
      <Notice ok={one(sp.ok)} error={one(sp.error)} />
      {can.opsAction(me.role) ? (
        <ActionForm
          path="/admin/v1/sweeps/run"
          back="/sweeps"
          done="This week's sweep is running"
          submit="Run / resume this week's sweep"
        >
          <span className="muted">Safe to repeat: one batch per week, one debit per user.</span>
        </ActionForm>
      ) : null}
      <table>
        <thead>
          <tr>
            <th>Week</th>
            <th>Status</th>
            <th>Scheduled</th>
            <th>Users</th>
            <th>Debits</th>
            <th>Rolled over</th>
            <th>Instructed</th>
          </tr>
        </thead>
        <tbody>
          {batches.map((b) => (
            <tr key={b.id}>
              <td>
                <Link href={`/sweeps/${b.id}`}>{b.weekKey}</Link>
              </td>
              <td>
                <span className={`badge ${b.status}`}>{b.status}</span>
              </td>
              <td>{b.scheduledFor.slice(0, 16).replace('T', ' ')}</td>
              <td>{b.totals.users ?? 0}</td>
              <td>{b.totals.debits ?? 0}</td>
              <td>{b.totals.rolledOver ?? 0}</td>
              <td>US${(Number(b.totals.instructedCents ?? 0) / 100).toFixed(2)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}
