import { Controller, Get, Inject } from '@nestjs/common';
import type { AppConfig } from '@roundup/shared';
import { APP_CONFIG } from '../config.module.js';

@Controller('health')
export class HealthController {
  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {}

  @Get()
  get(): { status: 'ok'; app: string } {
    return { status: 'ok', app: this.config.APP_NAME };
  }
}
