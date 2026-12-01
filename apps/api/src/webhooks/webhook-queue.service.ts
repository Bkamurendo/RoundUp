import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationShutdown,
  type OnModuleInit,
} from '@nestjs/common';
import type { AppConfig } from '@roundup/shared';
import { Queue, Worker } from 'bullmq';
import { APP_CONFIG } from '../config.module.js';
import { PrismaService } from '../infra/prisma.service.js';
import { WebhookProcessor } from './webhook-processor.js';

export const WEBHOOK_QUEUE = 'partner-webhooks';
const RECOVER_EVERY_MS = 60_000;
const RECOVER_OLDER_THAN_MS = 30_000;

/**
 * BullMQ queue for inbound webhooks. Endpoints store the event and enqueue its id; the worker
 * processes it asynchronously with retries (exponential backoff). Job id = event id, so an
 * event is never queued twice. A periodic sweep re-enqueues events stuck in RECEIVED
 * (e.g. Redis was briefly unavailable when the webhook arrived).
 */
@Injectable()
export class WebhookQueueService implements OnModuleInit, OnApplicationShutdown {
  private readonly logger = new Logger('WebhookQueue');
  private queue!: Queue;
  private worker?: Worker;
  private recoverTimer?: NodeJS.Timeout;

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly prisma: PrismaService,
    private readonly processor: WebhookProcessor,
  ) {}

  private connection() {
    const url = new URL(this.config.REDIS_URL);
    return {
      host: url.hostname,
      port: Number(url.port || 6379),
      db: Number(url.pathname.slice(1) || 0),
      ...(url.password ? { password: decodeURIComponent(url.password) } : {}),
      ...(url.username ? { username: decodeURIComponent(url.username) } : {}),
      maxRetriesPerRequest: null,
    };
  }

  onModuleInit(): void {
    const prefix = this.config.QUEUE_PREFIX;
    this.queue = new Queue(WEBHOOK_QUEUE, {
      connection: this.connection(),
      prefix,
      defaultJobOptions: {
        attempts: 5,
        backoff: { type: 'exponential', delay: 1000 },
        removeOnComplete: 1000,
        removeOnFail: false, // failed jobs stay for inspection (dead letters)
      },
    });
    if (!this.config.WORKERS_ENABLED) return;
    this.worker = new Worker(
      WEBHOOK_QUEUE,
      async (job) =>
        this.processor.process(
          String(job.data.webhookEventId),
          job.attemptsMade + 1,
          job.opts.attempts ?? 1,
        ),
      { connection: this.connection(), prefix, concurrency: this.config.WEBHOOK_CONCURRENCY },
    );
    this.worker.on('error', (err) => this.logger.warn(`worker error: ${err.message}`));
    this.recoverTimer = setInterval(
      () => void this.recover().catch(() => undefined),
      RECOVER_EVERY_MS,
    );
    this.recoverTimer.unref();
  }

  async enqueue(webhookEventId: string): Promise<void> {
    await this.queue.add('process', { webhookEventId }, { jobId: webhookEventId });
  }

  /** Re-enqueue events that were stored but never queued/processed. Returns how many. */
  async recover(olderThanMs = RECOVER_OLDER_THAN_MS): Promise<number> {
    const stuck = await this.prisma.webhookEvent.findMany({
      where: { status: 'RECEIVED', receivedAt: { lt: new Date(Date.now() - olderThanMs) } },
      select: { id: true },
      take: 500,
    });
    for (const e of stuck) await this.enqueue(e.id);
    return stuck.length;
  }

  /** Webhook events that exhausted their retries (dead letters) and those waiting. */
  async stats() {
    const [failed, waiting] = await Promise.all([
      this.prisma.webhookEvent.count({ where: { status: 'FAILED' } }),
      this.prisma.webhookEvent.count({ where: { status: 'RECEIVED' } }),
    ]);
    return { failed, waiting };
  }

  /** Re-process dead-lettered events (processing is idempotent). Returns how many. */
  async requeueFailed(): Promise<number> {
    let total = 0;
    for (;;) {
      const failed = await this.prisma.webhookEvent.findMany({
        where: { status: 'FAILED' },
        select: { id: true },
        take: 500,
      });
      if (failed.length === 0) return total;
      for (const { id } of failed) {
        // The failed job keeps its id (= event id); remove it so the event can be queued again.
        await (await this.queue.getJob(id))?.remove();
        await this.prisma.webhookEvent.update({
          where: { id },
          data: { status: 'RECEIVED', attempts: 0 },
        });
        await this.enqueue(id);
      }
      total += failed.length;
    }
  }

  async onApplicationShutdown(): Promise<void> {
    if (this.recoverTimer) clearInterval(this.recoverTimer);
    await this.worker?.close();
    await this.queue?.close();
  }
}
