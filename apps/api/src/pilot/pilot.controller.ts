import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import { AdminAuthGuard, Roles } from '../admin/admin-auth.js';
import { PilotMetricsService } from './pilot-metrics.service.js';

@ApiTags('admin')
@ApiBearerAuth()
@UseGuards(AdminAuthGuard)
@Controller('admin/v1/pilot')
export class PilotController {
  constructor(private readonly metrics: PilotMetricsService) {}

  @Get()
  @Roles('OPS', 'COMPLIANCE', 'READ_ONLY')
  @ApiOperation({ summary: 'Pilot success metrics (aggregates only; docs/PILOT_METRICS.md)' })
  @ApiQuery({ name: 'days', required: false, description: '0 = since launch (default)' })
  async report(@Query('days') days?: string) {
    const d = Math.min(Math.max(Math.trunc(Number(days ?? 0)) || 0, 0), 3650);
    return this.metrics.report({ days: d });
  }
}
