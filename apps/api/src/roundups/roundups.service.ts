import { randomUUID } from 'node:crypto';
import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import type { PartnerTransaction } from '@roundup/adapters';
import {
  centsToNumber,
  decideReversal,
  decideRoundUp,
  DEFAULT_ROUNDUP_POLICY,
  formatCents,
  type KycTier,
  postRoundUpAccrued,
  postRoundUpCancelled,
  type RoundUpPolicy,
  type RoundUpSettings,
  type TransactionEvent,
  validateSettings,
  weekKey,
} from '@roundup/domain';
import type { AppConfig, RoundUpSettingsBody } from '@roundup/shared';
import { CronExpressionParser } from 'cron-parser';
import { AuditService } from '../audit/audit.service.js';
import { ComplianceService } from '../compliance/compliance.service.js';
import { ApiError, Errors } from '../common/api-error.js';
import { APP_CONFIG } from '../config.module.js';
import { DomainError } from '@roundup/domain';
import type { RoundUp } from '../generated/prisma/client.js';
import type { RoundUpStatus } from '../generated/prisma/enums.js';
import { PrismaService, type Tx } from '../infra/prisma.service.js';
import { LedgerService } from '../ledger/ledger.service.js';

const COUNTED: RoundUpStatus[] = ['PENDING', 'SWEPT', 'ROLLED_OVER'];
const UNSWEPT: RoundUpStatus[] = ['PENDING', 'ROLLED_OVER'];

const display = (cents: bigint) => ({ cents: centsToNumber(cents), display: formatCents(cents) });

