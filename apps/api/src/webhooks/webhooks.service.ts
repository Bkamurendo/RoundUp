import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import {
  type FundAdapter,
  type KycAdapter,
  type WalletAdapter,
  WebhookVerificationError,
} from '@roundup/adapters';
import {
  type AdapterRegistry,
  FUND_ADAPTER,
  KYC_ADAPTERS,
  WALLET_ADAPTERS,
} from '../adapters/adapters.module.js';
import { ApiError } from '../common/api-error.js';
import { Prisma } from '../generated/prisma/client.js';
import type { WebhookSource } from '../generated/prisma/enums.js';
import { PrismaService } from '../infra/prisma.service.js';
import { WebhookQueueService } from './webhook-queue.service.js';

export type Headers = Record<string, string | string[] | undefined>;

export interface IngestResult {
  status: 'accepted' | 'duplicate';
  eventId: string;
}

/**
 * Webhook intake: verify (signature + timestamp) → store raw + normalised event, deduplicated
 * by event id → enqueue → respond. No business processing happens on the request path.
 */
@Injectable()
export class WebhooksService {
  private readonly logger = new Logger('Webhooks');

  constructor(
    private readonly prisma: PrismaService,
    private readonly queue: WebhookQueueService,
    @Inject(WALLET_ADAPTERS) private readonly wallets: AdapterRegistry<WalletAdapter>,
    @Inject(FUND_ADAPTER) private readonly fund: FundAdapter,
    @Inject(KYC_ADAPTERS) private readonly kyc: AdapterRegistry<KycAdapter>,
  ) {}

  async wallet(provider: string, headers: Headers, raw: Buffer | undefined): Promise<IngestResult> {
    const adapter = this.wallets.get(provider);
    if (!adapter) throw unknownProvider();
    return this.ingest('WALLET', adapter.provider, raw, (body) =>
      adapter.parseWebhook(headers, body),
    );
  }

  async fundEvent(
    fundId: string,
    headers: Headers,
    raw: Buffer | undefined,
  ): Promise<IngestResult> {
    if (!isUuid(fundId)) throw unknownProvider();
    const fund = await this.prisma.fund.findFirst({ where: { id: fundId, active: true } });
    if (!fund) throw unknownProvider();
    return this.ingest('FUND', fund.id, raw, (body) => this.fund.parseWebhook(headers, body));
  }

  async kycEvent(
    provider: string,
    headers: Headers,
    raw: Buffer | undefined,
  ): Promise<IngestResult> {
    const adapter = this.kyc.get(provider);
    if (!adapter) throw unknownProvider();
    return this.ingest('KYC', provider.toUpperCase(), raw, (body) =>
      adapter.parseWebhook(headers, body),
    );
  }

  private async ingest(
    source: WebhookSource,
    provider: string,
    raw: Buffer | undefined,
    parse: (body: string) => { eventId: string; type: string },
  ): Promise<IngestResult> {
    if (!raw)
      throw new ApiError(
        HttpStatus.BAD_REQUEST,
        'WEBHOOK_BODY_MISSING',
        'Request body is required',
      );
    const body = raw.toString('utf8');

    let event: { eventId: string; type: string };
    try {
      event = parse(body);
    } catch (err) {
      if (err instanceof WebhookVerificationError) {
        this.logger.warn(`${source} webhook from ${provider} rejected: ${err.reason}`);
        if (err.reason === 'INVALID_BODY') {
          throw new ApiError(
            HttpStatus.BAD_REQUEST,
            'WEBHOOK_BODY_INVALID',
            'Body is not a valid event',
          );
        }
        throw new ApiError(
          HttpStatus.UNAUTHORIZED,
          'WEBHOOK_SIGNATURE_INVALID',
          'Signature or timestamp is invalid',
        );
      }
      throw err;
    }

    let id: string;
    try {
      const row = await this.prisma.webhookEvent.create({
        data: {
          source,
          provider,
          eventId: event.eventId,
          type: event.type,
          payload: JSON.parse(body) as Prisma.InputJsonValue,
          event: event as unknown as Prisma.InputJsonValue,
        },
        select: { id: true },
      });
      id = row.id;
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        return { status: 'duplicate', eventId: event.eventId };
      }
      throw err;
    }

    // If enqueueing fails the event is still stored; the recovery sweep re-queues it.
    await this.queue
      .enqueue(id)
      .catch((err: Error) => this.logger.warn(`enqueue failed for ${id}: ${err.message}`));
    return { status: 'accepted', eventId: event.eventId };
  }
}

const unknownProvider = () =>
  new ApiError(HttpStatus.NOT_FOUND, 'UNKNOWN_PARTNER', 'Unknown partner');
const isUuid = (v: string) =>
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
