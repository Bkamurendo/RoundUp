import Link from 'next/link';
import { apiGet } from '../../../lib/api';
import { one } from '../../../components/forms';

interface Entry {
  id: string;
  at: string;
  actorType: string;
  actorId: string | null;
  action: string;
  entity: string;
  entityId: string | null;
  before: unknown;
  after: unknown;
  ip: string | null;
}
const FIELDS = ['action', 'entity', 'entityId', 'actorId'] as const;

export default async function AuditPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const sp = await searchParams;
  const q = new URLSearchParams();
  for (const f of [...FIELDS, 'before']) {
    const v = one(sp[f]);
    if (v) q.set(f, v);
  }
  const data = await apiGet<{ items: Entry[]; nextBefore: string | null }>(`/admin/v1/audit?${q}`);
  const next = new URLSearchParams(q);
  if (data.nextBefore) next.set('before', data.nextBefore);
  return (
    <>
      <h1>Audit log</h1>
      <p className="muted">
        Append-only. Secrets and full personal data are redacted when written.
      </p>
      <form method="get" className="inline-form">
        {FIELDS.map((f) => (
          <input key={f} name={f} defaultValue={one(sp[f]) ?? ''} placeholder={f} />
        ))}
        <button type="submit">Filter</button>
      </form>
      <table>
        <thead>
          <tr>
            <th>When</th>
            <th>Actor</th>
            <th>Action</th>
            <th>Entity</th>
            <th>Change</th>
          </tr>
        </thead>
        <tbody>
          {data.items.map((e) => (
            <tr key={e.id}>
              <td>{e.at.slice(0, 19).replace('T', ' ')}</td>
              <td>
                {e.actorType}
                {e.actorId ? ` ${e.actorId.slice(0, 8)}` : ''}
              </td>
              <td>
                <code>{e.action}</code>
              </td>
              <td>
                {e.entity}
                {e.entityId ? ` ${e.entityId.slice(0, 8)}` : ''}
              </td>
              <td>
                <code>
                  {e.before ? `${JSON.stringify(e.before)} → ` : ''}
                  {e.after ? JSON.stringify(e.after) : ''}
                </code>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {data.nextBefore ? (
        <p>
          <Link href={`/audit?${next}`}>Older →</Link>
        </p>
      ) : null}
    </>
  );
}
