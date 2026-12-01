import { HttpStatus, Inject, Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import type { FundAdapter, WalletAdapter } from '@roundup/adapters';
import {
  businessDate,
  centsToNumber,
  formatCents,
  formatUnits,
  parsePrice,
  parseUnits,
  postUnitsRedeemed,
  unitsForCents,
  valueInCents,
  WithdrawalMachine,
  type WithdrawalStatus,
} from '@roundup/domain';
import type { AppConfig, WithdrawalBody } from '@roundup/shared';
import { randomUUID } from 'node:crypto';
import {
  type AdapterRegistry,
  FUND_ADAPTER,
  WALLET_ADAPTERS,
} from '../adapters/adapters.module.js';
import { AuditService } from '../audit/audit.service.js';
import { ApiError } from '../common/api-error.js';
import { ComplianceService } from '../compliance/compliance.service.js';
import { APP_CONFIG } from '../config.module.js';
import { FundService } from '../fund/fund.service.js';
import type { OutboxMessage, Withdrawal } from '../generated/prisma/client.js';
import { FieldCryptoService } from '../infra/field-crypto.service.js';
import { PrismaService, type Tx } from '../infra/prisma.service.js';
import { LedgerService } from '../ledger/ledger.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { OutboxService } from '../outbox/outbox.service.js';

export const OUTBOX_FUND_REDEMPTION = 'FUND_REDEMPTION';
const RESERVING: WithdrawalStatus[] = ['REQUESTED', 'ORDER_SUBMITTED'];

class NotReadyYet extends Error {}

/**
 * Withdrawals (ARCHITECTURE.md flow C): the user's units are redeemed by the fund, and the fund
 * pays out directly to the user's linked wallet/bank. The platform never holds the money.
 *
 *   request (PIN, Idempotency-Key) → reserve units → redemption order via outbox
 *   → fund confirms (units redeemed: ledger) → payout paid (PAID) or failed (FAILED, ops).
 */
@Injectable()
export class WithdrawalsService implements OnModuleInit {
  private readonly logger = new Logger('Withdrawals');

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly prisma: PrismaService,
    private readonly ledger: LedgerService,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
    private readonly funds: FundService,
    private readonly compliance: ComplianceService,
    private readonly notifications: NotificationsService,
    private readonly crypto: FieldCryptoService,
    @Inject(FUND_ADAPTER) private readonly fund: FundAdapter,
    @Inject(WALLET_ADAPTERS) private readonly wallets: AdapterRegistry<WalletAdapter>,
  ) {}

  onModuleInit(): void {
    this.outbox.register(OUTBOX_FUND_REDEMPTION, (m) => this.sendRedemption(m));
  }

  private lock(tx: Tx, key: string): Promise<number> {
    return tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 42))`;
  }

  view(w: Withdrawal & { destination?: { maskedAccount: string; provider: string } }) {
    return {
      id: w.id,
      status: w.status,
      all: w.requestedAll,
      requestedCents: centsToNumber(w.amountCents),
      requestedDisplay: formatCents(w.amountCents),
      payoutCents: w.payoutCents === null ? null : centsToNumber(w.payoutCents),
      payoutDisplay: w.payoutCents === null ? null : formatCents(w.payoutCents),
      units: w.units?.toFixed(6) ?? null,
      destination: w.destination
        ? {
            id: w.destinationSourceId,
            provider: w.destination.provider,
            maskedAccount: w.destination.maskedAccount,
          }
        : { id: w.destinationSourceId },
      failureReason: w.failureReason,
      expected: this.config.WITHDRAWAL_SLA_TEXT,
      createdAt: w.createdAt.toISOString(),
      paidAt: w.paidAt?.toISOString() ?? null,
    };
  }

  async get(userId: string, id: string) {
    const w = await this.prisma.withdrawal.findFirst({
      where: { id, userId },
      include: { destination: true },
    });
    if (!w) throw new ApiError(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'Withdrawal not found');
    return this.view(w);
  }

  /**
   * Request a withdrawal. Idempotent per (user, Idempotency-Key): a replay returns the original;
   * reusing a key for a different request is refused. Units are reserved under a per-user lock,
   * so two concurrent requests can't redeem the same units.
   */
  async request(userId: string, body: WithdrawalBody, idempotencyKey: string, ip: string | null) {
    const key = `wd:${userId}:${idempotencyKey}`;
    const replay = await this.prisma.withdrawal.findUnique({
      where: { idempotencyKey: key },
      include: { destination: true },
    });
    if (replay) return this.checkReplay(replay, body);

    const fund = await this.funds.activeFund();
    const latest = await this.funds.latestPrice(fund.id);
    if (!latest)
      throw new ApiError(
        HttpStatus.SERVICE_UNAVAILABLE,
        'PRICE_UNAVAILABLE',
        'No fund price yet, try later',
      );
    const dest = await this.prisma.paymentSource.findFirst({
      where: { id: body.destinationSourceId, userId },
    });
    if (!dest) throw new ApiError(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'Destination not found');
    // KYC tiers 1–2: withdrawals go to a linked source only (COMPLIANCE_SECURITY.md).
    if (dest.status !== 'ACTIVE' || !dest.partnerRef) {
      throw new ApiError(
        HttpStatus.UNPROCESSABLE_ENTITY,
        'DESTINATION_INACTIVE',
        'Choose an active linked account',
      );
    }

    let created: Withdrawal;
    try {
      created = await this.prisma.$transaction(async (tx) => {
        await this.lock(tx, `user:${userId}`);
        const held = await this.ledger.balance(tx, 'USER', userId, 'FUND_UNITS_HELD');
        const open = await tx.withdrawal.findMany({
          where: { userId, status: { in: RESERVING } },
          select: { units: true },
        });
        const reserved = open.reduce(
          (s, w) => s + (w.units ? parseUnits(w.units.toFixed(6)) : 0n),
          0n,
        );
        const redeemable = held > reserved ? held - reserved : 0n;
        const redeemableValue = valueInCents(redeemable, latest.price);

        let units: bigint;
        let amount: bigint;
        if (body.all) {
          units = redeemable;
          amount = redeemableValue;
          if (units === 0n)
            throw new ApiError(
              HttpStatus.UNPROCESSABLE_ENTITY,
              'NOTHING_TO_WITHDRAW',
              'You have nothing to withdraw',
            );
        } else {
          amount = BigInt(body.amountCents!);
          if (amount < BigInt(this.config.MIN_WITHDRAWAL_CENTS)) {
            throw new ApiError(
              HttpStatus.UNPROCESSABLE_ENTITY,
              'BELOW_MINIMUM',
              `Minimum withdrawal is ${formatCents(BigInt(this.config.MIN_WITHDRAWAL_CENTS))}`,
            );
          }
          if (amount > redeemableValue) {
            throw new ApiError(
              HttpStatus.UNPROCESSABLE_ENTITY,
              'INSUFFICIENT_BALANCE',
              'Amount is more than you can withdraw',
              {
                redeemableCents: centsToNumber(redeemableValue),
              },
            );
          }
          // Round units up so the payout covers the amount, but never beyond what's redeemable.
          units = unitsForCents(amount, latest.price);
          if (units > redeemable) units = redeemable;
        }

        const w = await tx.withdrawal.create({
          data: {
            userId,
            destinationSourceId: dest.id,
            amountCents: amount,
            units: formatUnits(units),
            requestedAll: Boolean(body.all),
            idempotencyKey: key,
          },
        });
        const order = await tx.fundOrder.create({
          data: {
            fundId: fund.id,
            type: 'REDEMPTION',
            amountCents: amount,
            units: formatUnits(units),
            idempotencyKey: `red:${w.id}`,
          },
        });
        await tx.withdrawal.update({ where: { id: w.id }, data: { fundOrderId: order.id } });
        await this.outbox.enqueue(tx, OUTBOX_FUND_REDEMPTION, order.id);
        await this.audit.record(
          {
            actorType: 'USER',
            actorId: userId,
            action: 'WITHDRAWAL_REQUESTED',
            entity: 'Withdrawal',
            entityId: w.id,
            after: {
              amountCents: amount,
              units: formatUnits(units),
              all: Boolean(body.all),
              destinationSourceId: dest.id,
            },
            ip,
          },
          tx,
        );
        return { ...w, fundOrderId: order.id };
      });
    } catch (err) {
      // Two concurrent requests with the same key: the loser returns the winner's withdrawal.
      const again = await this.prisma.withdrawal.findUnique({
        where: { idempotencyKey: key },
        include: { destination: true },
      });
      if (again) return this.checkReplay(again, body);
      throw err;
    }

    await this.amlCheck(userId, created);
    this.outbox.kick();
    return this.view({ ...created, destination: dest });
  }

  private checkReplay(
    w: Withdrawal & { destination: { maskedAccount: string; provider: string } },
    body: WithdrawalBody,
  ) {
    const same =
      w.destinationSourceId === body.destinationSourceId &&
      (body.all
        ? w.requestedAll
        : !w.requestedAll && w.amountCents === BigInt(body.amountCents ?? -1));
    if (!same) {
      throw new ApiError(
        HttpStatus.UNPROCESSABLE_ENTITY,
        'IDEMPOTENCY_KEY_REUSED',
        'This Idempotency-Key was used for a different request',
      );
    }
    return this.view(w);
  }

  /** AML: large withdrawal shortly after investing (> 80% of holdings within 7 days of buying). */
  private async amlCheck(userId: string, w: Withdrawal): Promise<void> {
    const since = new Date(Date.now() - 7 * 86_400_000);
    const recent = await this.prisma.unitAllocation.count({
      where: { userId, createdAt: { gte: since } },
    });
    if (!recent || !w.units) return;
    const held = await this.prisma.$transaction((tx) =>
      this.ledger.balance(tx, 'USER', userId, 'FUND_UNITS_HELD'),
    );
    if (held > 0n && parseUnits(w.units.toFixed(6)) * 10n > held * 8n) {
      await this.compliance.raiseAlert(userId, 'LARGE_WITHDRAWAL_AFTER_INVESTMENT', {
        withdrawalId: w.id,
        units: w.units.toFixed(6),
      });
    }
  }

  private walletFor(provider: string): WalletAdapter {
    for (const a of this.wallets.values()) if (a.provider === provider) return a;
    throw new Error(`no wallet adapter for ${provider}`);
  }

  /** Outbox handler: submit the redemption; the fund pays the user's linked account directly. */
  private async sendRedemption(msg: OutboxMessage): Promise<void> {
    const order = await this.prisma.fundOrder.findUniqueOrThrow({
      where: { id: msg.refId },
      include: { withdrawal: { include: { destination: true } } },
    });
    const w = order.withdrawal;
    if (order.status !== 'CREATED' || !w) return;
    this.walletFor(w.destination.provider); // provider must be one we support
    const res = await this.fund.submitRedemption({
      // OPEN-QUESTION: Q3 — omnibus account (default) vs per-user investor register.
      investorRef: 'OMNIBUS',
      units: order.units!.toFixed(6),
      payoutDestination: { sourceRef: w.destination.partnerRef!, provider: w.destination.provider },
      idempotencyKey: order.idempotencyKey,
    });
    await this.prisma.$transaction(async (tx) => {
      const moved = await tx.fundOrder.updateMany({
        where: { id: order.id, status: 'CREATED' },
        data: { status: 'SUBMITTED', partnerRef: res.partnerRef },
      });
      if (moved.count === 1) {
        await tx.withdrawal.updateMany({
          where: { id: w.id, status: 'REQUESTED' },
          data: { status: WithdrawalMachine.transition('REQUESTED', 'ORDER_SUBMITTED') },
        });
      }
    });
  }

  private async byOrder(fundId: string, partnerRef: string) {
    const order = await this.prisma.fundOrder.findFirst({
      where: { fundId, partnerRef, type: 'REDEMPTION' },
      include: { withdrawal: true },
    });
    if (!order?.withdrawal)
      throw new NotReadyYet('redemption not found for partner reference (will retry)');
    return { order, w: order.withdrawal };
  }

  /** Fund redeemed the units at a price: post the ledger, record the payout amount. */
  async onRedemptionConfirmed(
    fundId: string,
    partnerRef: string,
    units: string,
    price: string,
    amountCents?: number,
  ): Promise<string> {
    const { order, w } = await this.byOrder(fundId, partnerRef);
    if (w.status === 'UNITS_REDEEMED' || w.status === 'PAID' || order.status === 'CONFIRMED')
      return 'ALREADY_CONFIRMED';
    if (w.status !== 'ORDER_SUBMITTED')
      throw new NotReadyYet(`withdrawal is ${w.status} (will retry)`);
    const redeemed = parseUnits(units);
    const unitPrice = parsePrice(price);
    const payout =
      amountCents !== undefined ? BigInt(amountCents) : valueInCents(redeemed, unitPrice);

    await this.prisma.$transaction(async (tx) => {
      await this.lock(tx, `user:${w.userId}`);
      const moved = await tx.withdrawal.updateMany({
        where: { id: w.id, status: 'ORDER_SUBMITTED' },
        data: {
          status: WithdrawalMachine.transition('ORDER_SUBMITTED', 'UNITS_REDEEMED'),
          payoutCents: payout,
          units: formatUnits(redeemed),
        },
      });
      if (moved.count !== 1) return;
      await tx.fundOrder.update({
        where: { id: order.id },
        data: {
          status: 'CONFIRMED',
          confirmedAt: new Date(),
          units: formatUnits(redeemed),
          price: unitPrice,
          amountCents: payout,
        },
      });
      // The fund's dealing price is authoritative for the day (see SweepService.onOrderConfirmed).
      const priceDate = new Date(`${businessDate(new Date(), this.config.TZ_BUSINESS)}T00:00:00Z`);
      await tx.fundPrice.upsert({
        where: { fundId_priceDate: { fundId, priceDate } },
        update: { pricePerUnit: unitPrice, source: 'FUND_ORDER' },
        create: { fundId, priceDate, pricePerUnit: unitPrice, source: 'FUND_ORDER' },
      });
      await this.ledger.post(
        tx,
        postUnitsRedeemed(
          { journalId: randomUUID(), refType: 'WITHDRAWAL', refId: w.id },
          w.userId,
          redeemed,
        ),
      );
      await this.audit.record(
        {
          actorType: 'SYSTEM',
          action: 'WITHDRAWAL_UNITS_REDEEMED',
          entity: 'Withdrawal',
          entityId: w.id,
          after: { units: formatUnits(redeemed), price: unitPrice, payoutCents: payout },
        },
        tx,
      );
    });
    return 'UNITS_REDEEMED';
  }

  /** The fund refused the redemption: nothing was redeemed, so the reserved units are released. */
  async onRedemptionRejected(fundId: string, partnerRef: string, reason?: string): Promise<string> {
    const { order, w } = await this.byOrder(fundId, partnerRef);
    if (w.status === 'FAILED') return 'ALREADY_FAILED';
    await this.prisma.$transaction(async (tx) => {
      await tx.fundOrder.update({ where: { id: order.id }, data: { status: 'REJECTED' } });
      await tx.withdrawal.update({
        where: { id: w.id },
        data: {
          status: WithdrawalMachine.transition(w.status, 'FAILED'),
          failureReason: `REDEMPTION_REJECTED${reason ? `: ${reason}` : ''}`,
        },
      });
      await this.audit.record(
        {
          actorType: 'SYSTEM',
          action: 'WITHDRAWAL_REDEMPTION_REJECTED',
          entity: 'Withdrawal',
          entityId: w.id,
          after: { reason: reason ?? null },
        },
        tx,
      );
    });
    await this.notify(w.userId, 'WITHDRAWAL_FAILED', { amount: formatCents(w.amountCents) });
    return 'WITHDRAWAL_FAILED';
  }

  async onPayout(
    fundId: string,
    partnerRef: string,
    paid: boolean,
    reason?: string,
  ): Promise<string> {
    const { w } = await this.byOrder(fundId, partnerRef);
    if (w.status === 'PAID' || w.status === 'FAILED') return 'ALREADY_FINAL';
    if (w.status !== 'UNITS_REDEEMED')
      throw new NotReadyYet(`withdrawal is ${w.status} (will retry)`);
    const to: WithdrawalStatus = paid ? 'PAID' : 'FAILED';
    await this.prisma.$transaction(async (tx) => {
      await tx.withdrawal.update({
        where: { id: w.id },
        data: {
          status: WithdrawalMachine.transition('UNITS_REDEEMED', to),
          ...(paid
            ? { paidAt: new Date() }
            : { failureReason: `PAYOUT_FAILED${reason ? `: ${reason}` : ''}` }),
        },
      });
      await this.audit.record(
        {
          actorType: 'SYSTEM',
          action: paid ? 'WITHDRAWAL_PAID' : 'WITHDRAWAL_PAYOUT_FAILED',
          entity: 'Withdrawal',
          entityId: w.id,
          after: { payoutCents: w.payoutCents, reason: reason ?? null },
        },
        tx,
      );
    });
    if (!paid) {
      // Units are already redeemed: the fund owes the user this payout. Ops must resolve it.
      this.logger.error(
        `Withdrawal ${w.id} payout failed after redemption (${reason ?? 'no reason'}); needs ops action`,
      );
    }
    await this.notify(w.userId, paid ? 'WITHDRAWAL_PAID' : 'WITHDRAWAL_FAILED', {
      amount: formatCents(w.payoutCents ?? w.amountCents),
    });
    return paid ? 'WITHDRAWAL_PAID' : 'WITHDRAWAL_PAYOUT_FAILED';
  }

  private async notify(
    userId: string,
    template: 'WITHDRAWAL_PAID' | 'WITHDRAWAL_FAILED',
    vars: Record<string, string>,
  ) {
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    await this.notifications.sendSms({
      userId,
      phone: this.crypto.decrypt(user.phoneEnc),
      template,
      vars,
    });
  }

  // ---------- Ops ----------

  async listForOps(status?: WithdrawalStatus) {
    const rows = await this.prisma.withdrawal.findMany({
      where: status ? { status } : {},
      orderBy: { createdAt: 'desc' },
      take: 100,
      include: { destination: true, fundOrder: true },
    });
    return rows.map((w) => ({
      ...this.view(w),
      userId: w.userId,
      // Payout failed after redemption → the fund owes the user; ops action needed.
      needsOpsAction: w.status === 'FAILED' && w.payoutCents !== null,
      fundOrder: w.fundOrder
        ? { id: w.fundOrder.id, status: w.fundOrder.status, partnerRef: w.fundOrder.partnerRef }
        : null,
    }));
  }
}
