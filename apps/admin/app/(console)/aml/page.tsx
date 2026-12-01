import Link from 'next/link';
import { apiGet, can, type Me } from '../../../lib/api';
import { ActionForm, Notice, one } from '../../../components/forms';
import { RevealForm } from '../../../components/reveal-form';

interface Alert {
  id: string;
  rule: string;
  status: string;
  details: unknown;
  userId: string;
  userNameMasked: string | null;
  kycTier: number;
  decisionReason: string | null;
  createdAt: string;
}
const STATUSES = ['OPEN', 'ESCALATED', 'REPORTED', 'DISMISSED'];

export default async function AmlPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const sp = await searchParams;
  const status = STATUSES.includes(one(sp.status) ?? '') ? one(sp.status)! : 'OPEN';
  const [{ alerts }, me] = await Promise.all([
    apiGet<{ alerts: Alert[] }>(`/admin/v1/aml/alerts?status=${status}`),
    apiGet<Me>('/admin/v1/me'),
  ]);
  const back = `/aml?status=${status}`;
  return (
    <>
      <h1>AML alerts</h1>
      <Notice ok={one(sp.ok)} error={one(sp.error)} />
      <p>
        {STATUSES.map((s) => (
          <Link key={s} href={`/aml?status=${s}`} className={s === status ? 'tab active' : 'tab'}>
            {s}
          </Link>
        ))}
      </p>
      {alerts.length === 0 ? <p className="muted">No {status.toLowerCase()} alerts.</p> : null}
      {alerts.map((a) => (
        <article key={a.id} className="card">
          <h3>
            {a.rule} <span className={`badge ${a.status}`}>{a.status}</span>
          </h3>
          <p className="muted">
            <Link href={`/users/${a.userId}`}>{a.userNameMasked ?? a.userId.slice(0, 8)}</Link> ·
            tier {a.kycTier} · {a.createdAt.slice(0, 16).replace('T', ' ')}
          </p>
          <pre>{JSON.stringify(a.details, null, 2)}</pre>
          {a.decisionReason ? <p>Decision: {a.decisionReason}</p> : null}
          {can.aml(me.role) && (a.status === 'OPEN' || a.status === 'ESCALATED') ? (
            <div className="actions">
              {(a.status === 'OPEN'
                ? ['ESCALATED', 'DISMISSED', 'REPORTED']
                : ['DISMISSED', 'REPORTED']
              ).map((d) => (
                <ActionForm
                  key={d}
                  path={`/admin/v1/aml/alerts/${a.id}/decision`}
                  back={back}
                  done={`Alert ${d.toLowerCase()}`}
                  submit={
                    d === 'ESCALATED'
                      ? 'Escalate'
                      : d === 'DISMISSED'
                        ? 'Dismiss'
                        : 'Mark reported (STR filed)'
                  }
                  danger={d === 'DISMISSED'}
                >
                  <input type="hidden" name="status" value={d} />
                  <input
                    name="reason"
                    required
                    minLength={10}
                    placeholder="Reason (audited)"
                    className="reason"
                  />
                </ActionForm>
              ))}
            </div>
          ) : null}
          {can.aml(me.role) ? (
            <RevealForm
              path={`/admin/v1/aml/alerts/${a.id}/export`}
              label="Export for STR (unmasked)"
            />
          ) : null}
        </article>
      ))}
    </>
  );
}
