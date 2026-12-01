import { Inject, Injectable } from '@nestjs/common';
import { weekKey } from '@roundup/domain';
import type { AppConfig } from '@roundup/shared';
import { CronExpressionParser } from 'cron-parser';
import { APP_CONFIG } from '../config.module.js';
import { PrismaService } from '../infra/prisma.service.js';

export type Severity = 'critical' | 'warning';

export interface Alert {
  code: AlertCode;
  severity: Severity;
  summary: string;
  /** Counts, ages and internal ids only: alerts leave the platform (chat, paging). */
  details: Record<string, string | number | null>;
}

/** Every alert the platform can raise, with the runbook section that handles it. */
export const ALERT_RULES = {
  SWEEP_MISSING: { severity: 'critical', runbook: '1. Failed or stuck weekly sweep' },
  SWEEP_STUCK: { severity: 'critical', runbook: '1. Failed or stuck weekly sweep' },
  OUTBOX_DEAD_LETTERS: { severity: 'critical', runbook: '2. Partner outage' },
  OUTBOX_BACKLOG: { severity: 'warning', runbook: '2. Partner outage' },
  WEBHOOK_DEAD_LETTERS: { severity: 'critical', runbook: '2. Partner outage' },
  WEBHOOK_BACKLOG: { severity: 'warning', runbook: '2. Partner outage' },
  STALE_PARTNER_REQUESTS: { severity: 'warning', runbook: '3. Reconciliation break' },
  RECON_BREAKS_OPEN: { severity: 'warning', runbook: '3. Reconciliation break' },
  RECON_NOT_RUN: { severity: 'warning', runbook: '3. Reconciliation break' },
  PAYOUTS_FAILED: { severity: 'critical', runbook: 'Console → Withdrawals' },
  WITHDRAWALS_DELAYED: { severity: 'warning', runbook: 'Console → Withdrawals' },
  TICKETS_OVERDUE: { severity: 'warning', runbook: 'Console → Tickets' },
  KYC_REVIEW_OVERDUE: { severity: 'warning', runbook: 'Console → KYC' },
  APP_CRASHES: { severity: 'warning', runbook: 'Console → App errors' },
} as const satisfies Record<string, { severity: Severity; runbook: string }>;
export type AlertCode = keyof typeof ALERT_RULES;

const HOUR = 3_600_000;
const MINUTE = 60_000;
const KYC_REVIEW_HOURS = 48;

/**
 * Alert rules, evaluated from the database (docs/MONITORING.md). One source of truth for the
 * scheduled notifier, the Prometheus gauges and the admin console. Each rule answers "does
 * someone need to act?", so normal states (a debit waiting for its 24 h retry, a sweep still in
 * progress before its deadline) never fire.
 */
