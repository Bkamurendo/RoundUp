import Link from 'next/link';
import { apiGet } from '../../../lib/api';
import { one } from '../../../components/forms';

interface W {
  id: string;
  userId: string;
  status: string;
  requestedDisplay: string;
  payoutDisplay: string | null;
  units: string | null;
  failureReason: string | null;
  needsOpsAction: boolean;
  createdAt: string;
  fundOrder: { status: string; partnerRef: string | null } | null;
}
const STATUSES = ['FAILED', 'REQUESTED', 'ORDER_SUBMITTED', 'UNITS_REDEEMED', 'PAID'];

export default async function WithdrawalsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const status = STATUSES.includes(one((await searchParams).status) ?? '')
    ? one((await searchParams).status)!
    : 'FAILED';
  const { withdrawals } = await apiGet<{ withdrawals: W[] }>(
    `/admin/v1/withdrawals?status=${status}`,
  );
  return (
    <>
      <h1>Withdrawals</h1>
      <p>
        {STATUSES.map((s) => (
          <Link
            key={s}
            href={`/withdrawals?status=${s}`}
            className={s === status ? 'tab active' : 'tab'}
          >
            {s}
          </Link>
        ))}
      </p>
      <p className="muted">
        “Needs ops” = units were redeemed but the payout failed: the fund owes the customer this
        amount.
      </p>
      <table>
        <thead>
          <tr>
            <th>Date</th>
            <th>User</th>
            <th>Requested</th>
            <th>Payout</th>
            <th>Units</th>
            <th>Status</th>
            <th>Failure</th>
            <th>Fund order</th>
          </tr>
        </thead>
        <tbody>
          {withdrawals.map((w) => (
            <tr key={w.id} className={w.needsOpsAction ? 'overdue' : undefined}>
              <td>{w.createdAt.slice(0, 10)}</td>
              <td>
                <Link href={`/users/${w.userId}`}>{w.userId.slice(0, 8)}…</Link>
              </td>
              <td>{w.requestedDisplay}</td>
              <td>{w.payoutDisplay ?? '—'}</td>
              <td>{w.units}</td>
              <td>
                <span className={`badge ${w.status}`}>{w.status}</span>
                {w.needsOpsAction ? <span className="badge FAILED">NEEDS OPS</span> : null}
              </td>
              <td>{w.failureReason}</td>
              <td>{w.fundOrder ? `${w.fundOrder.status} ${w.fundOrder.partnerRef ?? ''}` : '—'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}
