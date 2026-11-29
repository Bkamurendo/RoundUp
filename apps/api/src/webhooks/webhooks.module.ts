import { Module } from '@nestjs/common';
import { KycModule } from '../kyc/kyc.module.js';
import { RoundUpsModule } from '../roundups/roundups.module.js';
import { SourcesModule } from '../sources/sources.module.js';
import { SweepModule } from '../sweep/sweep.module.js';
import { WithdrawalsModule } from '../withdrawals/withdrawals.module.js';
import { WebhookProcessor } from './webhook-processor.js';
import { WebhookQueueService } from './webhook-queue.service.js';
import { WebhooksController } from './webhooks.controller.js';
import { WebhooksService } from './webhooks.service.js';

@Module({
  imports: [KycModule, SourcesModule, RoundUpsModule, SweepModule, WithdrawalsModule],
  controllers: [WebhooksController],
  providers: [WebhooksService, WebhookQueueService, WebhookProcessor],
  exports: [WebhookQueueService, WebhookProcessor],
})
export class WebhooksModule {}
