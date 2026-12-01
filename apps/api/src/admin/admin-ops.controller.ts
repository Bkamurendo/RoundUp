import { Body, Controller, Get, HttpCode, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiBody, ApiOperation, ApiTags } from '@nestjs/swagger';
import { type AdminReasonBody, adminReasonSchema } from '@roundup/shared';
import { AuditService } from '../audit/audit.service.js';
import { ClientIp } from '../auth/guards.js';
import { openApiSchema, ZodValidationPipe } from '../common/zod.js';
import { OutboxService } from '../outbox/outbox.service.js';
import { WebhookQueueService } from '../webhooks/webhook-queue.service.js';
import { type AdminContext, AdminAuthGuard, CurrentAdmin, Roles } from './admin-auth.js';

/** Queue health and recovery after a partner outage (docs/RUNBOOKS.md). */
@ApiTags('admin')
@ApiBearerAuth()
@UseGuards(AdminAuthGuard)
@Controller('admin/v1/ops')
export class AdminOpsController {
  constructor(
    private readonly outbox: OutboxService,
    private readonly webhooks: WebhookQueueService,
    private readonly audit: AuditService,
  ) {}

  @Get('queues')
  @Roles('OPS', 'COMPLIANCE', 'READ_ONLY')
  @ApiOperation({ summary: 'Outgoing partner calls and incoming webhooks: waiting and failed' })
  async queues() {
    const [outbox, webhooks] = await Promise.all([this.outbox.stats(), this.webhooks.stats()]);
    return { outbox, webhooks };
  }

  @Post('requeue')
  @HttpCode(200)
  @Roles('OPS')
  @ApiOperation({
    summary: 'Retry every failed partner call and webhook (after an outage). Reason; audited',
  })
  @ApiBody({ schema: openApiSchema(adminReasonSchema) })
  async requeue(
    @Body(new ZodValidationPipe(adminReasonSchema)) body: AdminReasonBody,
    @CurrentAdmin() admin: AdminContext,
    @ClientIp() ip: string | null,
  ) {
    const outbox = await this.outbox.requeueFailed();
    const webhooks = await this.webhooks.requeueFailed();
    await this.audit.record({
      actorType: 'ADMIN',
      actorId: admin.adminId,
      action: 'QUEUES_REQUEUED',
      entity: 'Queue',
      after: { outbox, webhooks, reason: body.reason },
      ip,
    });
    return { requeued: { outbox, webhooks } };
  }
}
