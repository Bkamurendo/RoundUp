import {
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuditService } from '../audit/audit.service.js';
import { ClientIp } from '../auth/guards.js';
import { ApiError } from '../common/api-error.js';
import { SweepService } from '../sweep/sweep.service.js';
import { type AdminContext, AdminAuthGuard, CurrentAdmin, Roles } from './admin-auth.js';

/** Sweep batches for ops. Manual retry with reason arrives with the M8 console. */
@ApiTags('admin')
@ApiBearerAuth()
@UseGuards(AdminAuthGuard)
@Controller('admin/v1/sweeps')
export class AdminSweepsController {
  constructor(
    private readonly sweep: SweepService,
    private readonly audit: AuditService,
  ) {}

  @Get()
  @Roles('OPS', 'COMPLIANCE', 'READ_ONLY')
  @ApiOperation({ summary: 'Recent sweep batches with totals' })
  async list() {
    return { batches: await this.sweep.listBatches() };
  }

  @Get(':id')
  @Roles('OPS', 'COMPLIANCE', 'READ_ONLY')
  @ApiOperation({ summary: 'Batch detail: debits by status, fund orders' })
  async detail(@Param('id', ParseUUIDPipe) id: string) {
    const b = await this.sweep.batchDetail(id);
    if (!b) throw new ApiError(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'Batch not found');
    return b;
  }

  @Post('run')
  @HttpCode(200)
  @Roles('OPS')
  @ApiOperation({ summary: "Run (or resume) this week's sweep now. Idempotent; audited." })
  async run(@CurrentAdmin() admin: AdminContext, @ClientIp() ip: string | null) {
    await this.audit.record({
      actorType: 'ADMIN',
      actorId: admin.adminId,
      action: 'SWEEP_RUN_REQUESTED',
      entity: 'SweepBatch',
      ip,
    });
    const b = await this.sweep.runWeeklySweep(new Date());
    return this.sweep.batchDetail(b.id);
  }
}
