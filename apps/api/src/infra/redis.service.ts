import { Inject, Injectable, type OnModuleDestroy } from '@nestjs/common';
import type { AppConfig } from '@roundup/shared';
import Redis from 'ioredis';
import { APP_CONFIG } from '../config.module.js';

@Injectable()
export class RedisService extends Redis implements OnModuleDestroy {
  constructor(@Inject(APP_CONFIG) config: AppConfig) {
    super(config.REDIS_URL, { lazyConnect: false, maxRetriesPerRequest: 3 });
  }

  async onModuleDestroy(): Promise<void> {
    await this.quit();
  }

  /**
   * Fixed-window counter: increments `key` and returns the new count. The window starts at the
   * first hit. Atomic (MULTI) so concurrent requests can't skip the expiry.
   */
  async hit(key: string, windowSeconds: number): Promise<number> {
    const res = await this.multi().incr(key).expire(key, windowSeconds, 'NX').exec();
    const count = res?.[0]?.[1];
    return typeof count === 'number' ? count : Number(count);
  }
}
