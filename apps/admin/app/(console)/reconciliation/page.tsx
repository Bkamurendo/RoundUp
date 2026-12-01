import Link from 'next/link';
import { apiGet, can, type Me } from '../../../lib/api';
import { ActionForm, Notice, one, Reason } from '../../../components/forms';

interface Report {
  id: string;
  date: string;
  scope: string;
  runs: number;
  summary: Record<string, number>;
  updatedAt: string;
}
interface OpenBreak {
  id: string;
  kind: string;
  partnerRef: string | null;
  date: string;
  scope: string;
  reportId: string;
  expected: unknown;
  actual: unknown;
}

const businessToday = () =>
  new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Harare',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());

export default async function ReconciliationPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const sp = await searchParams;
  const [data, me] = await Promise.all([
    apiGet<{ reports: Report[]; openBreaks: OpenBreak[] }>('/admin/v1/reconciliation'),
    apiGet<Me>('/admin/v1/me'),
  ]);
  return (
    <>
      <h1>Reconciliation</h1>
      <Notice ok={one(sp.ok)} error={one(sp.error)} />
      {can.opsAction(me.role) ? (
        <ActionForm
          path="/admin/v1/reconciliation/run"
          back="/reconciliation"
          done="Reconciliation finished"
          submit="Run reconciliation"
        >
          <label>
            Business date <input type="date" name="date" defaultValue={businessToday()} required />
          </label>
        </ActionForm>
      ) : null}

      <h2>Open breaks ({data.openBreaks.length})</h2>
      {data.openBreaks.length === 0 ? (
        <p className="muted">No open breaks.</p>
      ) : (
        <table className="breaks">
          <thead>
            <tr>
              <th>Kind</th>
              <th>Date</th>
              <th>Partner ref</th>
              <th>Ours</th>
              <th>Partner</th>
              <th>Resolve</th>
            </tr>
          </thead>
          <tbody>
            {data.openBreaks.map((b) => (
              <tr key={b.id} data-break-kind={b.kind}>
                <td>
                  <strong>{b.kind}</strong>
                  <br />
                  <span className="muted">{b.scope}</span>
                </td>
                <td>
                  <Link href={`/reconciliation/${b.reportId}`}>{b.date}</Link>
                </td>
                <td>
                  <code>{b.partnerRef ?? '—'}</code>
                </td>
                <td>
                  <code>{JSON.stringify(b.expected ?? null)}</code>
                </td>
                <td>
                  <code>{JSON.stringify(b.actual ?? null)}</code>
                </td>
                <td>
                  {can.resolveBreak(me.role) ? (
                    <ActionForm
                      path={`/admin/v1/reconciliation/breaks/${b.id}/resolve`}
                      back="/reconciliation"
                      done="Break resolved"
                      submit="Resolve"
                    >
                      <Reason />
                    </ActionForm>
                  ) : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      <h2>Reports</h2>
      <table>
        <thead>
          <tr>
            <th>Date</th>
            <th>Scope</th>
            <th>Runs</th>
            <th>Summary</th>
          </tr>
        </thead>
        <tbody>
          {data.reports.map((r) => (
            <tr key={r.id}>
              <td>
                <Link href={`/reconciliation/${r.id}`}>{r.date}</Link>
              </td>
              <td>{r.scope}</td>
              <td>{r.runs}</td>
              <td className="muted">
                {Object.entries(r.summary)
                  .map(([k, v]) => `${k}: ${v}`)
                  .join(' · ')}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}
