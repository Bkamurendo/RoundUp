import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationShutdown,
  type OnModuleInit,
} from '@nestjs/common';
import type { AppConfig } from '@roundup/shared';
import { Queue, Worker } from 'bullmq';
import { ClientErrorsService } from '../client-errors/client-errors.service.js';
import { APP_CONFIG } from '../config.module.js';
import { AlertNotifierService } from '../monitoring/alert-notifier.service.js';
import { ReconciliationService } from '../reconciliation/reconciliation.service.js';
import { SweepService } from '../sweep/sweep.service.js';

export const JOBS_QUEUE = 'platform-jobs';
export const WEEKLY_SWEEP_SCHEDULER = 'weekly-sweep';
export const DAILY_RECON_SCHEDULER = 'daily-reconciliation';
export const ALERTS_SCHEDULER = 'alert-check';
export const HOUSEKEEPING_SCHEDULER = 'housekeeping';

/**
 * Platform schedules (BullMQ job schedulers, business time zone):
 * - weekly sweep on SWEEP_CRON (default Friday 09:00 Harare) — the batch is unique per week;
 * - daily reconciliation on RECON_CRON (default 06:30 Harare) — reports are unique per date;
 * - alert check on ALERT_CRON (default every 5 minutes) — docs/MONITORING.md;
 * - housekeeping daily at 03:15 (retention: app error reports older than 90 days).
 * Schedulers fire once per tick across all instances; an extra run is harmless either way.
 */
@Injectable()
export class JobsSchedulerService implements OnModuleInit, OnApplicationShutdown {
  private readonly logger = new Logger('Jobs');
  queue!: Queue;
  private worker?: Worker;

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly sweep: SweepService,
    private readonly recon: ReconciliationService,
    private readonly alerts: AlertNotifierService,
    private readonly clientErrors: ClientErrorsService,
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
    await this.queue.upsertJobScheduler(
      DAILY_RECON_SCHEDULER,
      { pattern: this.config.RECON_CRON, tz: this.config.TZ_BUSINESS },
      {
        name: DAILY_RECON_SCHEDULER,
        opts: { attempts: 3, backoff: { type: 'exponential', delay: 60_000 } },
      },
    );
    await this.queue.upsertJobScheduler(
      ALERTS_SCHEDULER,
      { pattern: this.config.ALERT_CRON, tz: this.config.TZ_BUSINESS },
      { name: ALERTS_SCHEDULER, opts: { attempts: 1 } },
    );
    await this.queue.upsertJobScheduler(
      HOUSEKEEPING_SCHEDULER,
      { pattern: '15 3 * * *', tz: this.config.TZ_BUSINESS },
      { name: HOUSEKEEPING_SCHEDULER, opts: { attempts: 3 } },
    );
    this.worker = new Worker(
      JOBS_QUEUE,
      async (job) => {
        if (job.name === WEEKLY_SWEEP_SCHEDULER) {
          const batch = await this.sweep.runWeeklySweep(new Date());
          this.logger.log(`weekly sweep ${batch.weekKey}: ${batch.status}`);
        } else if (job.name === DAILY_RECON_SCHEDULER) {
          await this.recon.runDaily(new Date());
        } else if (job.name === ALERTS_SCHEDULER) {
          await this.alerts.check(new Date());
        } else if (job.name === HOUSEKEEPING_SCHEDULER) {
          const pruned = await this.clientErrors.prune(new Date());
          if (pruned) this.logger.log(`housekeeping: ${pruned} old app error reports removed`);
        }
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
