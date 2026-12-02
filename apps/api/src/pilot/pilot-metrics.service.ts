import { Inject, Injectable } from '@nestjs/common';
import { valueInCents, workingDayDeadline } from '@roundup/domain';
import type { AppConfig } from '@roundup/shared';
import Decimal from 'decimal.js';
import { APP_CONFIG } from '../config.module.js';
import { FundService } from '../fund/fund.service.js';
import { PrismaService } from '../infra/prisma.service.js';

const HOUR = 3_600_000;
/** Weeks after sign-up at which retention is measured; 13 weeks ≈ the PRD's "3 months". */
export const RETENTION_WEEKS = [4, 8, 13] as const;
const SWEEP_WEEKS_SHOWN = 12;

const n = (v: bigint | number | null | undefined) => Number(v ?? 0);

/** Median and 90th percentile of a list of hours (null when empty). */
function spread(hours: number[]): { median: number | null; p90: number | null } {
  if (hours.length === 0) return { median: null, p90: null };
  const s = [...hours].sort((a, b) => a - b);
  const at = (q: number) => s[Math.min(s.length - 1, Math.ceil(q * s.length) - 1)]!;
  return { median: Math.round(at(0.5) * 10) / 10, p90: Math.round(at(0.9) * 10) / 10 };
}

/**
 * The pilot's success metrics (PRD "Success metrics", docs/PILOT_METRICS.md), computed from
 * data the platform already holds. Aggregates only: no person can be picked out, and no
 * tracking beyond what running the service needs.
 */
