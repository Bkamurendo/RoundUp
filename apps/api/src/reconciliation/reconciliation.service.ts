import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import type { FundAdapter, FundStatementLine, WalletAdapter } from '@roundup/adapters';
import { businessDate, parseUnits, utcOffsetMinutes } from '@roundup/domain';
import type { AppConfig } from '@roundup/shared';
import {
  type AdapterRegistry,
  FUND_ADAPTER,
  WALLET_ADAPTERS,
} from '../adapters/adapters.module.js';
import { AuditService } from '../audit/audit.service.js';
import { ApiError, Errors } from '../common/api-error.js';
import { APP_CONFIG } from '../config.module.js';
import { FundService } from '../fund/fund.service.js';
import type { FundOrder, Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../infra/prisma.service.js';
import { SweepService } from '../sweep/sweep.service.js';
import { WithdrawalsService } from '../withdrawals/withdrawals.service.js';

export type BreakKind =
  | 'MISSING_AT_PARTNER'
  | 'MISSING_ON_PLATFORM'
  | 'AMOUNT_MISMATCH'
  | 'UNITS_MISMATCH'
  | 'STATUS_MISMATCH'
  | 'TYPE_MISMATCH'
  | 'STALE_DEBIT'
  | 'STALE_ORDER';

interface Finding {
  kind: BreakKind;
  partnerRef: string | null;
  entityType?: string;
  entityId?: string;
  expected?: Record<string, unknown>;
  actual?: Record<string, unknown>;
}

const json = (v: unknown) =>
  JSON.parse(
    JSON.stringify(v, (_k, x) => (typeof x === 'bigint' ? x.toString() : x)),
  ) as Prisma.InputJsonValue;

/**
 * Daily reconciliation (ARCHITECTURE.md flow D):
 * - FUND_ORDERS: the fund's statement for a business date vs the orders we recorded as confirmed
 *   that day (matched by partner reference: type, amount, units, status).
 * - PENDING_REQUESTS: debits/orders still waiting for a partner result after RECON_STALE_HOURS are
 *   checked with the partner; a final answer is applied (self-healing), otherwise it's a break.
 * Breaks go to ops; resolving one requires a reason and is audited.
 */
@Injectable()
export class ReconciliationService {
  private readonly logger = new Logger('Reconciliation');

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly funds: FundService,
    private readonly sweep: SweepService,
    private readonly withdrawals: WithdrawalsService,
    @Inject(FUND_ADAPTER) private readonly fund: FundAdapter,
    @Inject(WALLET_ADAPTERS) private readonly wallets: AdapterRegistry<WalletAdapter>,
  ) {}

  /** [start, end) instants of a business date in the business time zone. */
  private dayRange(date: string): [Date, Date] {
    const [y, m, d] = date.split('-').map(Number) as [number, number, number];
    const startUtc = Date.UTC(y, m - 1, d);
    const start = new Date(
      startUtc - utcOffsetMinutes(new Date(startUtc), this.config.TZ_BUSINESS) * 60_000,
    );
    const nextUtc = Date.UTC(y, m - 1, d + 1);
    const end = new Date(
      nextUtc - utcOffsetMinutes(new Date(nextUtc), this.config.TZ_BUSINESS) * 60_000,
    );
    return [start, end];
  }

  /** Scheduled run: yesterday's fund statement, plus today's pending-request check. */
  async runDaily(now: Date = new Date()) {
    const yesterday = businessDate(new Date(now.getTime() - 86_400_000), this.config.TZ_BUSINESS);
    const fundReport = await this.reconcileFundStatement(yesterday);
    const pending = await this.reconcilePendingRequests(now);
    return { fundReport, pending };
  }

  async reconcileFundStatement(date: string) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw Errors.validation('date must be YYYY-MM-DD');
    const fund = await this.funds.activeFund();
    const [start, end] = this.dayRange(date);
    const lines = await this.fund.getStatement(date);
    const ours = await this.prisma.fundOrder.findMany({
      where: { fundId: fund.id, status: 'CONFIRMED', confirmedAt: { gte: start, lt: end } },
    });
    const byRef = new Map(ours.filter((o) => o.partnerRef).map((o) => [o.partnerRef!, o]));
    const seen = new Set<string>();
    const findings: Finding[] = [];
    let matched = 0;

    for (const line of lines) {
      seen.add(line.partnerRef);
      const order =
        byRef.get(line.partnerRef) ??
        (await this.prisma.fundOrder.findFirst({
          where: { fundId: fund.id, partnerRef: line.partnerRef },
        }));
      if (!order) {
        findings.push({
          kind: 'MISSING_ON_PLATFORM',
          partnerRef: line.partnerRef,
          actual: line as unknown as Record<string, unknown>,
        });
        continue;
      }
      const diffs = this.compare(order, line);
      if (diffs.length === 0) matched += 1;
      findings.push(...diffs);
    }
    for (const o of ours) {
      if (o.partnerRef && !seen.has(o.partnerRef)) {
        findings.push({
          kind: 'MISSING_AT_PARTNER',
          partnerRef: o.partnerRef,
          entityType: 'FundOrder',
          entityId: o.id,
          expected: {
            type: o.type,
            amountCents: o.amountCents,
            units: o.units?.toFixed(6) ?? null,
          },
        });
      }
    }
    return this.saveReport(date, 'FUND_ORDERS', findings, {
      statementLines: lines.length,
      platformOrders: ours.length,
      matched,
    });
  }

  private compare(order: FundOrder, line: FundStatementLine): Finding[] {
    const base = { partnerRef: line.partnerRef, entityType: 'FundOrder', entityId: order.id };
    const out: Finding[] = [];
    if (order.type !== line.type) {
      out.push({
        ...base,
        kind: 'TYPE_MISMATCH',
        expected: { type: order.type },
        actual: { type: line.type },
      });
    }
    if (order.status !== line.status) {
      out.push({
        ...base,
        kind: 'STATUS_MISMATCH',
        expected: { status: order.status },
        actual: { status: line.status },
      });
    }
    if (BigInt(line.amountCents) !== order.amountCents) {
      out.push({
        ...base,
        kind: 'AMOUNT_MISMATCH',
        expected: { amountCents: order.amountCents },
        actual: { amountCents: line.amountCents },
      });
    }
    const ourUnits = order.units ? parseUnits(order.units.toFixed(6)) : 0n;
    if (parseUnits(line.units) !== ourUnits) {
      out.push({
        ...base,
        kind: 'UNITS_MISMATCH',
        expected: { units: order.units?.toFixed(6) ?? null },
        actual: { units: line.units },
      });
    }
    return out;
  }

  /** Ask partners about requests that never got a result; apply final answers, report the rest. */
  async reconcilePendingRequests(now: Date = new Date()) {
    const staleBefore = new Date(now.getTime() - this.config.RECON_STALE_HOURS * 3_600_000);
    const findings: Finding[] = [];
    let healed = 0;

    const debits = await this.prisma.debitInstruction.findMany({
      where: { status: 'SENT', updatedAt: { lt: staleBefore }, partnerRef: { not: null } },
      include: { source: true },
    });
    for (const d of debits) {
      const wallet = [...this.wallets.values()].find((w) => w.provider === d.source.provider);
      let status: 'PENDING' | 'SUCCEEDED' | 'FAILED' = 'PENDING';
      try {
        if (wallet) status = await wallet.getDebitStatus(d.partnerRef!);
      } catch (err) {
        this.logger.warn(`debit status check failed: ${(err as Error).message}`);
      }
      if (status === 'PENDING') {
        findings.push({
          kind: 'STALE_DEBIT',
          partnerRef: d.partnerRef,
          entityType: 'DebitInstruction',
          entityId: d.id,
          expected: { status: 'final' },
          actual: { status, sentAt: d.updatedAt },
        });
      } else {
        await this.sweep.onDebitResult(
          d.partnerRef!,
          d.idempotencyKey,
          status,
          status === 'FAILED' ? 'RECONCILED_FAILED' : undefined,
        );
        healed += 1;
      }
    }

    const orders = await this.prisma.fundOrder.findMany({
      where: { status: 'SUBMITTED', updatedAt: { lt: staleBefore }, partnerRef: { not: null } },
    });
    for (const o of orders) {
      let res: Awaited<ReturnType<FundAdapter['getOrder']>> = { status: 'PENDING' };
      try {
        res = await this.fund.getOrder(o.partnerRef!);
      } catch (err) {
        this.logger.warn(`order status check failed: ${(err as Error).message}`);
      }
      if (res.status === 'CONFIRMED' && res.units && res.price) {
        if (o.type === 'REDEMPTION')
          await this.withdrawals.onRedemptionConfirmed(
            o.fundId,
            o.partnerRef!,
            res.units,
            res.price,
          );
        else await this.sweep.onOrderConfirmed(o.fundId, o.partnerRef!, res.units, res.price);
        healed += 1;
      } else if (res.status === 'REJECTED') {
        if (o.type === 'REDEMPTION')
          await this.withdrawals.onRedemptionRejected(
            o.fundId,
            o.partnerRef!,
            'RECONCILED_REJECTED',
          );
        else await this.sweep.onOrderRejected(o.fundId, o.partnerRef!, 'RECONCILED_REJECTED');
        healed += 1;
      } else {
        findings.push({
          kind: 'STALE_ORDER',
          partnerRef: o.partnerRef,
          entityType: 'FundOrder',
          entityId: o.id,
          expected: { status: 'final' },
          actual: { status: res.status, submittedAt: o.updatedAt },
        });
      }
    }
    // Confirmed orders whose unit allocation stopped part-way are finished here.
    const resumedAllocations = await this.sweep.resumeAllocations();
    if (resumedAllocations > 0) healed += 1;
    return this.saveReport(
      businessDate(now, this.config.TZ_BUSINESS),
      'PENDING_REQUESTS',
      findings,
      {
        checkedDebits: debits.length,
        checkedOrders: orders.length,
        resumedAllocations,
        healed,
      },
    );
  }

  /**
   * Upsert the report for (date, scope). New findings open breaks; breaks that no longer occur are
   * AUTO_CLEARED; RESOLVED breaks keep their resolution.
   */
  private async saveReport(
    date: string,
    scope: string,
    findings: Finding[],
    counts: Record<string, number>,
  ) {
    const reportDate = new Date(`${date}T00:00:00Z`);
    const keyed = new Map(
      findings.map((f) => [`${f.kind}:${f.partnerRef ?? f.entityId ?? ''}`, f]),
    );
    const report = await this.prisma.$transaction(async (tx) => {
      const r = await tx.reconciliationReport.upsert({
        where: { reportDate_scope: { reportDate, scope } },
        update: { runs: { increment: 1 } },
        create: { reportDate, scope },
      });
      await tx.reconciliationBreak.updateMany({
        where: { reportId: r.id, status: 'OPEN', breakKey: { notIn: [...keyed.keys()] } },
        data: { status: 'AUTO_CLEARED' },
      });
      for (const [breakKey, f] of keyed) {
        const existing = await tx.reconciliationBreak.findUnique({
          where: { reportId_breakKey: { reportId: r.id, breakKey } },
        });
        const data = {
          kind: f.kind,
          partnerRef: f.partnerRef,
          entityType: f.entityType ?? null,
          entityId: f.entityId ?? null,
          ...(f.expected ? { expected: json(f.expected) } : {}),
          ...(f.actual ? { actual: json(f.actual) } : {}),
        };
        if (!existing)
          await tx.reconciliationBreak.create({ data: { reportId: r.id, breakKey, ...data } });
        else if (existing.status === 'AUTO_CLEARED')
          await tx.reconciliationBreak.update({
            where: { id: existing.id },
            data: { ...data, status: 'OPEN' },
          });
      }
      const open = await tx.reconciliationBreak.count({
        where: { reportId: r.id, status: 'OPEN' },
      });
      return tx.reconciliationReport.update({
        where: { id: r.id },
        data: { summary: json({ ...counts, breaksFound: findings.length, openBreaks: open }) },
      });
    });
    await this.audit.record({
      actorType: 'SYSTEM',
      action: 'RECONCILIATION_RUN',
      entity: 'ReconciliationReport',
      entityId: report.id,
      after: { date, scope, ...counts, breaksFound: findings.length },
    });
    if (findings.length) this.logger.warn(`${scope} ${date}: ${findings.length} break(s)`);
    return report;
  }

  // ---------- Ops ----------

  async listReports(limit = 60) {
    const rows = await this.prisma.reconciliationReport.findMany({
      orderBy: [{ reportDate: 'desc' }, { scope: 'asc' }],
      take: limit,
    });
    return rows.map((r) => ({
      id: r.id,
      date: r.reportDate.toISOString().slice(0, 10),
      scope: r.scope,
      runs: r.runs,
      summary: r.summary,
      updatedAt: r.updatedAt.toISOString(),
    }));
  }

  async report(id: string) {
    const r = await this.prisma.reconciliationReport.findUnique({
      where: { id },
      include: { breaks: { orderBy: { createdAt: 'asc' } } },
    });
    if (!r) throw new ApiError(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'Report not found');
    return {
      id: r.id,
      date: r.reportDate.toISOString().slice(0, 10),
      scope: r.scope,
      runs: r.runs,
      summary: r.summary,
      breaks: r.breaks.map((b) => ({
        id: b.id,
        kind: b.kind,
        status: b.status,
        partnerRef: b.partnerRef,
        entityType: b.entityType,
        entityId: b.entityId,
        expected: b.expected,
        actual: b.actual,
        resolution: b.resolution,
        resolvedBy: b.resolvedBy,
        resolvedAt: b.resolvedAt?.toISOString() ?? null,
        createdAt: b.createdAt.toISOString(),
      })),
    };
  }

  async openBreaks() {
    const rows = await this.prisma.reconciliationBreak.findMany({
      where: { status: 'OPEN' },
      include: { report: true },
      orderBy: { createdAt: 'desc' },
      take: 200,
    });
    return rows.map((b) => ({
      id: b.id,
      kind: b.kind,
      partnerRef: b.partnerRef,
      date: b.report.reportDate.toISOString().slice(0, 10),
      scope: b.report.scope,
      reportId: b.reportId,
      expected: b.expected,
      actual: b.actual,
    }));
  }

  async resolve(breakId: string, reason: string, adminId: string, ip: string | null) {
    const b = await this.prisma.reconciliationBreak.findUnique({ where: { id: breakId } });
    if (!b) throw new ApiError(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'Break not found');
    if (b.status !== 'OPEN') throw Errors.conflict('BREAK_NOT_OPEN', `Break is ${b.status}`);
    await this.prisma.$transaction(async (tx) => {
      await tx.reconciliationBreak.update({
        where: { id: b.id },
        data: {
          status: 'RESOLVED',
          resolution: reason,
          resolvedBy: adminId,
          resolvedAt: new Date(),
        },
      });
      await this.audit.record(
        {
          actorType: 'ADMIN',
          actorId: adminId,
          action: 'RECONCILIATION_BREAK_RESOLVED',
          entity: 'ReconciliationBreak',
          entityId: b.id,
          before: { status: b.status },
          after: { status: 'RESOLVED', reason },
          ip,
        },
        tx,
      );
    });
    return { id: b.id, status: 'RESOLVED' };
  }
}
