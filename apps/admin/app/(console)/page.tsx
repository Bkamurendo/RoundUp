import Link from 'next/link';
import { apiGet } from '../../lib/api';

interface Overview {
  kycQueue: number;
  amlOpen: number;
  breaksOpen: number;
  ticketsOpen: number;
  ticketsOverdue: number;
  withdrawalsNeedingOps: number;
  recentBatches: { id: string; weekKey: string; status: string }[];
}

export default async function OverviewPage() {
  const o = await apiGet<Overview>('/admin/v1/overview');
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
  ];
  return (
    <>
      <h1>Overview</h1>
      <div className="tiles">
        {tiles.map(([label, n, href, alert]) => (
          <Link key={label} href={href} className={`tile${alert ? ' alert' : ''}`}>
            <span className="n">{n}</span>
            <span>{label}</span>
          </Link>
        ))}
      </div>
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
