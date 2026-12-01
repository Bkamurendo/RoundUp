import Link from 'next/link';
import { one } from '../../../components/forms';
import { apiGet } from '../../../lib/api';

interface Group {
  fingerprint: string;
  message: string;
  count: number;
  fatal: number;
  installs: number;
  lastSeen: string;
  versions: string[];
  route: string | null;
}
interface Detail {
  message: string;
  stack: string | null;
  appVersion: string;
  platform: string;
  osVersion: string | null;
  route: string | null;
  fatal: boolean;
  receivedAt: string;
}

const when = (iso: string) => new Date(iso).toLocaleString('en-GB', { timeZone: 'Africa/Harare' });

/** Mobile app crashes and unhandled errors, grouped by cause (scrubbed of personal data). */
export default async function AppErrorsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const sp = await searchParams;
  const days = one(sp.days) ?? '7';
  const open = one(sp.group);
  const [data, detail] = await Promise.all([
    apiGet<{ days: number; groups: Group[] }>(
      `/admin/v1/app-errors?days=${encodeURIComponent(days)}`,
    ),
    open
      ? apiGet<Detail>(`/admin/v1/app-errors/${encodeURIComponent(open)}`)
      : Promise.resolve(null),
  ]);
  return (
    <>
      <h1>App errors</h1>
      <p className="muted">
        Last {data.days} days, most frequent first. Reports are scrubbed of personal data and kept
        for 90 days. A spike of crashes raises the APP_CRASHES alert.
      </p>
      <form method="get" className="inline-form">
        <select name="days" defaultValue={days}>
          {['1', '7', '30', '90'].map((d) => (
            <option key={d} value={d}>
              Last {d} day{d === '1' ? '' : 's'}
            </option>
          ))}
        </select>
        <button type="submit">Show</button>
      </form>
      {data.groups.length === 0 ? (
        <p data-testid="app-errors-empty">No app errors reported.</p>
      ) : (
        <table data-testid="app-errors">
          <thead>
            <tr>
              <th>Error</th>
              <th>Count</th>
              <th>Crashes</th>
              <th>Installs</th>
              <th>Versions</th>
              <th>Screen</th>
              <th>Last seen</th>
            </tr>
          </thead>
          <tbody>
            {data.groups.map((g) => (
              <tr key={g.fingerprint}>
                <td>
                  <Link href={`/app-errors?days=${days}&group=${g.fingerprint}`}>{g.message}</Link>
                </td>
                <td>{g.count}</td>
                <td>{g.fatal}</td>
                <td>{g.installs}</td>
                <td>{g.versions.join(', ')}</td>
                <td>{g.route ?? '—'}</td>
                <td>{when(g.lastSeen)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {detail ? (
        <>
          <h2>Latest occurrence</h2>
          <p>
            {detail.platform} {detail.osVersion ?? ''} · app {detail.appVersion} ·{' '}
            {detail.route ?? 'unknown screen'} · {when(detail.receivedAt)}
            {detail.fatal ? ' · crash' : ''}
          </p>
          <pre className="stack">{detail.stack ?? detail.message}</pre>
        </>
      ) : null}
    </>
  );
}
