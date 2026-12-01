import Link from 'next/link';
import { ActionForm, Notice, one, Reason } from '../../components/forms';
import { apiGet } from '../../lib/api';

interface Overview {
  kycQueue: number;
  amlOpen: number;
  breaksOpen: number;
  ticketsOpen: number;
  ticketsOverdue: number;
  withdrawalsNeedingOps: number;
  recentBatches: { id: string; weekKey: string; status: string }[];
  outboxFailed: number;
  webhooksFailed: number;
}

interface ActiveAlert {
  code: string;
  severity: 'critical' | 'warning';
  summary: string;
  runbook: string;
  since: string | null;
}

interface Queues {
  outbox: { pending: number; failed: number; oldestPendingAt: string | null };
  webhooks: { failed: number; waiting: number };
}

export default async function OverviewPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const sp = await searchParams;
  const [o, q, a] = await Promise.all([
    apiGet<Overview>('/admin/v1/overview'),
    apiGet<Queues>('/admin/v1/ops/queues'),
    apiGet<{ alerts: ActiveAlert[] }>('/admin/v1/ops/alerts'),
  ]);
  const deadLetters = o.outboxFailed + o.webhooksFailed;
  const tiles: [string, number, string, boolean][] = [
    ['KYC cases to review', o.kycQueue, '/kyc', o.kycQueue > 0],
    ['Open AML alerts', o.amlOpen, '/aml', o.amlOpen > 0],
    ['Open reconciliation breaks', o.breaksOpen, '/reconciliation', o.breaksOpen > 0],
    ['Open tickets', o.ticketsOpen, '/tickets', false],
    ['Tickets past acknowledgement SLA', o.ticketsOverdue, '/tickets', o.ticketsOverdue > 0],
    [
      'Payouts failed after redemption',
      o.withdrawalsNeedingOps,
      '/withdrawals',
      o.withdrawalsNeedingOps > 0,
    ],
    ['Failed partner calls and webhooks', deadLetters, '/', deadLetters > 0],
  ];
  return (
    <>
      <h1>Overview</h1>
      {a.alerts.length ? (
        <div className="alerts" data-testid="alerts">
          {a.alerts.map((al) => (
            <p key={al.code} className={`alert-line ${al.severity}`}>
              <strong>{al.severity === 'critical' ? 'Critical' : 'Warning'}:</strong> {al.summary}
              <span className="muted"> · runbook: {al.runbook}</span>
            </p>
          ))}
        </div>
      ) : (
        <p className="muted" data-testid="alerts">
          No alerts.
        </p>
      )}
      <div className="tiles">
        {tiles.map(([label, n, href, alert]) => (
          <Link key={label} href={href} className={`tile${alert ? ' alert' : ''}`}>
            <span className="n">{n}</span>
            <span>{label}</span>
          </Link>
        ))}
      </div>
      <h2>Partner queues</h2>
      <Notice ok={one(sp.ok)} error={one(sp.error)} />
      <table data-testid="queues">
        <thead>
          <tr>
            <th>Queue</th>
            <th>Waiting</th>
            <th>Failed (gave up retrying)</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Calls to partners (debits, fund orders)</td>
            <td>
              {q.outbox.pending}
              {q.outbox.oldestPendingAt
                ? ` (oldest ${new Date(q.outbox.oldestPendingAt).toLocaleString('en-GB', { timeZone: 'Africa/Harare' })})`
                : ''}
            </td>
            <td>{q.outbox.failed}</td>
          </tr>
          <tr>
            <td>Webhooks from partners</td>
            <td>{q.webhooks.waiting}</td>
            <td>{q.webhooks.failed}</td>
          </tr>
        </tbody>
      </table>
      {deadLetters > 0 ? (
        <ActionForm
          path="/admin/v1/ops/requeue"
          back="/"
          done="Failed items queued again"
          submit="Retry all failed"
        >
          <Reason placeholder="Reason, e.g. wallet outage resolved (audited)" />
        </ActionForm>
      ) : null}
      <p className="muted">Runbook: docs/RUNBOOKS.md, "Partner outage".</p>
      <h2>Recent sweep batches</h2>
      <table>
        <thead>
          <tr>
            <th>Week</th>
            <th>Status</th>
          </tr>
        </thead>
        <tbody>
          {o.recentBatches.map((b) => (
            <tr key={b.id}>
              <td>
                <Link href={`/sweeps/${b.id}`}>{b.weekKey}</Link>
              </td>
              <td>
                <span className={`badge ${b.status}`}>{b.status}</span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}
