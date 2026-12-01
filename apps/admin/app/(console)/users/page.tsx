import Link from 'next/link';
import { apiGet } from '../../../lib/api';
import { one } from '../../../components/forms';

interface UserRow {
  id: string;
  nameMasked: string | null;
  phoneMasked: string;
  status: string;
  kycTier: number;
  createdAt: string;
}

export default async function UsersPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const q = one((await searchParams).q)?.trim() ?? '';
  const users =
    q.length >= 3
      ? (await apiGet<{ users: UserRow[] }>(`/admin/v1/users?q=${encodeURIComponent(q)}`)).users
      : null;
  return (
    <>
      <h1>Users</h1>
      <form className="inline-form" method="get">
        <input
          name="q"
          defaultValue={q}
          placeholder="Phone number, user id or part of a name"
          minLength={3}
          required
        />
        <button type="submit">Search</button>
      </form>
      <p className="muted">
        Personal data is masked. Open a user and give a reason to reveal it (audited).
      </p>
      {users === null ? null : users.length === 0 ? (
        <p>No users found.</p>
      ) : (
        <table>
          <thead>
            <tr>
              <th>Name</th>
              <th>Phone</th>
              <th>KYC tier</th>
              <th>Status</th>
              <th>Joined</th>
            </tr>
          </thead>
          <tbody>
            {users.map((u) => (
              <tr key={u.id}>
                <td>
                  <Link href={`/users/${u.id}`}>{u.nameMasked ?? '(no name yet)'}</Link>
                </td>
                <td>{u.phoneMasked}</td>
                <td>{u.kycTier}</td>
                <td>{u.status}</td>
                <td>{u.createdAt.slice(0, 10)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  );
}