@Injectable()
export class AlertsService {
  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly prisma: PrismaService,
  ) {}

  private alert(code: AlertCode, summary: string, details: Alert['details'] = {}): Alert {
    return { code, severity: ALERT_RULES[code].severity, summary, details };
  }

  async evaluate(now: Date = new Date()): Promise<Alert[]> {
    const results = await Promise.all([
      this.sweep(now),
      this.queues(now),
      this.reconciliation(now),
      this.customers(now),
    ]);
    return results.flat();
  }

  /** The week's sweep ran, and collected and ordered by its deadline. */
  private async sweep(now: Date): Promise<Alert[]> {
    const scheduled = CronExpressionParser.parse(this.config.SWEEP_CRON, {
      currentDate: now,
      tz: this.config.TZ_BUSINESS,
    })
      .prev()
      .toDate();
    if (now.getTime() - scheduled.getTime() < HOUR) return []; // give the job an hour
    const wk = weekKey(scheduled, this.config.TZ_BUSINESS);
    const batch = await this.prisma.sweepBatch.findUnique({ where: { weekKey: wk } });
    if (!batch) {
      // Only an alert if someone was linked before the sweep time (not on a fresh install).
      const due = await this.prisma.paymentSource.findFirst({
        where: { status: 'ACTIVE', linkedAt: { lt: scheduled } },
        select: { id: true },
      });
      return due
        ? [
            this.alert('SWEEP_MISSING', `No sweep batch for ${wk}: the weekly sweep did not run`, {
              weekKey: wk,
              scheduledFor: scheduled.toISOString(),
            }),
          ]
        : [];
    }
    if (batch.status === 'CLOSED') return [];
    if (now.getTime() - scheduled.getTime() < this.config.ALERT_SWEEP_HOURS * HOUR) return [];

    // Past the deadline. Waiting only for scheduled 24 h retries is normal; anything else isn't.
    const [inFlight, openOrders, incompleteAllocations] = await Promise.all([
      this.prisma.debitInstruction.count({
        where: { batchId: batch.id, status: { in: ['PENDING', 'SENT'] } },
      }),
      this.prisma.fundOrder.count({
        where: {
          sweepBatchId: batch.id,
          status: { not: 'CONFIRMED' },
          debits: { some: {} }, // superseded (re-submitted) orders carry no debits
        },
      }),
      this.prisma.$queryRaw<{ n: bigint }[]>`
        SELECT count(*) AS n FROM fund_orders o
        WHERE o.sweep_batch_id = ${batch.id}::uuid AND o.status = 'CONFIRMED'
          AND (SELECT count(*) FROM debit_instructions d WHERE d.fund_order_id = o.id)
            > (SELECT count(*) FROM unit_allocations a WHERE a.fund_order_id = o.id)`,
    ]);
    const incomplete = Number(incompleteAllocations[0]?.n ?? 0);
    if (batch.status === 'OPEN' || inFlight > 0 || openOrders > 0 || incomplete > 0) {
      return [
        this.alert(
          'SWEEP_STUCK',
          `Sweep ${wk} is ${batch.status} ${this.config.ALERT_SWEEP_HOURS}+ hours after it started`,
          {
            weekKey: wk,
            batchId: batch.id,
            status: batch.status,
            debitsInFlight: inFlight,
            ordersNotConfirmed: openOrders,
            ordersPartlyAllocated: incomplete,
          },
        ),
      ];
    }
    return [];
  }

  /** Partner calls and webhooks: dead letters and backlogs (partner outage). */
  private async queues(now: Date): Promise<Alert[]> {
    const backlogBefore = new Date(now.getTime() - this.config.ALERT_BACKLOG_MINUTES * MINUTE);
    const staleBefore = new Date(now.getTime() - this.config.RECON_STALE_HOURS * HOUR);
    const [outboxFailed, outboxLate, webhooksFailed, webhooksLate, staleDebits, staleOrders] =
      await Promise.all([
        this.prisma.outboxMessage.count({ where: { status: 'FAILED' } }),
        this.prisma.outboxMessage.count({
          where: { status: 'PENDING', nextAttemptAt: { lt: backlogBefore } },
        }),
        this.prisma.webhookEvent.count({ where: { status: 'FAILED' } }),
        this.prisma.webhookEvent.count({
          where: { status: 'RECEIVED', receivedAt: { lt: backlogBefore } },
        }),
        this.prisma.debitInstruction.count({
          where: { status: 'SENT', updatedAt: { lt: staleBefore } },
        }),
        this.prisma.fundOrder.count({
          where: { status: 'SUBMITTED', updatedAt: { lt: staleBefore } },
        }),
      ]);
    const out: Alert[] = [];
    if (outboxFailed > 0)
      out.push(
        this.alert('OUTBOX_DEAD_LETTERS', `${outboxFailed} partner call(s) gave up retrying`, {
          failed: outboxFailed,
        }),
      );
    if (outboxLate > 0)
      out.push(
        this.alert(
          'OUTBOX_BACKLOG',
          `${outboxLate} partner call(s) overdue by ${this.config.ALERT_BACKLOG_MINUTES}+ minutes`,
          { overdue: outboxLate },
        ),
      );
    if (webhooksFailed > 0)
      out.push(
        this.alert(
          'WEBHOOK_DEAD_LETTERS',
          `${webhooksFailed} partner webhook(s) could not be processed`,
          { failed: webhooksFailed },
        ),
      );
    if (webhooksLate > 0)
      out.push(
        this.alert(
          'WEBHOOK_BACKLOG',
          `${webhooksLate} webhook(s) waiting ${this.config.ALERT_BACKLOG_MINUTES}+ minutes`,
          { waiting: webhooksLate },
        ),
      );
    if (staleDebits + staleOrders > 0)
      out.push(
        this.alert(
          'STALE_PARTNER_REQUESTS',
          `No partner result after ${this.config.RECON_STALE_HOURS} h: ${staleDebits} debit(s), ${staleOrders} fund order(s)`,
          { debits: staleDebits, orders: staleOrders },
        ),
      );
    return out;
  }

  private async reconciliation(now: Date): Promise<Alert[]> {
    const [open, latest] = await Promise.all([
      this.prisma.reconciliationBreak.count({ where: { status: 'OPEN' } }),
      this.prisma.reconciliationReport.findFirst({
        orderBy: { updatedAt: 'desc' },
        select: { updatedAt: true },
      }),
    ]);
    const out: Alert[] = [];
    if (open > 0)
      out.push(this.alert('RECON_BREAKS_OPEN', `${open} open reconciliation break(s)`, { open }));
    const maxAge = this.config.ALERT_RECON_MAX_AGE_HOURS * HOUR;
    if (latest && now.getTime() - latest.updatedAt.getTime() > maxAge)
      out.push(
        this.alert(
          'RECON_NOT_RUN',
          `Reconciliation has not run for ${this.config.ALERT_RECON_MAX_AGE_HOURS}+ hours`,
          { lastRunAt: latest.updatedAt.toISOString() },
        ),
      );
    return out;
  }

  /** Customer-facing service levels. */
  private async customers(now: Date): Promise<Alert[]> {
    const [payoutsFailed, delayed, ticketsOverdue, kycOverdue, crashes] = await Promise.all([
      this.prisma.withdrawal.count({ where: { status: 'FAILED', payoutCents: { not: null } } }),
      this.prisma.withdrawal.count({
        where: {
          status: { in: ['REQUESTED', 'ORDER_SUBMITTED', 'UNITS_REDEEMED'] },
          createdAt: { lt: new Date(now.getTime() - this.config.ALERT_WITHDRAWAL_HOURS * HOUR) },
        },
      }),
      this.prisma.supportTicket.count({
        where: {
          status: 'OPEN',
          firstResponseAt: null,
          openedAt: { lt: new Date(now.getTime() - 24 * HOUR) },
        },
      }),
      this.prisma.kycCase.count({
        where: {
          status: 'NEEDS_REVIEW',
          updatedAt: { lt: new Date(now.getTime() - KYC_REVIEW_HOURS * HOUR) },
        },
      }),
      this.prisma.clientError.count({
        where: { fatal: true, receivedAt: { gte: new Date(now.getTime() - HOUR) } },
      }),
    ]);
    const out: Alert[] = [];
    if (payoutsFailed > 0)
      out.push(
        this.alert(
          'PAYOUTS_FAILED',
          `${payoutsFailed} withdrawal payout(s) failed after units were redeemed`,
          { failed: payoutsFailed },
        ),
      );
    if (delayed > 0)
      out.push(
        this.alert(
          'WITHDRAWALS_DELAYED',
          `${delayed} withdrawal(s) unpaid after ${this.config.ALERT_WITHDRAWAL_HOURS} h`,
          { delayed },
        ),
      );
    if (ticketsOverdue > 0)
      out.push(
        this.alert(
          'TICKETS_OVERDUE',
          `${ticketsOverdue} complaint(s) not acknowledged within 1 working day`,
          { overdue: ticketsOverdue },
        ),
      );
    if (kycOverdue > 0)
      out.push(
        this.alert(
          'KYC_REVIEW_OVERDUE',
          `${kycOverdue} KYC case(s) waiting for review ${KYC_REVIEW_HOURS}+ hours`,
          { waiting: kycOverdue },
        ),
      );
    if (crashes > this.config.ALERT_CRASHES_PER_HOUR)
      out.push(this.alert('APP_CRASHES', `${crashes} app crashes in the last hour`, { crashes }));
    return out;
  }
}
