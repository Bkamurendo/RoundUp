import { Body, Controller, Get, Put, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiBody, ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import { ROUNDUP_STATUSES, type RoundUpSettingsBody, roundUpSettingsSchema } from '@roundup/shared';
import { AccessTokenGuard, type AuthContext, ClientIp, CurrentAuth } from '../auth/guards.js';
import { Errors } from '../common/api-error.js';
import { openApiSchema, ZodValidationPipe } from '../common/zod.js';
import type { RoundUpStatus } from '../generated/prisma/enums.js';
import { RoundUpsService } from './roundups.service.js';

@ApiTags('roundups')
@ApiBearerAuth()
@UseGuards(AccessTokenGuard)
@Controller()
export class RoundUpsController {
  constructor(private readonly roundups: RoundUpsService) {}

  @Get('roundups')
  @ApiOperation({ summary: 'Round-ups, newest first (cursor pagination)' })
  @ApiQuery({ name: 'status', required: false, enum: ROUNDUP_STATUSES })
  @ApiQuery({ name: 'cursor', required: false })
  @ApiQuery({ name: 'limit', required: false, description: '1–100, default 50' })
  list(
    @CurrentAuth() auth: AuthContext,
    @Query('status') status?: string,
    @Query('cursor') cursor?: string,
    @Query('limit') limit?: string,
  ) {
    if (status && !(ROUNDUP_STATUSES as readonly string[]).includes(status)) {
      throw Errors.validation('Unknown status');
    }
    const n = limit === undefined ? 50 : Number(limit);
    if (!Number.isInteger(n) || n < 1 || n > 100) throw Errors.validation('limit must be 1–100');
    return this.roundups.list(auth.userId, status as RoundUpStatus | undefined, cursor, n);
  }

  @Get('roundups/summary')
  @ApiOperation({ summary: "This week's pending, cap remaining and next sweep date" })
  summary(@CurrentAuth() auth: AuthContext) {
    return this.roundups.summary(auth.userId);
  }

  @Get('settings/roundup')
  @ApiOperation({ summary: 'Round-up settings and the limits that apply to this user' })
  settings(@CurrentAuth() auth: AuthContext) {
    return this.roundups.getSettings(auth.userId);
  }

  @Put('settings/roundup')
  @ApiOperation({ summary: 'Update multiplier, weekly cap, top-up and pause (audited)' })
  @ApiBody({ schema: openApiSchema(roundUpSettingsSchema) })
  update(
    @CurrentAuth() auth: AuthContext,
    @Body(new ZodValidationPipe(roundUpSettingsSchema)) body: RoundUpSettingsBody,
    @ClientIp() ip: string | null,
  ) {
    return this.roundups.updateSettings(auth.userId, body, ip);
  }
}
