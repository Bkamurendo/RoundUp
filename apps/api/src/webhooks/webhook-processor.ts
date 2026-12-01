import { Injectable, Logger } from '@nestjs/common';
import type { FundEvent, KycEvent, PartnerTransaction, WalletEvent } from '@roundup/adapters';
import type { WebhookEvent } from '../generated/prisma/client.js';
import { PrismaService, type Prisma } from '../infra/prisma.service.js';
import { KycService } from '../kyc/kyc.service.js';
import { RoundUpsService } from '../roundups/roundups.service.js';
import { SourcesService } from '../sources/sources.service.js';
import { SweepService } from '../sweep/sweep.service.js';
import { WithdrawalsService } from '../withdrawals/withdrawals.service.js';

type Outcome = { status: 'PROCESSED' | 'IGNORED'; outcome: string };
type Handler = (event: WebhookEvent) => Promise<Outcome>;

/**
 * Processes stored webhooks. Handlers are keyed by `SOURCE:TYPE`. Types without a handler yet
 * (none currently) are kept as IGNORED with outcome
 * NO_HANDLER_YET so they can be replayed once their handler exists. Unknown types are stored
 * and ignored, not errors (INTEGRATIONS.md).
 */
@Injectable()
export class WebhookProcessor {
  private readonly logger = new Logger('WebhookProcessor');
  private readonly handlers: Record<string, Handler> = {
    'WALLET:TRANSACTION': (e) => this.storeTransaction(e),
    'WALLET:CONSENT_REVOKED': async (e) => {
      const ev = e.event as unknown as Extract<WalletEvent, { type: 'CONSENT_REVOKED' }>;
      return {
        status: 'PROCESSED',
        outcome: await this.sources.revokedByPartner(e.provider, ev.sourceRef),
      };
    },
    'WALLET:DEBIT_RESULT': async (e) => {
      const ev = e.event as unknown as Extract<WalletEvent, { type: 'DEBIT_RESULT' }>;
      const key = (e.payload as { data?: { idempotencyKey?: string } }).data?.idempotencyKey;
      return {
        status: 'PROCESSED',
        outcome: await this.sweep.onDebitResult(ev.partnerRef, key, ev.status, ev.failureReason),
      };
    },
    'FUND:ORDER_CONFIRMED': async (e) => {
      const ev = e.event as unknown as Extract<FundEvent, { type: 'ORDER_CONFIRMED' }>;
      if ((await this.orderType(e.provider, ev.partnerRef)) === 'REDEMPTION') {
        const amount = (e.payload as { data?: { amountCents?: number } }).data?.amountCents;
        return {
          status: 'PROCESSED',
          outcome: await this.withdrawals.onRedemptionConfirmed(
            e.provider,
            ev.partnerRef,
            ev.units,
            ev.price,
            amount,
          ),
        };
      }
      return {
        status: 'PROCESSED',
        outcome: await this.sweep.onOrderConfirmed(e.provider, ev.partnerRef, ev.units, ev.price),
      };
    },
    'FUND:ORDER_REJECTED': async (e) => {
      const ev = e.event as unknown as Extract<FundEvent, { type: 'ORDER_REJECTED' }>;
      if ((await this.orderType(e.provider, ev.partnerRef)) === 'REDEMPTION') {
        return {
          status: 'PROCESSED',
          outcome: await this.withdrawals.onRedemptionRejected(
            e.provider,
            ev.partnerRef,
            ev.reason,
          ),
        };
      }
      return {
        status: 'PROCESSED',
        outcome: await this.sweep.onOrderRejected(e.provider, ev.partnerRef, ev.reason),
      };
    },
    'FUND:PAYOUT_PAID': async (e) => {
      const ev = e.event as unknown as Extract<FundEvent, { type: 'PAYOUT_PAID' }>;
      return {
        status: 'PROCESSED',
        outcome: await this.withdrawals.onPayout(e.provider, ev.partnerRef, true),
      };
    },
    'FUND:PAYOUT_FAILED': async (e) => {
      const ev = e.event as unknown as Extract<FundEvent, { type: 'PAYOUT_FAILED' }>;
      return {
        status: 'PROCESSED',
        outcome: await this.withdrawals.onPayout(e.provider, ev.partnerRef, false, ev.reason),
      };
    },
    'FUND:PRICE_PUBLISHED': async (e) => {
      const ev = e.event as unknown as Extract<FundEvent, { type: 'PRICE_PUBLISHED' }>;
      return {
        status: 'PROCESSED',
        outcome: await this.sweep.onPricePublished(e.provider, ev.priceDate, ev.pricePerUnit),
      };
    },
    'KYC:RESULT': async (e) => {
      const ev = e.event as unknown as Extract<KycEvent, { type: 'RESULT' }>;
      return {
        status: 'PROCESSED',
        outcome: await this.kyc.applyProviderResult(ev.caseRef, ev.status, ev.reason, ev.screening),
      };
    },
  };

