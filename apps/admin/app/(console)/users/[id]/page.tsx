import { apiGet, can, type Me } from '../../../../lib/api';
import { RevealForm } from '../../../../components/reveal-form';

interface Detail {
  id: string;
  nameMasked: string | null;
  phoneMasked: string;
  birthYear: number | null;
  status: string;
  kycTier: number;
  pinLocked: boolean;
  createdAt: string;
  kycCases: {
    id: string;
    status: string;
    requestedTier: number;
    resultReason: string | null;
    idNumberMasked: string | null;
    createdAt: string;
  }[];
  sources: {
    id: string;
    provider: string;
    type: string;
    maskedAccount: string;
    status: string;
    nameCheck: string;
    linkedAt: string | null;
  }[];
  settings: { multiplier: number; weeklyCap: string; topup: string; paused: boolean } | null;
  ledger: { pendingRoundUps: string; inTransitToFund: string; unitsHeld: string };
  debits: {
    id: string;
    amount: string;
    status: string;
    attempts: number;
    failureReason: string | null;
    createdAt: string;
  }[];
  withdrawals: {
    id: string;
    amount: string;
    status: string;
    failureReason: string | null;
    createdAt: string;
  }[];
  amlAlerts: { id: string; rule: string; status: string; createdAt: string }[];
}

export default async function UserPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const [u, me] = await Promise.all([
    apiGet<Detail>(`/admin/v1/users/${id}`),
    apiGet<Me>('/admin/v1/me'),
  ]);
  return (
    <>
      <h1>{u.nameMasked ?? '(no name yet)'}</h1>
      <p className="muted">
        {u.phoneMasked} · born {u.birthYear ?? '—'} · KYC tier {u.kycTier} · {u.status}
        {u.pinLocked ? ' · PIN locked' : ''} · joined {u.createdAt.slice(0, 10)}
      </p>
      {can.unmask(me.role) ? (
        <RevealForm path={`/admin/v1/users/${u.id}/unmask`} label="Reveal personal data" />
      ) : null}
      <section className="grid2">
        <div>
          <h2>Balances (from the ledger)</h2>
          <dl>
            <dt>Units held</dt>
            <dd>{u.ledger.unitsHeld}</dd>
            <dt>In transit to fund</dt>
            <dd>{u.ledger.inTransitToFund}</dd>
            <dt>Pending round-ups</dt>
            <dd>{u.ledger.pendingRoundUps}</dd>
          </dl>
          {u.settings ? (
            <p className="muted">
              ×{u.settings.multiplier}, cap {u.settings.weeklyCap}, top-up {u.settings.topup}
              {u.settings.paused ? ', paused' : ''}
            </p>
          ) : null}
        </div>
        <div>
          <h2>AML alerts</h2>
          {u.amlAlerts.length ? (
            <ul>
              {u.amlAlerts.map((a) => (
                <li key={a.id}>
                  {a.rule} — {a.status} ({a.createdAt.slice(0, 10)})
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted">None</p>
          )}
        </div>
      </section>
      <h2>KYC</h2>
      <table>
        <thead>
          <tr>
            <th>Status</th>
            <th>Tier</th>
            <th>ID</th>
            <th>Reason</th>
            <th>Date</th>
          </tr>
        </thead>
        <tbody>
          {u.kycCases.map((c) => (
            <tr key={c.id}>
              <td>{c.status}</td>
              <td>{c.requestedTier}</td>
              <td>{c.idNumberMasked}</td>
              <td>{c.resultReason}</td>
              <td>{c.createdAt.slice(0, 10)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <h2>Payment sources</h2>
      <table>
        <thead>
          <tr>
            <th>Provider</th>
            <th>Account</th>
            <th>Status</th>
            <th>Name check</th>
            <th>Linked</th>
          </tr>
        </thead>
        <tbody>
          {u.sources.map((s) => (
            <tr key={s.id}>
              <td>
                {s.provider} {s.type}
              </td>
              <td>{s.maskedAccount}</td>
              <td>{s.status}</td>
              <td>{s.nameCheck}</td>
              <td>{s.linkedAt?.slice(0, 10) ?? '—'}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <h2>Sweep debits</h2>
      <table>
        <thead>
          <tr>
            <th>Date</th>
            <th>Amount</th>
            <th>Status</th>
            <th>Attempts</th>
            <th>Failure</th>
          </tr>
        </thead>
        <tbody>
          {u.debits.map((d) => (
            <tr key={d.id}>
              <td>{d.createdAt.slice(0, 10)}</td>
              <td>{d.amount}</td>
              <td>{d.status}</td>
              <td>{d.attempts}</td>
              <td>{d.failureReason}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <h2>Withdrawals</h2>
      <table>
        <thead>
          <tr>
            <th>Date</th>
            <th>Amount</th>
            <th>Status</th>
            <th>Failure</th>
          </tr>
        </thead>
        <tbody>
          {u.withdrawals.map((w) => (
            <tr key={w.id}>
              <td>{w.createdAt.slice(0, 10)}</td>
              <td>{w.amount}</td>
              <td>{w.status}</td>
              <td>{w.failureReason}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}
