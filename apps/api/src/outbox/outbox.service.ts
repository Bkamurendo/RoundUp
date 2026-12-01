import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationShutdown,
  type OnModuleInit,
} from '@nestjs/common';
import type { AppConfig } from '@roundup/shared';
import { mapLimit } from '../common/concurrency.js';
import { APP_CONFIG } from '../config.module.js';
import type { OutboxMessage } from '../generated/prisma/client.js';
import { PrismaService, type Prisma, type Tx } from '../infra/prisma.service.js';

export type OutboxHandler = (message: OutboxMessage) => Promise<void>;

const MAX_ATTEMPTS = 10;
const LEASE_SECONDS = 60;
const POLL_MS = 5000;

/**
 * Transactional outbox (ARCHITECTURE.md "Reliability"). Callers write a message in the same DB
 * transaction as the intent (e.g. a debit instruction). The dispatcher claims due messages with
 * a lease (`FOR UPDATE SKIP LOCKED`, safe across instances), runs the handler for their kind, and
 * retries failures with exponential backoff. After MAX_ATTEMPTS a message is FAILED (dead letter
 * for ops). Handlers must be idempotent: a message can be delivered more than once.
 */
@Injectable()
export class OutboxService implements OnModuleInit, OnApplicationShutdown {
  private readonly logger = new Logger('Outbox');
  private readonly handlers = new Map<string, OutboxHandler>();
  private timer?: NodeJS.Timeout;
  private running = false;
  private rerun = false;
  private stopped = false;

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly prisma: PrismaService,
  ) {}

  onModuleInit(): void {
    if (!this.config.WORKERS_ENABLED) return;
    this.timer = setInterval(() => this.kick(), POLL_MS);
    this.timer.unref();
  }

  onApplicationShutdown(): void {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
  }

  register(kind: string, handler: OutboxHandler): void {
    this.handlers.set(kind, handler);
  }

  async enqueue(
    tx: Tx,
    kind: string,
    refId: string,
    payload: Record<string, unknown> = {},
    nextAttemptAt: Date = new Date(),
  ): Promise<void> {
    await tx.outboxMessage.create({
      data: { kind, refId, payload: payload as Prisma.InputJsonValue, nextAttemptAt },
    });
  }

  /** Dispatch soon (after the caller's transaction committed). Coalesces concurrent kicks. */
  kick(): void {
    if (!this.config.WORKERS_ENABLED || this.stopped) return;
    if (this.running) {
      this.rerun = true;
      return;
    }
    this.running = true;
    void this.drain()
      .catch((err: Error) => this.logger.warn(`dispatch failed: ${err.message}`))
      .finally(() => {
        this.running = false;
        if (this.rerun) {
          this.rerun = false;
          this.kick();
        }
      });
  }

  /** Queue health for ops (partner outages show up here first). */
  async stats() {
    const [pending, failed, oldest] = await Promise.all([
      this.prisma.outboxMessage.count({ where: { status: 'PENDING' } }),
      this.prisma.outboxMessage.count({ where: { status: 'FAILED' } }),
      this.prisma.outboxMessage.findFirst({
        where: { status: 'PENDING' },
        orderBy: { createdAt: 'asc' },
        select: { createdAt: true },
      }),
    ]);
    return { pending, failed, oldestPendingAt: oldest?.createdAt.toISOString() ?? null };
  }

  /**
   * Put dead-lettered messages back in the queue (after a partner outage). Safe: handlers are
   * idempotent and every partner call carries the same idempotency key. Returns how many.
   */
  async requeueFailed(): Promise<number> {
    const res = await this.prisma.outboxMessage.updateMany({
      where: { status: 'FAILED' },
      data: { status: 'PENDING', attempts: 0, nextAttemptAt: new Date() },
    });
    this.kick();
    return res.count;
  }

  /** Keep dispatching while full batches come back (a weekly sweep enqueues one per user). */
  private async drain(): Promise<void> {
    const size = this.config.OUTBOX_BATCH_SIZE;
    while (!this.stopped && (await this.dispatchDue(size)) === size) {
      /* next batch */
    }
  }

  /**
   * Claim and process due messages, up to OUTBOX_CONCURRENCY at a time. Returns how many were
   * claimed. Messages for the same intent are never claimed twice at once (the lease), and
   * handlers are idempotent, so running them in parallel is safe.
   */
  async dispatchDue(limit = 50): Promise<number> {
    const claimed = await this.prisma.$queryRaw<{ id: string }[]>`
      UPDATE outbox_messages SET next_attempt_at = now() + make_interval(secs => ${LEASE_SECONDS})
      WHERE id IN (
        SELECT id FROM outbox_messages
        WHERE status = 'PENDING' AND next_attempt_at <= now()
        ORDER BY next_attempt_at
        LIMIT ${limit}
        FOR UPDATE SKIP LOCKED
      )
      RETURNING id`;
    await mapLimit(claimed, this.config.OUTBOX_CONCURRENCY, ({ id }) => this.processOne(id));
    return claimed.length;
  }

  private async processOne(id: string): Promise<void> {
    const msg = await this.prisma.outboxMessage.findUniqueOrThrow({ where: { id } });
    const handler = this.handlers.get(msg.kind);
    const attempts = msg.attempts + 1;
    try {
      if (!handler) throw new Error(`no handler for ${msg.kind}`);
      await handler(msg);
      await this.prisma.outboxMessage.update({
        where: { id },
        data: { status: 'SENT', attempts, sentAt: new Date(), lastError: null },
      });
    } catch (err) {
      const lastError = err instanceof Error ? err.message.slice(0, 500) : 'error';
      const backoffSec = Math.min(2 ** attempts, 600);
      await this.prisma.outboxMessage.update({
        where: { id },
        data: {
          attempts,
          lastError,
          nextAttemptAt: new Date(Date.now() + backoffSec * 1000),
          ...(attempts >= MAX_ATTEMPTS ? { status: 'FAILED' } : {}),
        },
      });
      this.logger.warn(`${msg.kind} ${msg.refId} attempt ${attempts} failed: ${lastError}`);
    }
  }
}