  constructor(
    private readonly prisma: PrismaService,
    private readonly kyc: KycService,
    private readonly sources: SourcesService,
    private readonly roundups: RoundUpsService,
    private readonly sweep: SweepService,
    private readonly withdrawals: WithdrawalsService,
  ) {}

  /** Which flow a fund order belongs to. Unknown yet (we haven't saved its partnerRef) → retry. */
  private async orderType(
    fundId: string,
    partnerRef: string,
  ): Promise<'SUBSCRIPTION' | 'REDEMPTION'> {
    const o = await this.prisma.fundOrder.findFirst({
      where: { fundId, partnerRef },
      select: { type: true },
    });
    if (!o) throw new Error('fund order not found for partner reference (will retry)');
    return o.type;
  }

  async process(id: string, attempt: number, maxAttempts: number): Promise<void> {
    const event = await this.prisma.webhookEvent.findUnique({ where: { id } });
    if (!event || event.status === 'PROCESSED' || event.status === 'IGNORED') return;

    try {
      const handler = this.handlers[`${event.source}:${event.type}`];
      const result: Outcome = handler
        ? await handler(event)
        : {
            status: 'IGNORED',
            outcome: event.type === 'UNKNOWN' ? 'UNKNOWN_TYPE' : 'NO_HANDLER_YET',
          };
      await this.prisma.webhookEvent.update({
        where: { id },
        data: { ...result, attempts: attempt, processedAt: new Date(), lastError: null },
      });
    } catch (err) {
      const message = err instanceof Error ? err.message.slice(0, 500) : 'unknown error';
      await this.prisma.webhookEvent.update({
        where: { id },
        data: {
          attempts: attempt,
          lastError: message,
          ...(attempt >= maxAttempts ? { status: 'FAILED' } : {}),
        },
      });
      this.logger.warn(`webhook ${id} attempt ${attempt}/${maxAttempts} failed: ${message}`);
      throw err; // let BullMQ retry with backoff
    }
  }

  /**
   * Store a partner transaction exactly once per (partner, partnerEventId). The same transaction
   * can arrive under different webhook event ids; the unique constraint drops repeats.
   */
  private async storeTransaction(event: WebhookEvent): Promise<Outcome> {
    const txn = (event.event as unknown as { transaction: PartnerTransaction }).transaction;
    const source = await this.prisma.paymentSource.findUnique({
      where: { provider_partnerRef: { provider: event.provider, partnerRef: txn.sourceRef } },
      select: { id: true },
    });
    const created = await this.prisma.partnerTransactionEvent.createMany({
      data: [
        {
          partner: event.provider,
          partnerEventId: txn.partnerEventId,
          sourceId: source?.id ?? null,
          raw: txn as unknown as Prisma.InputJsonValue,
          occurredAt: new Date(txn.occurredAt),
        },
      ],
      skipDuplicates: true,
    });
    // Always (re)run ingestion: it is idempotent, and a crash between storing and ingesting
    // must not lose the round-up when this job is retried.
    const stored = await this.prisma.partnerTransactionEvent.findUniqueOrThrow({
      where: {
        partner_partnerEventId: { partner: event.provider, partnerEventId: txn.partnerEventId },
      },
      select: { id: true },
    });
    await this.roundups.ingest(stored.id);
    if (created.count === 0) return { status: 'PROCESSED', outcome: 'DUPLICATE_TRANSACTION' };
    return { status: 'PROCESSED', outcome: source ? 'STORED' : 'STORED_UNKNOWN_SOURCE' };
  }
}
