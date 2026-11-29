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
import { SweepService } from './sweep.service.js';

export const JOBS_QUEUE = 'platform-jobs';
export const WEEKLY_SWEEP_SCHEDULER = 'weekly-sweep';

/**
 * Runs the weekly sweep on SWEEP_CRON in the business time zone (default Friday 09:00 Harare).
 * BullMQ job schedulers fire once per tick across all instances; the batch itself is unique per
 * week, so an extra run is harmless.
 */
@Injectable()
export class SweepSchedulerService implements OnModuleInit, OnApplicationShutdown {
  private readonly logger = new Logger('SweepScheduler');
  queue!: Queue;
  private worker?: Worker;

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly sweep: SweepService,
  ) {}

  private connection() {
    const url = new URL(this.config.REDIS_URL);
    return {
      host: url.hostname,
      port: Number(url.port || 6379),
      db: Number(url.pathname.slice(1) || 0),
      ...(url.password ? { password: decodeURIComponent(url.password) } : {}),
      maxRetriesPerRequest: null,
    };
  }

  async onModuleInit(): Promise<void> {
    if (!this.config.WORKERS_ENABLED) return;
    this.queue = new Queue(JOBS_QUEUE, {
      connection: this.connection(),
      prefix: this.config.QUEUE_PREFIX,
    });
    await this.queue.upsertJobScheduler(
      WEEKLY_SWEEP_SCHEDULER,
      { pattern: this.config.SWEEP_CRON, tz: this.config.TZ_BUSINESS },
      {
        name: WEEKLY_SWEEP_SCHEDULER,
        opts: { attempts: 3, backoff: { type: 'exponential', delay: 60_000 } },
      },
    );
    this.worker = new Worker(
      JOBS_QUEUE,
      async (job) => {
        if (job.name !== WEEKLY_SWEEP_SCHEDULER) return;
        const batch = await this.sweep.runWeeklySweep(new Date());
        this.logger.log(`weekly sweep ${batch.weekKey}: ${batch.status}`);
      },
      { connection: this.connection(), prefix: this.config.QUEUE_PREFIX },
    );
    this.worker.on('error', (err) => this.logger.warn(`worker error: ${err.message}`));
  }

  async onApplicationShutdown(): Promise<void> {
    await this.worker?.close();
    await this.queue?.close();
  }
}