@Injectable()
export class RoundUpsService {
  private readonly policy: RoundUpPolicy;

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly prisma: PrismaService,
    private readonly ledger: LedgerService,
    private readonly audit: AuditService,
    private readonly compliance: ComplianceService,
  ) {
    this.policy = {
      ...DEFAULT_ROUNDUP_POLICY,
      maxMultiplier: config.MAX_MULTIPLIER,
      // OPEN-QUESTION: Q5 — ZiG. The domain still excludes ZiG until conversion rules exist.
      acceptZwg: config.ACCEPT_ZWG_TRANSACTIONS,
    };
  }

  private week(at: Date): string {
    return weekKey(at, this.config.TZ_BUSINESS);
  }

  weeklyCapMaxCents(tier: number): bigint {
    return BigInt(
      tier >= 2 ? this.config.TIER2_WEEKLY_CAP_MAX_CENTS : this.config.TIER1_WEEKLY_CAP_MAX_CENTS,
    );
  }

  /** Serialise round-up decisions per user so concurrent webhooks can't overshoot the cap. */
  private async lockUser(tx: Tx, userId: string): Promise<void> {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${userId}, 42))`;
  }

  /**
   * Turn a stored partner transaction into a round-up (or a cancellation, for reversals).
   * Idempotent: a transaction already decided returns its recorded outcome.
   */
  async ingest(txnEventId: string): Promise<string> {
    return this.prisma.$transaction(async (tx) => {
      const evt = await tx.partnerTransactionEvent.findUniqueOrThrow({
        where: { id: txnEventId },
        include: { source: true, roundUp: true },
      });
      if (evt.outcome) return evt.outcome;
      const done = async (outcome: string) => {
        await tx.partnerTransactionEvent.update({
          where: { id: evt.id },
          data: { outcome, processedAt: new Date() },
        });
        return outcome;
      };

      const source = evt.source;
      if (!source) return done('SKIPPED_UNKNOWN_SOURCE');
      const txn = evt.raw as unknown as PartnerTransaction;
      const occurredAt = new Date(txn.occurredAt);
      if (source.status !== 'ACTIVE') return done('SKIPPED_SOURCE_INACTIVE');
      // Consent covers transactions from the moment of linking, not history.
      if (source.linkedAt && occurredAt < source.linkedAt) return done('SKIPPED_BEFORE_LINK');

      await this.lockUser(tx, source.userId);

      if (txn.kind === 'REVERSAL') return done(await this.reverse(tx, evt.partner, txn));

      // A reversal that arrived before its original cancels it up front.
      const earlyReversal = await tx.$queryRaw<{ n: bigint }[]>`
        SELECT count(*)::bigint AS n FROM partner_transaction_events
        WHERE partner = ${evt.partner} AND raw ->> 'reversesEventId' = ${txn.partnerEventId}`;
      if ((earlyReversal[0]?.n ?? 0n) > 0n) return done('SKIPPED_ALREADY_REVERSED');

      const settingsRow = await tx.roundUpSettings.findUniqueOrThrow({
        where: { userId: source.userId },
      });
      const settings: RoundUpSettings = {
        multiplier: settingsRow.multiplier,
        weeklyCapCents: settingsRow.weeklyCapCents,
        topupCents: settingsRow.topupCents,
        paused: settingsRow.paused,
      };
      const wk = this.week(occurredAt);
      const accrued = await tx.roundUp.aggregate({
        where: { userId: source.userId, weekKey: wk, status: { in: COUNTED } },
        _sum: { roundupCents: true },
      });
      const linked = await tx.paymentSource.findMany({
        where: { userId: source.userId, status: 'ACTIVE' },
        select: { partnerRef: true },
      });

      const domainTxn: TransactionEvent = {
        partnerEventId: txn.partnerEventId,
        sourceRef: source.partnerRef ?? '',
        direction: txn.direction,
        amountCents: BigInt(txn.amountCents),
        currency: txn.currency,
        kind: txn.kind,
        ...(txn.counterparty ? { counterpartyRef: txn.counterparty } : {}),
      };
      const decision = decideRoundUp(domainTxn, {
        settings,
        policy: this.policy,
        weekAccruedCents: accrued._sum.roundupCents ?? 0n,
        seenEventIds: new Set(),
        linkedSourceRefs: new Set(
          linked.map((l) => l.partnerRef).filter((r): r is string => Boolean(r)),
        ),
      });
      if (decision.kind === 'SKIP') return done(`SKIPPED_${decision.reason}`);

      const r = await tx.roundUp.create({
        data: {
          userId: source.userId,
          sourceId: source.id,
          txnEventId: evt.id,
          txnAmountCents: domainTxn.amountCents,
          roundupCents: decision.roundupCents,
          multiplier: decision.multiplier,
          weekKey: wk,
        },
      });
      await this.ledger.post(
        tx,
        postRoundUpAccrued(
          { journalId: randomUUID(), refType: 'ROUNDUP', refId: r.id },
          source.userId,
          r.roundupCents,
        ),
      );
      return done(decision.capped ? 'ROUNDUP_CREATED_CAPPED' : 'ROUNDUP_CREATED');
    });
  }

  private async reverse(tx: Tx, partner: string, txn: PartnerTransaction): Promise<string> {
    if (!txn.reversesEventId) return 'SKIPPED_REVERSAL_WITHOUT_ORIGINAL';
    const original = await tx.partnerTransactionEvent.findUnique({
      where: { partner_partnerEventId: { partner, partnerEventId: txn.reversesEventId } },
      include: { roundUp: true },
    });
    const r = original?.roundUp ?? null;
    // Part of a debit already sent to the partner: the money is moving, so the round-up stays.
    // OPEN-QUESTION: netting reversals against a later sweep (DECISIONS #55).
    if (r?.debitInstructionId) return 'REVERSAL_IN_SWEEP';
    const decision = decideReversal(
      r ? { status: r.status, roundupCents: r.roundupCents } : undefined,
    );
    if (decision.action === 'NONE') return `REVERSAL_${decision.reason}`;
    const moved = await tx.roundUp.updateMany({
      where: { id: r!.id, status: r!.status },
      data: { status: 'CANCELLED' },
    });
    if (moved.count !== 1) return 'REVERSAL_ALREADY_CANCELLED';
    await this.ledger.post(
      tx,
      postRoundUpCancelled(
        { journalId: randomUUID(), refType: 'ROUNDUP_REVERSED', refId: r!.id },
        r!.userId,
        r!.roundupCents,
      ),
    );
    return 'ROUNDUP_CANCELLED';
  }

  // ---------- Read side ----------

  async list(
    userId: string,
    status: RoundUpStatus | undefined,
    cursor: string | undefined,
    limit = 50,
  ) {
    let after: { createdAt: Date; id: string } | undefined;
    if (cursor) {
      try {
        const [ts, id] = Buffer.from(cursor, 'base64url').toString().split('|');
        after = { createdAt: new Date(ts!), id: id! };
        if (Number.isNaN(after.createdAt.getTime()) || !id) throw new Error('bad cursor');
      } catch {
        throw Errors.validation('Invalid cursor');
      }
    }
    const rows = await this.prisma.roundUp.findMany({
      where: {
        userId,
        ...(status ? { status } : {}),
        ...(after
          ? {
              OR: [
                { createdAt: { lt: after.createdAt } },
                { createdAt: after.createdAt, id: { lt: after.id } },
              ],
            }
          : {}),
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
    });
    const page = rows.slice(0, limit);
    const last = page.at(-1);
    return {
      items: page.map((r) => this.view(r)),
      nextCursor:
        rows.length > limit && last
          ? Buffer.from(`${last.createdAt.toISOString()}|${last.id}`).toString('base64url')
          : null,
    };
  }

  private view(r: RoundUp) {
    return {
      id: r.id,
      sourceId: r.sourceId,
      amountCents: centsToNumber(r.roundupCents),
      amountDisplay: formatCents(r.roundupCents),
      transactionAmountCents: centsToNumber(r.txnAmountCents),
      transactionAmountDisplay: formatCents(r.txnAmountCents),
      multiplier: r.multiplier,
      status: r.status,
      weekKey: r.weekKey,
      createdAt: r.createdAt.toISOString(),
    };
  }

  /** This week's pending, cap remaining and next sweep date (docs/API.md). */
  async summary(userId: string, now = new Date()) {
    const wk = this.week(now);
    const settings = await this.prisma.roundUpSettings.findUniqueOrThrow({ where: { userId } });
    const sum = (where: object) =>
      this.prisma.roundUp.aggregate({
        where: { userId, ...where },
        _sum: { roundupCents: true },
        _count: true,
      });
    const [thisWeekPending, thisWeekCounted, allUnswept] = await Promise.all([
      sum({ weekKey: wk, status: 'PENDING' }),
      sum({ weekKey: wk, status: { in: COUNTED } }),
      sum({ status: { in: UNSWEPT } }),
    ]);
    const counted = thisWeekCounted._sum.roundupCents ?? 0n;
    const capRemaining = settings.weeklyCapCents > counted ? settings.weeklyCapCents - counted : 0n;
    const pending = allUnswept._sum.roundupCents ?? 0n;
    const nextSweepAt = CronExpressionParser.parse(this.config.SWEEP_CRON, {
      tz: this.config.TZ_BUSINESS,
      currentDate: now,
    })
      .next()
      .toDate();
    const t = thisWeekPending._sum.roundupCents ?? 0n;
    return {
      weekKey: wk,
      thisWeekPendingCents: centsToNumber(t),
      thisWeekPendingDisplay: formatCents(t),
      thisWeekRoundUps: thisWeekPending._count,
      totalPendingCents: centsToNumber(pending),
      totalPendingDisplay: formatCents(pending),
      weeklyCapCents: centsToNumber(settings.weeklyCapCents),
      capRemainingCents: centsToNumber(capRemaining),
      capRemainingDisplay: formatCents(capRemaining),
      topupCents: centsToNumber(settings.topupCents),
      // What the next sweep would debit before minimum/tier checks (M6 applies those).
      nextSweepEstimateCents: centsToNumber(pending + settings.topupCents),
      nextSweepEstimateDisplay: formatCents(pending + settings.topupCents),
      multiplier: settings.multiplier,
      paused: settings.paused,
      nextSweepAt: nextSweepAt.toISOString(),
    };
  }

  // ---------- Settings ----------

  async getSettings(userId: string) {
    const [s, user] = await Promise.all([
      this.prisma.roundUpSettings.findUniqueOrThrow({ where: { userId } }),
      this.prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { kycTier: true } }),
    ]);
    return this.settingsView(s, user.kycTier);
  }

  private settingsView(
    s: {
      multiplier: number;
      weeklyCapCents: bigint;
      topupCents: bigint;
      paused: boolean;
      updatedAt: Date;
    },
    tier: number,
  ) {
    return {
      multiplier: s.multiplier,
      weeklyCapCents: centsToNumber(s.weeklyCapCents),
      weeklyCapDisplay: formatCents(s.weeklyCapCents),
      topupCents: centsToNumber(s.topupCents),
      topupDisplay: formatCents(s.topupCents),
      paused: s.paused,
      updatedAt: s.updatedAt.toISOString(),
      limits: {
        maxMultiplier: this.policy.maxMultiplier,
        maxWeeklyCap: display(this.weeklyCapMaxCents(tier)),
        topupRange: {
          min: display(this.policy.minTopupCents),
          max: display(this.policy.maxTopupCents),
        },
      },
    };
  }

  async updateSettings(userId: string, body: RoundUpSettingsBody, ip: string | null) {
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: { kycTier: true },
    });
    const next: RoundUpSettings = {
      multiplier: body.multiplier,
      weeklyCapCents: BigInt(body.weeklyCapCents),
      topupCents: BigInt(body.topupCents),
      paused: body.paused,
    };
    try {
      validateSettings(next, this.policy, this.weeklyCapMaxCents(user.kycTier as KycTier));
    } catch (err) {
      if (err instanceof DomainError) {
        throw new ApiError(HttpStatus.BAD_REQUEST, err.code, err.message);
      }
      throw err;
    }
    const updated = await this.prisma.$transaction(async (tx) => {
      const before = await tx.roundUpSettings.findUniqueOrThrow({ where: { userId } });
      const after = await tx.roundUpSettings.update({ where: { userId }, data: next });
      await this.audit.record(
        {
          actorType: 'USER',
          actorId: userId,
          action: 'ROUNDUP_SETTINGS_UPDATED',
          entity: 'RoundUpSettings',
          entityId: userId,
          before: {
            multiplier: before.multiplier,
            weeklyCapCents: before.weeklyCapCents,
            topupCents: before.topupCents,
            paused: before.paused,
          },
          after: {
            multiplier: after.multiplier,
            weeklyCapCents: after.weeklyCapCents,
            topupCents: after.topupCents,
            paused: after.paused,
          },
          ip,
        },
        tx,
      );
      return after;
    });
    await this.compliance.checkTopupNorm(userId, updated.topupCents);
    return this.settingsView(updated, user.kycTier);
  }
}
