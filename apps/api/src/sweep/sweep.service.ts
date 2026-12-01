import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import type { FundAdapter, WalletAdapter } from '@roundup/adapters';
import {
  allocateUnits,
  businessDate,
  businessMonthStart,
  createJournal,
  debitAttemptKey,
  formatCents,
  formatUnits,
  type KycTier,
  onDebitFailed,
  parsePrice,
  parseUnits,
  planUserSweep,
  postDebitSucceeded,
  postUnitsAllocated,
  SweepBatchMachine,
  type SweepBatchStatus,
  sweepIdempotencyKey,
  systemAccount,
  tierRemainingCents,
  userAccount,
  weekKey,
} from '@roundup/domain';
import type { AppConfig } from '@roundup/shared';
import { HttpStatus } from '@nestjs/common';
import { ApiError, Errors } from '../common/api-error.js';
import {
  type AdapterRegistry,
  FUND_ADAPTER,
  WALLET_ADAPTERS,
} from '../adapters/adapters.module.js';
import { AuditService } from '../audit/audit.service.js';
import { ComplianceService } from '../compliance/compliance.service.js';
import { mapLimit } from '../common/concurrency.js';
import { APP_CONFIG } from '../config.module.js';
import { Prisma } from '../generated/prisma/client.js';
import type { DebitInstruction, OutboxMessage, SweepBatch } from '../generated/prisma/client.js';
import { FundService } from '../fund/fund.service.js';
import { FieldCryptoService } from '../infra/field-crypto.service.js';
import { PrismaService, type Tx } from '../infra/prisma.service.js';
import { LedgerService } from '../ledger/ledger.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { OutboxService } from '../outbox/outbox.service.js';

export const OUTBOX_WALLET_DEBIT = 'WALLET_DEBIT';
export const OUTBOX_FUND_SUBSCRIPTION = 'FUND_SUBSCRIPTION';

const IN_FLIGHT = ['PENDING', 'SENT'] as const;
/** Users allocated per transaction when a fund order is confirmed. */
const ALLOCATION_CHUNK = 2000;
const FINAL = ['SUCCEEDED', 'ROLLED_OVER'] as const;

/** Thrown when a partner result arrives before we recorded the request; the queue retries. */
class NotReadyYet extends Error {}

type PlanOutcome = {
  userId: string;
  action: 'DEBIT' | 'ROLL_OVER' | 'SKIPPED';
  reason?: string;
  amountCents?: bigint;
};

/**
 * Weekly sweep (ARCHITECTURE.md flow B). Money never touches a platform account: partners debit
 * users straight into the fund's collection account; we record instructions and results.
 *
 *   batch (one per business week) → plan each user (round-ups + top-up, min, tier limit, pause)
 *   → debit instructions via outbox → debit results (webhook) → retry once after 24h, then roll over
 *   → when no debit is in flight: one subscription order for the successful debits
 *   → order confirmed (webhook): allocate units exactly, post ledger, notify → close batch.
 *
 * Every step is idempotent and re-runnable: re-running a batch never creates a second debit.
 */
