import { Module } from '@nestjs/common';
import { WebhookProcessor } from './webhook-processor.js';
import { WebhookQueueService } from './webhook-queue.service.js';
import { WebhooksController } from './webhooks.controller.js';
import { WebhooksService } from './webhooks.service.js';

@Module({
  controllers: [WebhooksController],
  providers: [WebhooksService, WebhookQueueService, WebhookProcessor],
  exports: [WebhookQueueService, WebhookProcessor],
})
export class WebhooksModule {}
