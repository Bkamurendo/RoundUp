import { apiGet, can, type Me } from '../../../lib/api';
import { ActionForm, Notice, one } from '../../../components/forms';
import { RevealForm } from '../../../components/reveal-form';

interface Case {
  id: string;
  userId: string;
  status: string;
  requestedTier: number;
  fullNameMasked: string | null;
  idNumberMasked: string | null;
  birthYear: number | null;
  hasDocuments: boolean;
  resultReason: string | null;
  createdAt: string;
}

export default async function KycPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const sp = await searchParams;
  const [{ cases }, me] = await Promise.all([
    apiGet<{ cases: Case[] }>('/admin/v1/kyc/queue'),
    apiGet<Me>('/admin/v1/me'),
  ]);
  return (
    <>
      <h1>KYC review queue</h1>
      <Notice ok={one(sp.ok)} error={one(sp.error)} />
      {cases.length === 0 ? <p>Nothing to review.</p> : null}
      {cases.map((c) => (
        <article key={c.id} className="card">
          <h3>
            {c.fullNameMasked} · born {c.birthYear ?? '—'} · ID {c.idNumberMasked}
          </h3>
          <p className="muted">
            Tier {c.requestedTier} check{c.hasDocuments ? ' with ID image + selfie' : ''} ·{' '}
            {c.resultReason ?? 'needs review'} · submitted {c.createdAt.slice(0, 10)}
          </p>
          {can.unmask(me.role) ? (
            <RevealForm path={`/admin/v1/kyc/${c.id}/unmask`} label="Reveal identity" />
          ) : null}
          {can.decideKyc(me.role) ? (
            <div className="actions">
              <ActionForm
                path={`/admin/v1/kyc/${c.id}/decision`}
                back="/kyc"
                done="Approved"
                submit="Approve"
              >
                <input type="hidden" name="decision" value="APPROVED" />
                <input
                  name="reason"
                  required
                  minLength={3}
                  placeholder="Reason"
                  className="reason"
                />
              </ActionForm>
              <ActionForm
                path={`/admin/v1/kyc/${c.id}/decision`}
                back="/kyc"
                done="Rejected"
                submit="Reject"
                danger
              >
                <input type="hidden" name="decision" value="REJECTED" />
                <input
                  name="reason"
                  required
                  minLength={3}
                  placeholder="Reason"
                  className="reason"
                />
              </ActionForm>
            </div>
          ) : null}
        </article>
      ))}
    </>
  );
}
