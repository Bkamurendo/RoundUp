import Link from 'next/link';
import { apiGet, can, type Me } from '../../../lib/api';
import { ActionForm, Notice, one } from '../../../components/forms';

interface Ticket {
  id: string;
  userId: string;
  userNameMasked: string | null;
  category: string;
  status: string;
  openedAt: string;
  firstResponseAt: string | null;
  ackDueAt: string;
  ackOverdue: boolean;
  messages: { from: string; body: string; at: string }[];
}

export default async function TicketsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const sp = await searchParams;
  const [{ tickets }, me] = await Promise.all([
    apiGet<{ tickets: Ticket[] }>('/admin/v1/tickets'),
    apiGet<Me>('/admin/v1/me'),
  ]);
  return (
    <>
      <h1>Support tickets</h1>
      <p className="muted">Complaints must be acknowledged within 1 working day.</p>
      <Notice ok={one(sp.ok)} error={one(sp.error)} />
      {tickets.length === 0 ? <p className="muted">No open tickets.</p> : null}
      {tickets.map((t) => (
        <article key={t.id} className={`card${t.ackOverdue ? ' overdue' : ''}`}>
          <h3>
            {t.category} <span className={`badge ${t.status}`}>{t.status}</span>
            {t.ackOverdue ? <span className="badge FAILED">ACK OVERDUE</span> : null}
          </h3>
          <p className="muted">
            <Link href={`/users/${t.userId}`}>{t.userNameMasked ?? t.userId.slice(0, 8)}</Link> ·
            opened {t.openedAt.slice(0, 16).replace('T', ' ')} · ack due{' '}
            {t.ackDueAt.slice(0, 16).replace('T', ' ')}
          </p>
          <ul className="thread">
            {t.messages.map((m, i) => (
              <li key={i} className={m.from}>
                <strong>{m.from}</strong> {m.body}
              </li>
            ))}
          </ul>
          {can.opsAction(me.role) ? (
            <div className="actions">
              <ActionForm
                path={`/admin/v1/tickets/${t.id}/reply`}
                back="/tickets"
                done="Reply sent"
                submit="Reply"
              >
                <input
                  name="message"
                  required
                  placeholder="Reply to the customer"
                  className="reason"
                />
              </ActionForm>
              <ActionForm
                path={`/admin/v1/tickets/${t.id}/resolve`}
                back="/tickets"
                done="Ticket resolved"
                submit="Resolve"
              >
                <input
                  name="reason"
                  required
                  minLength={10}
                  placeholder="Resolution (sent to the customer)"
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
