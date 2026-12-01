import { apiGet } from '../../../../lib/api';

interface Report {
  id: string;
  date: string;
  scope: string;
  runs: number;
  summary: Record<string, number>;
  breaks: {
    id: string;
    kind: string;
    status: string;
    partnerRef: string | null;
    expected: unknown;
    actual: unknown;
    resolution: string | null;
    resolvedAt: string | null;
  }[];
}

export default async function ReportPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const r = await apiGet<Report>(`/admin/v1/reconciliation/${id}`);
  return (
    <>
      <h1>
        {r.scope} · {r.date}
      </h1>
      <p className="muted">
        {r.runs} run(s) ·{' '}
        {Object.entries(r.summary)
          .map(([k, v]) => `${k}: ${v}`)
          .join(' · ')}
      </p>
      <table className="breaks">
        <thead>
          <tr>
            <th>Kind</th>
            <th>Status</th>
            <th>Partner ref</th>
            <th>Ours</th>
            <th>Partner</th>
            <th>Resolution</th>
          </tr>
        </thead>
        <tbody>
          {r.breaks.map((b) => (
            <tr key={b.id} data-break-kind={b.kind}>
              <td>{b.kind}</td>
              <td>
                <span className={`badge ${b.status}`}>{b.status}</span>
              </td>
              <td>
                <code>{b.partnerRef}</code>
              </td>
              <td>
                <code>{JSON.stringify(b.expected ?? null)}</code>
              </td>
              <td>
                <code>{JSON.stringify(b.actual ?? null)}</code>
              </td>
              <td>{b.resolution ? `${b.resolution} (${b.resolvedAt?.slice(0, 10)})` : ''}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}
