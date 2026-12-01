import { apiGet, can, type Me } from '../../../../lib/api';
import { ActionForm, Notice, one, Reason } from '../../../../components/forms';

interface Detail {
  id: string;
  weekKey: string;
  status: string;
  debits: { status: string; count: number; amountCents: string }[];
  retryScheduled: {
    id: string;
    userId: string;
    amountCents: string;
    retryAt: string | null;
    failureReason: string | null;
  }[];
  orders: {
    id: string;
    status: string;
    amountCents: string;
    units: string | null;
    price: string | null;
    partnerRef: string | null;
  }[];
}
const usd = (c: string) => `US$${(Number(c) / 100).toFixed(2)}`;

export default async function BatchPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { id } = await params;
  const sp = await searchParams;
  const [b, me] = await Promise.all([
    apiGet<Detail>(`/admin/v1/sweeps/${id}`),
    apiGet<Me>('/admin/v1/me'),
  ]);
  const back = `/sweeps/${id}`;
  return (
    <>
      <h1>
        Batch {b.weekKey} <span className={`badge ${b.status}`}>{b.status}</span>
      </h1>
      <Notice ok={one(sp.ok)} error={one(sp.error)} />
      <h2>Debits</h2>
      <table>
        <thead>
          <tr>
            <th>Status</th>
            <th>Count</th>
            <th>Amount</th>
          </tr>
        </thead>
        <tbody>
          {b.debits.map((d) => (
            <tr key={d.status}>
              <td>{d.status}</td>
              <td>{d.count}</td>
              <td>{usd(d.amountCents)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <h2>Waiting for retry</h2>
      {b.retryScheduled.length === 0 ? (
        <p className="muted">None</p>
      ) : (
        <table>
          <thead>
            <tr>
              <th>User</th>
              <th>Amount</th>
              <th>Failure</th>
              <th>Retry at</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {b.retryScheduled.map((d) => (
              <tr key={d.id}>
                <td>
                  <a href={`/users/${d.userId}`}>{d.userId.slice(0, 8)}…</a>
                </td>
                <td>{usd(d.amountCents)}</td>
                <td>{d.failureReason}</td>
                <td>{d.retryAt?.slice(0, 16).replace('T', ' ')}</td>
                <td>
                  {can.opsAction(me.role) ? (
                    <ActionForm
                      path={`/admin/v1/sweeps/${id}/debits/${d.id}/retry`}
                      back={back}
                      done="Retry sent"
                      submit="Retry now"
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
      <h2>Fund orders</h2>
      <table>
        <thead>
          <tr>
            <th>Status</th>
            <th>Amount</th>
            <th>Units</th>
            <th>Price</th>
            <th>Partner ref</th>
            <th></th>
          </tr>
        </thead>
        <tbody>
          {b.orders.map((o) => (
            <tr key={o.id}>
              <td>
                <span className={`badge ${o.status}`}>{o.status}</span>
              </td>
              <td>{usd(o.amountCents)}</td>
              <td>{o.units}</td>
              <td>{o.price}</td>
              <td>
                <code>{o.partnerRef}</code>
              </td>
              <td>
                {o.status === 'REJECTED' && can.opsAction(me.role) ? (
                  <ActionForm
                    path={`/admin/v1/sweeps/${id}/orders/${o.id}/resubmit`}
                    back={back}
                    done="Order re-submitted"
                    submit="Re-submit"
                  >
                    <Reason />
                  </ActionForm>
                ) : null}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}
