import { one } from '../../../components/forms';
import { apiGet } from '../../../lib/api';

type Spread = { median: number | null; p90: number | null };
type Step = 'signedUp' | 'pinSet' | 'consented' | 'verified' | 'linked' | 'collected';
interface Report {
  generatedAt: string;
  window: { days: number; since: string | null };
  headline: {
    users: number;
    activeAccounts: number;
    closedAccounts: number;
    verified: number;
    linked: number;
    holders: number;
    unitsHeld: string;
    valueCents: number | null;
    priceDate: string | null;
  };
  funnel: { cohorts: ({ cohort: string } & Record<Step, number>)[]; total: Record<Step, number> };
  retention: {
    weeks: number[];
    cohorts: { cohort: string; weeks: Record<string, { eligible: number; active: number }> }[];
    total: Record<string, { eligible: number; active: number }>;
  };
  sweeps: {
    weeks: {
      weekKey: string;
      status: string;
      usersSwept: number;
      totalCents: number;
      averageCents: number | null;
      rolledOver: number;
    }[];
    averageCents: number | null;
  };
  withdrawals: {
    requested: number;
    paid: number;
    paidWithin1WorkingDay: number;
    openPastDeadline: number;
    failed: number;
    hoursToPay: Spread;
  };
  complaints: {
    opened: number;
    per1000Users: number | null;
    acknowledgedWithin1WorkingDay: number;
    resolved: number;
    open: number;
    hoursToFirstResponse: Spread;
    hoursToResolve: Spread;
  };
  costs: {
    configured: boolean;
    debitAttempts: number;
    successfulDebits: number;
    smsSent: number;
    pushSent: number;
    totalUsd: string | null;
    perSweepTransactionUsd: string | null;
  };
}

