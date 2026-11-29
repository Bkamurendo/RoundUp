import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiBody, ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import type { KycCaseStatus } from '@roundup/domain';
import {
  type AdminKycDecisionBody,
  adminKycDecisionSchema,
  type AdminUnmaskBody,
  adminUnmaskSchema,
} from '@roundup/shared';
import { ClientIp } from '../auth/guards.js';
import { Errors } from '../common/api-error.js';
import { openApiSchema, ZodValidationPipe } from '../common/zod.js';
import { KycService } from '../kyc/kyc.service.js';
import { type AdminContext, AdminAuthGuard, CurrentAdmin, Roles } from './admin-auth.js';

const STATUSES: KycCaseStatus[] = [
  'NOT_STARTED',
  'SUBMITTED',
  'APPROVED',
  'REJECTED',
  'NEEDS_REVIEW',
];

/** KYC review queue for ops/compliance. Personal data is masked unless explicitly unmasked. */
@ApiTags('admin')
@ApiBearerAuth()
@UseGuards(AdminAuthGuard)
@Controller('admin/v1/kyc')
export class AdminKycController {
  constructor(private readonly kyc: KycService) {}

  @Get('queue')
  @Roles('OPS', 'COMPLIANCE', 'READ_ONLY')
  @ApiQuery({ name: 'status', required: false, enum: STATUSES })
  @ApiOperation({ summary: 'Cases awaiting review (default NEEDS_REVIEW), masked' })
  async queue(@Query('status') status?: string) {
    if (status && !STATUSES.includes(status as KycCaseStatus))
      throw Errors.validation('Unknown status');
    return { cases: await this.kyc.reviewQueue((status as KycCaseStatus) ?? 'NEEDS_REVIEW') };
  }

  @Post(':id/unmask')
  @HttpCode(200)
  @Roles('OPS', 'COMPLIANCE')
  @ApiOperation({ summary: 'Reveal name, DOB and ID number (reason required; audited)' })
  @ApiBody({ schema: openApiSchema(adminUnmaskSchema) })
  unmask(
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(adminUnmaskSchema)) body: AdminUnmaskBody,
    @CurrentAdmin() admin: AdminContext,
    @ClientIp() ip: string | null,
  ) {
    return this.kyc.unmask(id, body.reason, admin.adminId, ip);
  }

  @Post(':id/decision')
  @HttpCode(200)
  @Roles('OPS', 'COMPLIANCE')
  @ApiOperation({ summary: 'Approve or reject a NEEDS_REVIEW case (reason required; audited)' })
  @ApiBody({ schema: openApiSchema(adminKycDecisionSchema) })
  decide(
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(adminKycDecisionSchema)) body: AdminKycDecisionBody,
    @CurrentAdmin() admin: AdminContext,
    @ClientIp() ip: string | null,
  ) {
    return this.kyc.decide(id, body.decision, body.reason, admin.adminId, ip);
  }
}