@Injectable()
export class PilotMetricsService {
  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly prisma: PrismaService,
    private readonly funds: FundService,
  ) {}

  private get tz() {
    return this.config.TZ_BUSINESS;
  }

  private get holidays(): Set<string> {
    return new Set(
      this.config.PUBLIC_HOLIDAYS.split(',')
        .map((d) => d.trim())
        .filter(Boolean),
    );
  }

  /** `days`: window for withdrawals, complaints and costs (0 = since launch). */
  async report(opts: { now?: Date; days?: number } = {}) {
    const now = opts.now ?? new Date();
    const since = opts.days ? new Date(now.getTime() - opts.days * 24 * HOUR) : new Date(0);
    const [headline, funnel, retention, sweeps, withdrawals, complaints, costs] = await Promise.all(
      [
        this.headline(),
        this.funnel(now),
        this.retention(now),
        this.sweeps(),
        this.withdrawals(since, now),
        this.complaints(since, now),
        this.costs(since, now),
      ],
    );
    return {
      generatedAt: now.toISOString(),
      timeZone: this.tz,
      window: { days: opts.days ?? 0, since: opts.days ? since.toISOString() : null },
      headline,
      funnel,
      retention,
      sweeps,
      withdrawals,
      complaints,
      costs,
    };
  }

  private async headline() {
    const [users, holders] = await Promise.all([
      this.prisma.$queryRaw<
        { users: bigint; active: bigint; verified: bigint; linked: bigint; closed: bigint }[]
      >`
        SELECT count(*) AS users,
               count(*) FILTER (WHERE status = 'ACTIVE') AS active,
               count(*) FILTER (WHERE status = 'ACTIVE' AND kyc_tier >= 1) AS verified,
               count(*) FILTER (WHERE status = 'ACTIVE' AND EXISTS (
                 SELECT 1 FROM payment_sources s WHERE s.user_id = u.id AND s.status = 'ACTIVE'))
                 AS linked,
               count(*) FILTER (WHERE status = 'CLOSED') AS closed
        FROM users u`,
      this.prisma.$queryRaw<{ holders: bigint; units: bigint | null }[]>`
        SELECT count(*) FILTER (WHERE b.units > 0) AS holders, sum(b.units) AS units
        FROM (SELECT la.owner_id, sum(je.amount) AS units
              FROM ledger_accounts la JOIN journal_entries je ON je.account_id = la.id
              WHERE la.owner_type = 'USER' AND la.code = 'FUND_UNITS_HELD'
              GROUP BY la.owner_id) b`,
    ]);
    const u = users[0]!;
    const micro = BigInt(holders[0]?.units ?? 0n);
    let valueCents: number | null = null;
    let priceDate: string | null = null;
    try {
      const fund = await this.funds.activeFund();
      const latest = await this.funds.latestPrice(fund.id);
      if (latest) {
        valueCents = n(valueInCents(micro, latest.price));
        priceDate = latest.priceDate;
      }
    } catch {
      /* no fund configured yet */
    }
    return {
      users: n(u.users),
      activeAccounts: n(u.active),
      closedAccounts: n(u.closed),
      verified: n(u.verified),
      linked: n(u.linked),
      holders: n(holders[0]?.holders),
      unitsHeld: (Number(micro) / 1e6).toFixed(6),
      valueCents,
      priceDate,
    };
  }

  /** Sign-up month cohorts through each onboarding step. */
  private async funnel(now: Date) {
    const rows = await this.prisma.$queryRaw<
      {
        cohort: string;
        signed_up: bigint;
        pin_set: bigint;
        consented: bigint;
        verified: bigint;
        linked: bigint;
        collected: bigint;
      }[]
    >`
      SELECT to_char(u.created_at AT TIME ZONE ${this.tz}, 'YYYY-MM') AS cohort,
             count(*) AS signed_up,
             count(*) FILTER (WHERE u.pin_hash IS NOT NULL) AS pin_set,
             count(*) FILTER (WHERE EXISTS (
               SELECT 1 FROM consents c WHERE c.user_id = u.id AND c.type = 'TERMS')) AS consented,
             count(*) FILTER (WHERE u.kyc_tier >= 1) AS verified,
             count(*) FILTER (WHERE EXISTS (
               SELECT 1 FROM payment_sources s WHERE s.user_id = u.id AND s.linked_at IS NOT NULL))
               AS linked,
             count(*) FILTER (WHERE EXISTS (
               SELECT 1 FROM debit_instructions d WHERE d.user_id = u.id AND d.status = 'SUCCEEDED'))
               AS collected
      FROM users u WHERE u.created_at <= ${now}
      GROUP BY 1 ORDER BY 1`;
    const cohorts = rows.map((r) => ({
      cohort: r.cohort,
      signedUp: n(r.signed_up),
      pinSet: n(r.pin_set),
      consented: n(r.consented),
      verified: n(r.verified),
      linked: n(r.linked),
      collected: n(r.collected),
    }));
    const keys = ['signedUp', 'pinSet', 'consented', 'verified', 'linked', 'collected'] as const;
    const total = Object.fromEntries(
      keys.map((k) => [k, cohorts.reduce((s, c) => s + c[k], 0)]),
    ) as Record<(typeof keys)[number], number>;
    return { cohorts, total };
  }

  /**
   * Of users who linked an account, the share "active" k weeks after sign-up: round-ups were
   * collected from them in the 4 weeks before that point. Only users who signed up at least k
   * weeks ago count ("eligible").
   */
  private async retention(now: Date) {
    const rows = await this.prisma.$queryRaw<
      { cohort: string; k: number; eligible: bigint; active: bigint }[]
    >`
      WITH linked AS (
        SELECT u.id, u.created_at FROM users u
        WHERE u.created_at <= ${now} AND EXISTS (
          SELECT 1 FROM payment_sources s WHERE s.user_id = u.id AND s.linked_at IS NOT NULL))
      SELECT to_char(l.created_at AT TIME ZONE ${this.tz}, 'YYYY-MM') AS cohort, k,
             count(*) FILTER (WHERE l.created_at + make_interval(weeks => k) <= ${now}) AS eligible,
             count(*) FILTER (WHERE l.created_at + make_interval(weeks => k) <= ${now} AND EXISTS (
               SELECT 1 FROM debit_instructions d
               WHERE d.user_id = l.id AND d.status = 'SUCCEEDED'
                 AND d.created_at >= l.created_at + make_interval(weeks => k - 4)
                 AND d.created_at < l.created_at + make_interval(weeks => k))) AS active
      FROM linked l CROSS JOIN unnest(${[...RETENTION_WEEKS]}::int[]) AS k
      GROUP BY 1, 2 ORDER BY 1, 2`;
    const byCohort = new Map<string, Record<number, { eligible: number; active: number }>>();
    for (const r of rows) {
      const c = byCohort.get(r.cohort) ?? {};
      c[r.k] = { eligible: n(r.eligible), active: n(r.active) };
      byCohort.set(r.cohort, c);
    }
    const total = Object.fromEntries(
      RETENTION_WEEKS.map((k) => {
        let eligible = 0;
        let active = 0;
        for (const c of byCohort.values()) {
          eligible += c[k]?.eligible ?? 0;
          active += c[k]?.active ?? 0;
        }
        return [k, { eligible, active }];
      }),
    );
    return {
      weeks: [...RETENTION_WEEKS],
      cohorts: [...byCohort.entries()].map(([cohort, weeks]) => ({ cohort, weeks })),
      total,
    };
  }

  /** Recent weekly sweeps: users swept and the average amount per swept user. */
  private async sweeps() {
    const rows = await this.prisma.$queryRaw<
      { week_key: string; status: string; swept: bigint; total: bigint; rolled: bigint }[]
    >`
      SELECT b.week_key, b.status::text AS status,
             count(d.id) FILTER (WHERE d.status = 'SUCCEEDED') AS swept,
             coalesce(sum(d.amount_cents) FILTER (WHERE d.status = 'SUCCEEDED'), 0) AS total,
             count(d.id) FILTER (WHERE d.status = 'ROLLED_OVER') AS rolled
      FROM sweep_batches b LEFT JOIN debit_instructions d ON d.batch_id = b.id
      GROUP BY b.id ORDER BY b.scheduled_for DESC LIMIT ${SWEEP_WEEKS_SHOWN}`;
    const avg = (total: bigint, users: bigint) =>
      users > 0n ? n((total * 2n + users) / (users * 2n)) : null; // rounded half up
    const weeks = rows.map((r) => ({
      weekKey: r.week_key,
      status: r.status,
      usersSwept: n(r.swept),
      totalCents: n(r.total),
      averageCents: avg(BigInt(r.total), BigInt(r.swept)),
      rolledOver: n(r.rolled),
    }));
    const swept = rows.reduce((s, r) => s + BigInt(r.swept), 0n);
    const total = rows.reduce((s, r) => s + BigInt(r.total), 0n);
    return { weeks, averageCents: avg(total, swept) };
  }

  /** Withdrawals requested in the window: paid within 1 working day of the request. */
  private async withdrawals(since: Date, now: Date) {
    const rows = await this.prisma.withdrawal.findMany({
      where: { createdAt: { gte: since, lte: now } },
      select: { status: true, createdAt: true, paidAt: true },
    });
    const opts = { timeZone: this.tz, holidays: this.holidays };
    const paid = rows.filter((w) => w.status === 'PAID' && w.paidAt);
    const onTime = paid.filter(
      (w) => w.paidAt!.getTime() <= workingDayDeadline(w.createdAt, 1, opts).getTime(),
    ).length;
    // Still open and already past the deadline: late too.
    const openLate = rows.filter(
      (w) =>
        !['PAID', 'FAILED'].includes(w.status) &&
        now.getTime() > workingDayDeadline(w.createdAt, 1, opts).getTime(),
    ).length;
    return {
      requested: rows.length,
      paid: paid.length,
      paidWithin1WorkingDay: onTime,
      openPastDeadline: openLate,
      failed: rows.filter((w) => w.status === 'FAILED').length,
      hoursToPay: spread(paid.map((w) => (w.paidAt!.getTime() - w.createdAt.getTime()) / HOUR)),
    };
  }

  /** Complaints opened in the window, per 1,000 users, and how fast they were handled. */
  private async complaints(since: Date, now: Date) {
    const [tickets, users] = await Promise.all([
      this.prisma.supportTicket.findMany({
        where: { openedAt: { gte: since, lte: now } },
        select: { status: true, openedAt: true, firstResponseAt: true, resolvedAt: true },
      }),
      this.prisma.user.count({ where: { createdAt: { lte: now } } }),
    ]);
    const opts = { timeZone: this.tz, holidays: this.holidays };
    const acknowledged = tickets.filter(
      (t) =>
        t.firstResponseAt &&
        t.firstResponseAt.getTime() <= workingDayDeadline(t.openedAt, 1, opts).getTime(),
    ).length;
    const resolved = tickets.filter((t) => t.resolvedAt);
    return {
      opened: tickets.length,
      per1000Users: users ? Math.round((tickets.length * 1000 * 10) / users) / 10 : null,
      acknowledgedWithin1WorkingDay: acknowledged,
      resolved: resolved.length,
      open: tickets.filter((t) => !t.resolvedAt).length,
      hoursToFirstResponse: spread(
        tickets
          .filter((t) => t.firstResponseAt)
          .map((t) => (t.firstResponseAt!.getTime() - t.openedAt.getTime()) / HOUR),
      ),
      hoursToResolve: spread(
        resolved.map((t) => (t.resolvedAt!.getTime() - t.openedAt.getTime()) / HOUR),
      ),
    };
  }

  /**
   * Cost per sweep transaction = (partner debit attempts × debit cost + messages × their cost)
   * ÷ successful debits, over the window. Unit costs come from config until fees are agreed
   * (Q6/Q9); without them only the counts are shown.
   */
  private async costs(since: Date, now: Date) {
    const [debits, messages] = await Promise.all([
      this.prisma.$queryRaw<{ attempts: bigint; succeeded: bigint }[]>`
        SELECT coalesce(sum(attempts), 0) AS attempts,
               count(*) FILTER (WHERE status = 'SUCCEEDED') AS succeeded
        FROM debit_instructions WHERE created_at >= ${since} AND created_at <= ${now}`,
      this.prisma.notification.groupBy({
        by: ['channel'],
        where: { status: 'SENT', createdAt: { gte: since, lte: now } },
        _count: { _all: true },
      }),
    ]);
    const attempts = n(debits[0]?.attempts);
    const succeeded = n(debits[0]?.succeeded);
    const sms = messages.find((m) => m.channel === 'SMS')?._count._all ?? 0;
    const push = messages.find((m) => m.channel === 'PUSH')?._count._all ?? 0;
    const unit = {
      debit: this.config.COST_PER_DEBIT_USD,
      sms: this.config.COST_PER_SMS_USD,
      push: this.config.COST_PER_PUSH_USD,
    };
    const configured = Boolean(unit.debit && unit.sms);
    let totalUsd: string | null = null;
    let perSweepTransactionUsd: string | null = null;
    if (configured) {
      const total = new Decimal(unit.debit)
        .mul(attempts)
        .plus(new Decimal(unit.sms).mul(sms))
        .plus(new Decimal(unit.push || '0').mul(push));
      totalUsd = total.toFixed(2);
      perSweepTransactionUsd = succeeded ? total.div(succeeded).toFixed(4) : null;
    }
    return {
      configured,
      unitCostsUsd: unit,
      debitAttempts: attempts,
      successfulDebits: succeeded,
      smsSent: sms,
      pushSent: push,
      totalUsd,
      perSweepTransactionUsd,
    };
  }
}