const STEPS: [Step, string][] = [
  ['signedUp', 'Signed up'],
  ['pinSet', 'Set a PIN'],
  ['consented', 'Accepted terms'],
  ['verified', 'Verified (KYC)'],
  ['linked', 'Linked an account'],
  ['collected', 'First round-ups collected'],
];
const usd = (cents: number | null) =>
  cents === null
    ? '—'
    : `US$${(cents / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const pct = (part: number, whole: number) =>
  whole ? `${Math.round((part * 1000) / whole) / 10}%` : '—';
const hours = (h: number | null) =>
  h === null ? '—' : h < 48 ? `${h} h` : `${Math.round((h / 24) * 10) / 10} days`;

function Bar({ part, whole }: { part: number; whole: number }) {
  const w = whole ? Math.round((part * 100) / whole) : 0;
  return (
    <span className="bar" aria-hidden="true">
      <span style={{ width: `${w}%` }} />
    </span>
  );
}

/** Pilot success metrics (PRD). Aggregates only; definitions in docs/PILOT_METRICS.md. */
export default async function PilotPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const sp = await searchParams;
  const days = one(sp.days) ?? '0';
  const r = await apiGet<Report>(`/admin/v1/pilot?days=${encodeURIComponent(days)}`);
  const h = r.headline;
  const f = r.funnel.total;
  const ret13 = r.retention.total['13'] ?? { eligible: 0, active: 0 };
  const windowLabel = r.window.days ? `last ${r.window.days} days` : 'since launch';

  return (
    <>
      <h1>Pilot metrics</h1>
      <p className="muted">
        Aggregates only. Generated{' '}
        {new Date(r.generatedAt).toLocaleString('en-GB', { timeZone: 'Africa/Harare' })}.
        Definitions: docs/PILOT_METRICS.md.
      </p>

      <div className="tiles" data-testid="pilot-headline">
        <div className="tile">
          <span className="n">{h.users}</span>
          <span>Signed up ({h.closedAccounts} closed)</span>
        </div>
        <div className="tile">
          <span className="n">{pct(f.collected, f.signedUp)}</span>
          <span>Signed up → investing</span>
        </div>
        <div className="tile">
          <span className="n">{pct(ret13.active, ret13.eligible)}</span>
          <span>Active after 3 months ({ret13.eligible} eligible)</span>
        </div>
        <div className="tile">
          <span className="n">{usd(r.sweeps.averageCents)}</span>
          <span>Average weekly sweep per user</span>
        </div>
        <div className="tile">
          <span className="n">{usd(h.valueCents)}</span>
          <span>
            In the fund ({h.holders} {h.holders === 1 ? 'holder' : 'holders'}
            {h.priceDate ? `, price of ${h.priceDate}` : ''})
          </span>
        </div>
      </div>

      <h2>Onboarding funnel</h2>
      <p className="muted">
        Headline: % of signed-up users who verified and linked an account ={' '}
        <strong>{pct(f.linked, f.signedUp)}</strong>.
      </p>
      <table data-testid="pilot-funnel">
        <thead>
          <tr>
            <th>Step</th>
            <th>Users</th>
            <th>Of signed up</th>
            <th>From previous step</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {STEPS.map(([k, label], i) => (
            <tr key={k}>
              <td>{label}</td>
              <td>{f[k]}</td>
              <td>{pct(f[k], f.signedUp)}</td>
              <td>{i === 0 ? '' : pct(f[k], f[STEPS[i - 1]![0]])}</td>
              <td className="bar-cell">
                <Bar part={f[k]} whole={f.signedUp} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <table>
        <thead>
          <tr>
            <th>Sign-up month</th>
            {STEPS.map(([k, label]) => (
              <th key={k}>{label}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {r.funnel.cohorts.map((c) => (
            <tr key={c.cohort}>
              <td>{c.cohort}</td>
              {STEPS.map(([k]) => (
                <td key={k}>
                  {c[k]}
                  {k !== 'signedUp' ? (
                    <span className="muted"> ({pct(c[k], c.signedUp)})</span>
                  ) : null}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>

      <h2>Retention</h2>
      <p className="muted">
        Of users who linked an account: round-ups collected in the 4 weeks before each point after
        sign-up. Only users who signed up long enough ago count.
      </p>
      <table data-testid="pilot-retention">
        <thead>
          <tr>
            <th>Sign-up month</th>
            {r.retention.weeks.map((w) => (
              <th key={w}>Week {w}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {[...r.retention.cohorts, { cohort: 'All', weeks: r.retention.total }].map((c) => (
            <tr key={c.cohort}>
              <td>{c.cohort}</td>
              {r.retention.weeks.map((w) => {
                const v = c.weeks[String(w)] ?? { eligible: 0, active: 0 };
                return (
                  <td key={w}>
                    {v.eligible ? pct(v.active, v.eligible) : '—'}
                    <span className="muted">
                      {' '}
                      ({v.active}/{v.eligible})
                    </span>
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>

      <h2>Weekly sweeps</h2>
      <table data-testid="pilot-sweeps">
        <thead>
          <tr>
            <th>Week</th>
            <th>Status</th>
            <th>Users swept</th>
            <th>Total</th>
            <th>Average per user</th>
            <th>Carried to next week</th>
          </tr>
        </thead>
        <tbody>
          {r.sweeps.weeks.map((w) => (
            <tr key={w.weekKey}>
              <td>{w.weekKey}</td>
              <td>
                <span className={`badge ${w.status}`}>{w.status}</span>
              </td>
              <td>{w.usersSwept}</td>
              <td>{usd(w.totalCents)}</td>
              <td>{usd(w.averageCents)}</td>
              <td>{w.rolledOver}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <form method="get" className="inline-form">
        <label>
          Service levels and costs for{' '}
          <select name="days" defaultValue={days}>
            <option value="0">since launch</option>
            <option value="7">the last 7 days</option>
            <option value="30">the last 30 days</option>
            <option value="90">the last 90 days</option>
          </select>
        </label>
        <button type="submit">Show</button>
      </form>

      <h2>Withdrawals ({windowLabel})</h2>
      <table data-testid="pilot-withdrawals">
        <tbody>
          <tr>
            <td>Paid within 1 working day</td>
            <td>
              <strong>{pct(r.withdrawals.paidWithin1WorkingDay, r.withdrawals.paid)}</strong>{' '}
              <span className="muted">
                ({r.withdrawals.paidWithin1WorkingDay} of {r.withdrawals.paid} paid)
              </span>
            </td>
          </tr>
          <tr>
            <td>Time to pay (median / 90th percentile)</td>
            <td>
              {hours(r.withdrawals.hoursToPay.median)} / {hours(r.withdrawals.hoursToPay.p90)}
            </td>
          </tr>
          <tr>
            <td>Requested · failed · still open past the deadline</td>
            <td>
              {r.withdrawals.requested} · {r.withdrawals.failed} · {r.withdrawals.openPastDeadline}
            </td>
          </tr>
        </tbody>
      </table>

      <h2>Complaints ({windowLabel})</h2>
      <table data-testid="pilot-complaints">
        <tbody>
          <tr>
            <td>Per 1,000 users</td>
            <td>
              <strong>{r.complaints.per1000Users ?? '—'}</strong>{' '}
              <span className="muted">({r.complaints.opened} opened)</span>
            </td>
          </tr>
          <tr>
            <td>Acknowledged within 1 working day</td>
            <td>
              {pct(r.complaints.acknowledgedWithin1WorkingDay, r.complaints.opened)}{' '}
              <span className="muted">
                ({r.complaints.acknowledgedWithin1WorkingDay} of {r.complaints.opened})
              </span>
            </td>
          </tr>
          <tr>
            <td>First response (median / 90th percentile)</td>
            <td>
              {hours(r.complaints.hoursToFirstResponse.median)} /{' '}
              {hours(r.complaints.hoursToFirstResponse.p90)}
            </td>
          </tr>
          <tr>
            <td>Resolution (median / 90th percentile)</td>
            <td>
              {hours(r.complaints.hoursToResolve.median)} / {hours(r.complaints.hoursToResolve.p90)}{' '}
              <span className="muted">({r.complaints.open} still open)</span>
            </td>
          </tr>
        </tbody>
      </table>

      <h2>Cost per sweep transaction ({windowLabel})</h2>
      {r.costs.configured ? (
        <p>
          <strong>US${r.costs.perSweepTransactionUsd ?? '—'}</strong> per successful collection
          (total US${r.costs.totalUsd}).
        </p>
      ) : (
        <p className="muted">
          Unit costs are not configured yet (fees are an open question, Q6/Q9): set
          COST_PER_DEBIT_USD and COST_PER_SMS_USD. Counts so far:
        </p>
      )}
      <table data-testid="pilot-costs">
        <tbody>
          <tr>
            <td>Partner debit attempts · successful collections</td>
            <td>
              {r.costs.debitAttempts} · {r.costs.successfulDebits}
            </td>
          </tr>
          <tr>
            <td>SMS sent · push notifications sent</td>
            <td>
              {r.costs.smsSent} · {r.costs.pushSent}
            </td>
          </tr>
        </tbody>
      </table>
    </>
  );
}