@Injectable()
export class SweepService implements OnModuleInit {
  /** Users allocated per transaction (smaller in tests that interrupt an allocation). */
  allocationChunk = ALLOCATION_CHUNK;
  private readonly logger = new Logger('Sweep');

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly prisma: PrismaService,
    private readonly ledger: LedgerService,
    private readonly audit: AuditService,
    private readonly compliance: ComplianceService,
    private readonly notifications: NotificationsService,
    private readonly crypto: FieldCryptoService,
    private readonly outbox: OutboxService,
    @Inject(WALLET_ADAPTERS) private readonly wallets: AdapterRegistry<WalletAdapter>,
    @Inject(FUND_ADAPTER) private readonly fund: FundAdapter,
    private readonly funds: FundService,
  ) {}

  onModuleInit(): void {
    this.outbox.register(OUTBOX_WALLET_DEBIT, (m) => this.sendDebit(m));
    this.outbox.register(OUTBOX_FUND_SUBSCRIPTION, (m) => this.sendSubscription(m));
  }

  private lock(tx: Tx, key: string): Promise<number> {
    return tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 42))`;
  }

  private walletFor(provider: string): WalletAdapter {
    for (const a of this.wallets.values()) if (a.provider === provider) return a;
    throw new Error(`no wallet adapter for ${provider}`);
  }

  // ======================= 1. Batch + planning =======================

  /** Create (or resume) the batch for the business week of `now` and plan every user. */
  async runWeeklySweep(now: Date = new Date()) {
    const wk = weekKey(now, this.config.TZ_BUSINESS);
    let batch = await this.batchFor(wk, now);

    const outcomes: PlanOutcome[] = [];
    if (batch.status === 'OPEN') {
      // Users are independent (each plan locks only that user), so plan several at once.
      const b = batch;
      outcomes.push(
        ...(await mapLimit(await this.candidates(b.id), this.config.SWEEP_PLAN_CONCURRENCY, (id) =>
          this.planUser(b, id, now),
        )),
      );
      await this.prisma.sweepBatch.updateMany({
        where: { id: batch.id, status: 'OPEN' },
        data: {
          status: SweepBatchMachine.transition('OPEN', 'DEBITING'),
          totals: this.totals(outcomes),
        },
      });
      batch = await this.prisma.sweepBatch.findUniqueOrThrow({ where: { id: batch.id } });
      await this.audit.record({
        actorType: 'SYSTEM',
        action: 'SWEEP_BATCH_PLANNED',
        entity: 'SweepBatch',
        entityId: batch.id,
        after: batch.totals,
      });
    }
    this.outbox.kick();
    await this.maybeOrder(batch.id);
    return this.prisma.sweepBatch.findUniqueOrThrow({ where: { id: batch.id } });
  }

  /** One batch per business week. Concurrent runs race on the unique week key; the loser re-reads. */
  private async batchFor(wk: string, now: Date): Promise<SweepBatch> {
    try {
      return await this.prisma.sweepBatch.upsert({
        where: { weekKey: wk },
        update: {},
        create: { weekKey: wk, scheduledFor: now },
      });
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        return this.prisma.sweepBatch.findUniqueOrThrow({ where: { weekKey: wk } });
      }
      throw err;
    }
  }

  private totals(outcomes: PlanOutcome[]) {
    const debits = outcomes.filter((o) => o.action === 'DEBIT');
    return {
      users: outcomes.length,
      debits: debits.length,
      rolledOver: outcomes.filter((o) => o.action === 'ROLL_OVER').length,
      instructedCents: debits.reduce((a, o) => a + (o.amountCents ?? 0n), 0n).toString(),
    };
  }

  /** Users with something to sweep who have no instruction in this batch yet. */
  private async candidates(batchId: string): Promise<string[]> {
    const rows = await this.prisma.$queryRaw<{ user_id: string }[]>`
      SELECT DISTINCT u.id AS user_id FROM users u
      WHERE u.status = 'ACTIVE'
        AND NOT EXISTS (SELECT 1 FROM debit_instructions d WHERE d.batch_id = ${batchId}::uuid AND d.user_id = u.id)
        AND (
          EXISTS (SELECT 1 FROM roundups r WHERE r.user_id = u.id
                  AND r.status IN ('PENDING', 'ROLLED_OVER') AND r.debit_instruction_id IS NULL)
          OR EXISTS (SELECT 1 FROM roundup_settings s WHERE s.user_id = u.id AND s.topup_cents > 0)
        )
      ORDER BY u.id`;
    return rows.map((r) => r.user_id);
  }

  private async planUser(batch: SweepBatch, userId: string, now: Date): Promise<PlanOutcome> {
    const result = await this.prisma.$transaction(async (tx) => {
      await this.lock(tx, `user:${userId}`);
      const existing = await tx.debitInstruction.findUnique({
        where: { batchId_userId: { batchId: batch.id, userId } },
      });
      if (existing) return { userId, action: 'SKIPPED' as const, reason: 'ALREADY_PLANNED' };

      const [user, settings, source, roundUps] = await Promise.all([
        tx.user.findUniqueOrThrow({ where: { id: userId } }),
        tx.roundUpSettings.findUniqueOrThrow({ where: { userId } }),
        // Primary source = earliest linked active source (DECISIONS.md).
        tx.paymentSource.findFirst({
          where: { userId, status: 'ACTIVE' },
          orderBy: [{ linkedAt: 'asc' }, { id: 'asc' }],
          include: { mandate: true },
        }),
        tx.roundUp.findMany({
          where: { userId, status: { in: ['PENDING', 'ROLLED_OVER'] }, debitInstructionId: null },
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        }),
      ]);
      const rollOver = async (reason: string) => {
        if (roundUps.length) {
          await tx.roundUp.updateMany({
            where: { id: { in: roundUps.map((r) => r.id) } },
            data: { status: 'ROLLED_OVER' },
          });
        }
        return { userId, action: 'ROLL_OVER' as const, reason };
      };
      if (!source?.partnerRef || !source.mandate?.partnerRef) return rollOver('NO_ACTIVE_SOURCE');

      // OPEN-QUESTION: Q7 — tier monthly limits. Count everything instructed this business month.
      const invested = await tx.debitInstruction.aggregate({
        where: {
          userId,
          status: { in: ['PENDING', 'SENT', 'SUCCEEDED', 'RETRY_SCHEDULED'] },
          createdAt: { gte: businessMonthStart(now, this.config.TZ_BUSINESS) },
        },
        _sum: { amountCents: true },
      });
      const plan = planUserSweep({
        roundUps: roundUps.map((r) => ({ id: r.id, cents: r.roundupCents })),
        topupCents: settings.topupCents,
        minSweepCents: BigInt(this.config.MIN_SWEEP_CENTS),
        tierRemainingCents: tierRemainingCents(
          user.kycTier as KycTier,
          invested._sum.amountCents ?? 0n,
          this.compliance.tierPolicy,
        ),
        paused: settings.paused,
      });
      // AML: "monthly investment exceeding tier limit → block + alert" (the plan already blocks).
      if (
        (plan.action === 'ROLL_OVER' && plan.reason === 'TIER_LIMIT_REACHED') ||
        (plan.action === 'DEBIT' && plan.limitedByTier)
      ) {
        await this.compliance.raiseAlert(
          userId,
          'TIER_LIMIT_EXCEEDED',
          { batchId: batch.id, kycTier: user.kycTier },
          tx,
        );
      }
      if (plan.action === 'ROLL_OVER') return rollOver(plan.reason);

      const instruction = await tx.debitInstruction.create({
        data: {
          batchId: batch.id,
          userId,
          sourceId: source.id,
          amountCents: plan.amountCents,
          roundupPortionCents: plan.roundupPortionCents,
          idempotencyKey: sweepIdempotencyKey(batch.id, userId),
        },
      });
      if (plan.includedIds.length) {
        await tx.roundUp.updateMany({
          where: { id: { in: [...plan.includedIds] } },
          data: { debitInstructionId: instruction.id },
        });
      }
      if (plan.carriedIds.length) {
        await tx.roundUp.updateMany({
          where: { id: { in: [...plan.carriedIds] } },
          data: { status: 'ROLLED_OVER' },
        });
      }
      await this.outbox.enqueue(tx, OUTBOX_WALLET_DEBIT, instruction.id, { attempt: 1 });
      await this.audit.record(
        {
          actorType: 'SYSTEM',
          action: 'DEBIT_INSTRUCTED',
          entity: 'DebitInstruction',
          entityId: instruction.id,
          after: {
            userId,
            amountCents: plan.amountCents,
            roundupPortionCents: plan.roundupPortionCents,
            topupPortionCents: plan.topupPortionCents,
            limitedByTier: plan.limitedByTier,
            batchId: batch.id,
          },
        },
        tx,
      );
      return { userId, action: 'DEBIT' as const, amountCents: plan.amountCents };
    });
    return result;
  }

  // ======================= 2. Debits =======================

  /** Outbox handler: ask the wallet partner to debit the user into the fund collection account. */
  private async sendDebit(msg: OutboxMessage): Promise<void> {
    const attempt = Number((msg.payload as { attempt?: number }).attempt ?? 1);
    const instr = await this.prisma.debitInstruction.findUniqueOrThrow({
      where: { id: msg.refId },
      include: { source: { include: { mandate: true } } },
    });
    // Already sent for this attempt (redelivered message) → nothing to do.
    if (instr.attempts >= attempt || !['PENDING', 'RETRY_SCHEDULED'].includes(instr.status)) return;
    const src = instr.source;
    if (src.status !== 'ACTIVE' || !src.partnerRef || !src.mandate?.partnerRef) {
      await this.recordFailure(instr.id, attempt, null, 'SOURCE_INACTIVE');
      return;
    }
    const res = await this.walletFor(src.provider).requestDebit({
      sourceRef: src.partnerRef,
      mandateRef: src.mandate.partnerRef,
      amountCents: Number(instr.amountCents),
      idempotencyKey: debitAttemptKey(instr.idempotencyKey, attempt),
      destination: 'FUND_COLLECTION', // rule 4: no custody — the partner pays the fund directly
      reference: instr.batchId,
    });
    if (res.status === 'REJECTED') {
      await this.recordFailure(instr.id, attempt, res.partnerRef, 'REJECTED');
      return;
    }
    await this.prisma.debitInstruction.updateMany({
      where: { id: instr.id, status: { in: ['PENDING', 'RETRY_SCHEDULED'] } },
      data: { status: 'SENT', partnerRef: res.partnerRef, attempts: attempt },
    });
  }

  /** Debit result from the partner (webhook). Idempotent; stale results are ignored. */
  async onDebitResult(
    partnerRef: string,
    idempotencyKey: string | undefined,
    status: 'SUCCEEDED' | 'FAILED',
    reason?: string,
  ): Promise<string> {
    const instr =
      (await this.prisma.debitInstruction.findFirst({ where: { partnerRef } })) ??
      (idempotencyKey
        ? await this.prisma.debitInstruction.findUnique({
            where: { idempotencyKey: idempotencyKey.replace(/:retry\d+$/, '') },
          })
        : null);
    if (!instr) throw new NotReadyYet('debit instruction not found for result (will retry)');
    if ((FINAL as readonly string[]).includes(instr.status)) return 'ALREADY_FINAL';
    if (instr.status !== 'SENT') {
      if (instr.status === 'RETRY_SCHEDULED' || instr.status === 'FAILED') return 'STALE_RESULT';
      throw new NotReadyYet('debit not yet recorded as sent (will retry)');
    }
    if (instr.partnerRef !== partnerRef) return 'STALE_RESULT';

    if (status === 'FAILED') {
      await this.recordFailure(instr.id, instr.attempts, partnerRef, reason ?? 'FAILED');
      return 'DEBIT_FAILED';
    }

    await this.prisma.$transaction(async (tx) => {
      await this.lock(tx, `user:${instr.userId}`);
      const moved = await tx.debitInstruction.updateMany({
        where: { id: instr.id, status: 'SENT', partnerRef },
        data: { status: 'SUCCEEDED', failureReason: null },
      });
      if (moved.count !== 1) return;
      await tx.roundUp.updateMany({
        where: { debitInstructionId: instr.id },
        data: { status: 'SWEPT', sweepBatchId: instr.batchId },
      });
      await this.ledger.post(
        tx,
        postDebitSucceeded(
          { journalId: randomUUID(), refType: 'DEBIT_INSTRUCTION', refId: instr.id },
          instr.userId,
          instr.amountCents,
          instr.roundupPortionCents,
        ),
      );
      await this.audit.record(
        {
          actorType: 'SYSTEM',
          action: 'DEBIT_SUCCEEDED',
          entity: 'DebitInstruction',
          entityId: instr.id,
          after: { amountCents: instr.amountCents, partnerRef },
        },
        tx,
      );
    });
    await this.maybeOrder(instr.batchId);
    return 'DEBIT_SUCCEEDED';
  }

  /** Failed attempt: retry once after DEBIT_RETRY_HOURS, then roll the round-ups over (PRD §4). */
  private async recordFailure(
    instructionId: string,
    attempt: number,
    partnerRef: string | null,
    reason: string,
  ): Promise<void> {
    const outcome = await this.prisma.$transaction(async (tx) => {
      const instr = await tx.debitInstruction.findUniqueOrThrow({ where: { id: instructionId } });
      await this.lock(tx, `user:${instr.userId}`);
      if ((FINAL as readonly string[]).includes(instr.status)) return null;
      // A failure for an attempt we've already handled (e.g. a duplicate webhook) is stale.
      if (instr.status === 'RETRY_SCHEDULED' && attempt <= instr.attempts) return null;
      const next = onDebitFailed(Math.max(attempt, 1), new Date(), this.config.DEBIT_RETRY_HOURS);
      if (next.next === 'RETRY_SCHEDULED') {
        await tx.debitInstruction.update({
          where: { id: instr.id },
          data: {
            status: 'RETRY_SCHEDULED',
            failureReason: reason,
            attempts: attempt,
            retryAt: next.retryAt,
            ...(partnerRef ? { partnerRef } : {}),
          },
        });
        await this.outbox.enqueue(
          tx,
          OUTBOX_WALLET_DEBIT,
          instr.id,
          { attempt: attempt + 1 },
          next.retryAt,
        );
      } else {
        await tx.debitInstruction.update({
          where: { id: instr.id },
          data: { status: 'ROLLED_OVER', failureReason: reason, attempts: attempt, retryAt: null },
        });
        // Round-ups go back to the pool for next week's sweep.
        await tx.roundUp.updateMany({
          where: { debitInstructionId: instr.id },
          data: { status: 'ROLLED_OVER', debitInstructionId: null },
        });
      }
      await this.audit.record(
        {
          actorType: 'SYSTEM',
          action:
            next.next === 'RETRY_SCHEDULED'
              ? 'DEBIT_FAILED_RETRY_SCHEDULED'
              : 'DEBIT_FAILED_ROLLED_OVER',
          entity: 'DebitInstruction',
          entityId: instr.id,
          after: { attempt, reason },
        },
        tx,
      );
      return { instr, next: next.next };
    });
    if (!outcome) return;
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: outcome.instr.userId } });
    await this.notifications.sendSms({
      userId: user.id,
      phone: this.crypto.decrypt(user.phoneEnc),
      template: 'DEBIT_FAILED',
      vars: {
        amount: formatCents(outcome.instr.amountCents),
        next: outcome.next === 'RETRY_SCHEDULED' ? 'RETRY_TOMORROW' : 'ROLLED_OVER',
      },
    });
    await this.maybeOrder(outcome.instr.batchId);
  }

  // ======================= 3. Fund order =======================

  /**
   * When no debit is in flight, order the successful, not-yet-ordered debits as one subscription.
   * Retried debits that succeed later produce a further ("late") order. Closes the batch when
   * everything is final and allocated. Serialised per batch.
   */
  async maybeOrder(batchId: string): Promise<string> {
    // Fast path without the batch lock: while debits are in flight (most of a sweep), there is
    // nothing to do. Every debit result calls this; 100,000 of them must not queue on the lock.
    // Re-checked under the lock below, so a stale answer here only means "check again later",
    // and the last debit result to finish always sees none in flight.
    const busy = await this.prisma.debitInstruction.findFirst({
      where: { batchId, status: { in: [...IN_FLIGHT] } },
      select: { id: true },
    });
    if (busy) return 'NO_ORDER';
    const created = await this.prisma.$transaction(async (tx) => {
      await this.lock(tx, `batch:${batchId}`);
      const batch = await tx.sweepBatch.findUniqueOrThrow({ where: { id: batchId } });
      if (batch.status === 'OPEN' || batch.status === 'CLOSED') return null;
      // Called after every debit result, so this must not scan the batch: an indexed probe.
      const inFlight = await tx.debitInstruction.findFirst({
        where: { batchId, status: { in: [...IN_FLIGHT] } },
        select: { id: true },
      });
      if (inFlight) return null;

      // Lock the successful, unordered debits so the order covers exactly these rows.
      const ready = await tx.$queryRaw<{ id: string; amount_cents: bigint }[]>`
        SELECT id, amount_cents FROM debit_instructions
        WHERE batch_id = ${batchId}::uuid AND status = 'SUCCEEDED' AND fund_order_id IS NULL
        FOR UPDATE`;
      if (ready.length > 0) {
        const fund = await this.funds.activeFund();
        const seq = (await tx.fundOrder.count({ where: { sweepBatchId: batchId } })) + 1;
        const amount = ready.reduce((a, d) => a + d.amount_cents, 0n);
        const order = await tx.fundOrder.create({
          data: {
            fundId: fund.id,
            sweepBatchId: batchId,
            type: 'SUBSCRIPTION',
            amountCents: amount,
            idempotencyKey: `sub:${batchId}:${seq}`,
          },
        });
        const readyIds = ready.map((d) => d.id);
        await tx.$executeRaw`
          UPDATE debit_instructions SET fund_order_id = ${order.id}::uuid, updated_at = now()
          WHERE id = ANY(${readyIds}::uuid[])`;
        await this.outbox.enqueue(tx, OUTBOX_FUND_SUBSCRIPTION, order.id);
        await this.moveBatch(tx, batch.status, 'ORDERING', batchId);
        await this.audit.record(
          {
            actorType: 'SYSTEM',
            action: 'FUND_ORDER_CREATED',
            entity: 'FundOrder',
            entityId: order.id,
            after: { amountCents: amount, debits: ready.length, batchId },
          },
          tx,
        );
        return order.id;
      }

      const allFinal = !(await tx.debitInstruction.findFirst({
        where: { batchId, status: { notIn: [...FINAL] } },
        select: { id: true },
      }));
      const orders = await tx.fundOrder.findMany({ where: { sweepBatchId: batchId } });
      // Orders superseded by an ops resubmission no longer carry any debit and don't block closing.
      const live = new Set(
        (
          await tx.debitInstruction.groupBy({
            by: ['fundOrderId'],
            where: { batchId, fundOrderId: { not: null } },
          })
        ).map((g) => g.fundOrderId),
      );
      const ordersDone = orders
        .filter((o) => live.has(o.id))
        .every((o) => o.status === 'CONFIRMED');
      if (
        allFinal &&
        ordersDone &&
        (batch.status === 'ALLOCATED' || (batch.status === 'DEBITING' && orders.length === 0))
      ) {
        await this.moveBatch(tx, batch.status, 'CLOSED', batchId);
        await this.audit.record(
          {
            actorType: 'SYSTEM',
            action: 'SWEEP_BATCH_CLOSED',
            entity: 'SweepBatch',
            entityId: batchId,
          },
          tx,
        );
      }
      return null;
    });
    if (created) this.outbox.kick();
    return created ? 'ORDER_CREATED' : 'NO_ORDER';
  }

  private async moveBatch(
    tx: Tx,
    from: SweepBatchStatus,
    to: SweepBatchStatus,
    id: string,
  ): Promise<void> {
    if (from === to) return;
    SweepBatchMachine.transition(from, to);
    await tx.sweepBatch.update({ where: { id }, data: { status: to } });
  }

  /** Outbox handler: submit the subscription to the fund manager (idempotent by key). */
  private async sendSubscription(msg: OutboxMessage): Promise<void> {
    const order = await this.prisma.fundOrder.findUniqueOrThrow({ where: { id: msg.refId } });
    if (order.status !== 'CREATED') return;
    const res = await this.fund.submitSubscription({
      amountCents: Number(order.amountCents),
      idempotencyKey: order.idempotencyKey,
      batchRef: order.sweepBatchId ?? order.id,
    });
    await this.prisma.fundOrder.updateMany({
      where: { id: order.id, status: 'CREATED' },
      data: { status: 'SUBMITTED', partnerRef: res.partnerRef },
    });
  }

  /**
   * Fund confirmed units at a price → allocate to users exactly, post ledger, notify.
   *
   * Built for a whole week's batch (100,000+ users, docs/LOAD_TEST.md): the order is confirmed
   * in one short transaction, then allocations are written in chunks, each its own transaction
   * under the batch lock. The split is computed from the stored order (units) and its debits, so
   * it is the same on every run: if processing stops part-way, the redelivered or retried event
   * resumes with the users not yet allocated.
   */
  async onOrderConfirmed(
    fundId: string,
    partnerRef: string,
    units: string,
    price: string,
  ): Promise<string> {
    const order = await this.prisma.fundOrder.findFirst({ where: { fundId, partnerRef } });
    if (!order) throw new NotReadyYet('fund order not found for confirmation (will retry)');
    if (order.type !== 'SUBSCRIPTION') return 'NOT_A_SUBSCRIPTION'; // redemptions: M7
    if (order.status !== 'SUBMITTED' && order.status !== 'CONFIRMED')
      throw new NotReadyYet(`order is ${order.status} (will retry)`);

    if (order.status === 'SUBMITTED') {
      const issued = parseUnits(units);
      const unitPrice = parsePrice(price);
      await this.prisma.$transaction(async (tx) => {
        await this.lock(tx, `batch:${order.sweepBatchId}`);
        const moved = await tx.fundOrder.updateMany({
          where: { id: order.id, status: 'SUBMITTED' },
          data: {
            status: 'CONFIRMED',
            units: formatUnits(issued),
            price: unitPrice,
            confirmedAt: new Date(),
          },
        });
        if (moved.count !== 1) return;
        const priceDate = new Date(
          `${businessDate(new Date(), this.config.TZ_BUSINESS)}T00:00:00Z`,
        );
        // The price the fund actually dealt at is authoritative for the day: it replaces any
        // earlier (e.g. published or seeded) price, so valuations match what users can redeem.
        await tx.fundPrice.upsert({
          where: { fundId_priceDate: { fundId, priceDate } },
          update: { pricePerUnit: unitPrice, source: 'FUND_ORDER' },
          create: { fundId, priceDate, pricePerUnit: unitPrice, source: 'FUND_ORDER' },
        });
        await this.audit.record(
          {
            actorType: 'SYSTEM',
            action: 'FUND_ORDER_CONFIRMED',
            entity: 'FundOrder',
            entityId: order.id,
            after: { units: formatUnits(issued), price: unitPrice },
          },
          tx,
        );
      });
    }
    const allocated = await this.allocate(order.id);
    if (order.sweepBatchId) await this.maybeOrder(order.sweepBatchId);
    return allocated > 0 ? 'UNITS_ALLOCATED' : 'ALREADY_CONFIRMED';
  }

  /**
   * Finish allocations left incomplete (e.g. a worker stopped mid-way). Run by the daily
   * reconciliation; normally there is nothing to do. Returns users allocated.
   */
  async resumeAllocations(): Promise<number> {
    const incomplete = await this.prisma.$queryRaw<{ id: string; sweep_batch_id: string | null }[]>`
      SELECT o.id, o.sweep_batch_id FROM fund_orders o
      WHERE o.type = 'SUBSCRIPTION' AND o.status = 'CONFIRMED'
        AND (SELECT count(*) FROM debit_instructions d WHERE d.fund_order_id = o.id)
          > (SELECT count(*) FROM unit_allocations a WHERE a.fund_order_id = o.id)`;
    let n = 0;
    for (const o of incomplete) {
      n += await this.allocate(o.id);
      if (o.sweep_batch_id) await this.maybeOrder(o.sweep_batch_id);
    }
    return n;
  }

  /** Allocate a confirmed order's units to its users (resumable). Returns users newly allocated. */
  private async allocate(orderId: string): Promise<number> {
    const order = await this.prisma.fundOrder.findUniqueOrThrow({ where: { id: orderId } });
    if (order.status !== 'CONFIRMED' || order.units === null) return 0;
    const debits = await this.prisma.debitInstruction.findMany({
      where: { fundOrderId: order.id },
      orderBy: { userId: 'asc' },
      select: { userId: true, amountCents: true },
    });
    const allocs = allocateUnits(debits, parseUnits(order.units.toFixed(6)));
    const done = new Set(
      (
        await this.prisma.unitAllocation.findMany({
          where: { fundOrderId: order.id },
          select: { userId: true },
        })
      ).map((a) => a.userId),
    );
    const todo = allocs.filter((a) => !done.has(a.userId));

    let newly = 0;
    for (let i = 0; i < todo.length; i += this.allocationChunk) {
      const chunk = todo.slice(i, i + this.allocationChunk);
      const written = await this.prisma.$transaction(
        async (tx) => {
          await this.lock(tx, `batch:${order.sweepBatchId}`);
          // Re-check under the lock: another worker may have written this chunk meanwhile.
          const already = new Set(
            (
              await tx.unitAllocation.findMany({
                where: { fundOrderId: order.id, userId: { in: chunk.map((a) => a.userId) } },
                select: { userId: true },
              })
            ).map((a) => a.userId),
          );
          const fresh = chunk.filter((a) => !already.has(a.userId));
          if (fresh.length === 0) return [];
          await tx.unitAllocation.createMany({
            data: fresh.map((a) => ({
              fundOrderId: order.id,
              userId: a.userId,
              amountCents: a.amountCents,
              units: formatUnits(a.units),
            })),
          });
          await this.ledger.postMany(
            tx,
            fresh.map((a) => {
              const ref = { journalId: randomUUID(), refType: 'UNIT_ALLOCATION', refId: order.id };
              return a.units > 0n
                ? postUnitsAllocated(ref, a.userId, a.amountCents, a.units)
                : // Dust (no whole micro-unit): clear the cash leg only.
                  createJournal({
                    ...ref,
                    postings: [
                      {
                        account: userAccount(a.userId, 'IN_TRANSIT_TO_FUND'),
                        amount: -a.amountCents,
                      },
                      { account: systemAccount('EXTERNAL_USER_FUNDS'), amount: a.amountCents },
                    ],
                  });
            }),
          );
          return fresh;
        },
        { timeout: 60_000 },
      );
      newly += written.length;
      await this.notifyInvested(written);
    }

    if (newly > 0 || todo.length === 0) {
      await this.prisma.$transaction(async (tx) => {
        await this.lock(tx, `batch:${order.sweepBatchId}`);
        const batch = order.sweepBatchId
          ? await tx.sweepBatch.findUniqueOrThrow({ where: { id: order.sweepBatchId } })
          : null;
        if (batch && batch.status === 'ORDERING') {
          await this.moveBatch(tx, batch.status, 'ALLOCATED', batch.id);
        }
        if (newly > 0) {
          await this.audit.record(
            {
              actorType: 'SYSTEM',
              action: 'UNITS_ALLOCATED',
              entity: 'FundOrder',
              entityId: order.id,
              after: { users: allocs.length, units: order.units!.toFixed(6) },
            },
            tx,
          );
        }
      });
    }
    return newly;
  }

  /** "Your round-ups were invested" SMS for each newly allocated user (bounded concurrency). */
  private async notifyInvested(
    allocs: readonly { userId: string; amountCents: bigint; units: bigint }[],
  ): Promise<void> {
    if (allocs.length === 0) return;
    const users = new Map(
      (
        await this.prisma.user.findMany({
          where: { id: { in: allocs.map((a) => a.userId) } },
          select: { id: true, phoneEnc: true },
        })
      ).map((u) => [u.id, u.phoneEnc]),
    );
    await mapLimit(allocs, this.config.NOTIFY_CONCURRENCY, async (a) => {
      const phoneEnc = users.get(a.userId);
      if (!phoneEnc) return;
      await this.notifications.sendSms({
        userId: a.userId,
        phone: this.crypto.decrypt(phoneEnc),
        template: 'SWEEP_INVESTED',
        vars: { amount: formatCents(a.amountCents), units: formatUnits(a.units) },
      });
    });
  }

  /** Fund refused the order. Money is at the fund's collection account; ops must resolve (M8). */
  async onOrderRejected(fundId: string, partnerRef: string, reason?: string): Promise<string> {
    const order = await this.prisma.fundOrder.findFirst({ where: { fundId, partnerRef } });
    if (!order) throw new NotReadyYet('fund order not found for rejection (will retry)');
    if (order.status === 'REJECTED') return 'ALREADY_REJECTED';
    await this.prisma.$transaction(async (tx) => {
      await tx.fundOrder.update({ where: { id: order.id }, data: { status: 'REJECTED' } });
      await this.audit.record(
        {
          actorType: 'SYSTEM',
          action: 'FUND_ORDER_REJECTED',
          entity: 'FundOrder',
          entityId: order.id,
          after: { reason: reason ?? null },
        },
        tx,
      );
    });
    this.logger.error(
      `Fund order ${order.id} rejected (${reason ?? 'no reason'}); needs ops action`,
    );
    return 'ORDER_REJECTED';
  }

  async onPricePublished(fundId: string, priceDate: string, pricePerUnit: string): Promise<string> {
    await this.prisma.fundPrice.upsert({
      where: { fundId_priceDate: { fundId, priceDate: new Date(`${priceDate}T00:00:00Z`) } },
      update: { pricePerUnit: parsePrice(pricePerUnit), source: 'FUND_WEBHOOK' },
      create: {
        fundId,
        priceDate: new Date(`${priceDate}T00:00:00Z`),
        pricePerUnit: parsePrice(pricePerUnit),
        source: 'FUND_WEBHOOK',
      },
    });
    return 'PRICE_STORED';
  }

  // ======================= Ops actions (reason required, audited) =======================

  /** Send a debit that is waiting for its scheduled retry now, instead of after 24 h. */
  async retryDebitNow(
    batchId: string,
    debitId: string,
    reason: string,
    adminId: string,
    ip: string | null,
  ) {
    const d = await this.prisma.debitInstruction.findFirst({ where: { id: debitId, batchId } });
    if (!d) throw new ApiError(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'Debit not found in this batch');
    if (d.status !== 'RETRY_SCHEDULED')
      throw Errors.conflict('NOT_RETRYABLE', `Debit is ${d.status}`);
    await this.prisma.$transaction(async (tx) => {
      const moved = await tx.outboxMessage.updateMany({
        where: { kind: OUTBOX_WALLET_DEBIT, refId: d.id, status: 'PENDING' },
        data: { nextAttemptAt: new Date() },
      });
      if (moved.count === 0)
        throw Errors.conflict('NOT_RETRYABLE', 'No pending retry for this debit');
      await tx.debitInstruction.update({ where: { id: d.id }, data: { retryAt: new Date() } });
      await this.audit.record(
        {
          actorType: 'ADMIN',
          actorId: adminId,
          action: 'DEBIT_RETRY_FORCED',
          entity: 'DebitInstruction',
          entityId: d.id,
          after: { reason },
          ip,
        },
        tx,
      );
    });
    this.outbox.kick();
    return { id: d.id, status: 'RETRY_SCHEDULED', retryAt: new Date().toISOString() };
  }

  /**
   * Re-submit a subscription the fund rejected: a new order (new idempotency key) for the same
   * debits. Use only after the cause is fixed with the fund manager.
   */
  async resubmitOrder(
    batchId: string,
    orderId: string,
    reason: string,
    adminId: string,
    ip: string | null,
  ) {
    const created = await this.prisma.$transaction(async (tx) => {
      await this.lock(tx, `batch:${batchId}`);
      const old = await tx.fundOrder.findFirst({
        where: { id: orderId, sweepBatchId: batchId, type: 'SUBSCRIPTION' },
      });
      if (!old)
        throw new ApiError(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'Order not found in this batch');
      if (old.status !== 'REJECTED')
        throw Errors.conflict('NOT_RESUBMITTABLE', `Order is ${old.status}`);
      const seq = (await tx.fundOrder.count({ where: { sweepBatchId: batchId } })) + 1;
      const order = await tx.fundOrder.create({
        data: {
          fundId: old.fundId,
          sweepBatchId: batchId,
          type: 'SUBSCRIPTION',
          amountCents: old.amountCents,
          idempotencyKey: `sub:${batchId}:${seq}`,
        },
      });
      await tx.debitInstruction.updateMany({
        where: { fundOrderId: old.id },
        data: { fundOrderId: order.id },
      });
      await this.outbox.enqueue(tx, OUTBOX_FUND_SUBSCRIPTION, order.id);
      await this.audit.record(
        {
          actorType: 'ADMIN',
          actorId: adminId,
          action: 'FUND_ORDER_RESUBMITTED',
          entity: 'FundOrder',
          entityId: order.id,
          before: { rejectedOrderId: old.id },
          after: { reason },
          ip,
        },
        tx,
      );
      return order;
    });
    this.outbox.kick();
    return { id: created.id, status: created.status, idempotencyKey: created.idempotencyKey };
  }

  // ======================= Admin views =======================

  async listBatches() {
    const batches = await this.prisma.sweepBatch.findMany({
      orderBy: { scheduledFor: 'desc' },
      take: 52,
    });
    return batches.map((b) => ({
      id: b.id,
      weekKey: b.weekKey,
      status: b.status,
      scheduledFor: b.scheduledFor.toISOString(),
      totals: b.totals,
    }));
  }

  async batchDetail(id: string) {
    const b = await this.prisma.sweepBatch.findUnique({ where: { id } });
    if (!b) return null;
    const [byStatus, orders] = await Promise.all([
      this.prisma.debitInstruction.groupBy({
        by: ['status'],
        where: { batchId: id },
        _count: true,
        _sum: { amountCents: true },
      }),
      this.prisma.fundOrder.findMany({
        where: { sweepBatchId: id },
        orderBy: { createdAt: 'asc' },
      }),
    ]);
    return {
      id: b.id,
      weekKey: b.weekKey,
      status: b.status,
      totals: b.totals,
      retryScheduled: (
        await this.prisma.debitInstruction.findMany({
          where: { batchId: id, status: 'RETRY_SCHEDULED' },
          orderBy: { retryAt: 'asc' },
        })
      ).map((d) => ({
        id: d.id,
        userId: d.userId,
        amountCents: d.amountCents.toString(),
        retryAt: d.retryAt?.toISOString() ?? null,
        failureReason: d.failureReason,
      })),
      debits: byStatus.map((s) => ({
        status: s.status,
        count: s._count,
        amountCents: (s._sum.amountCents ?? 0n).toString(),
      })),
      orders: orders.map((o) => ({
        id: o.id,
        status: o.status,
        amountCents: o.amountCents.toString(),
        units: o.units?.toString() ?? null,
        price: o.price?.toString() ?? null,
        partnerRef: o.partnerRef,
      })),
    };
  }

  /** For tests/ops: the debits belonging to a batch. */
  debitsOf(batchId: string): Promise<DebitInstruction[]> {
    return this.prisma.debitInstruction.findMany({ where: { batchId } });
  }
}
