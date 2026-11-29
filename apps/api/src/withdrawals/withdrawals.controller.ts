import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiBody,
  ApiHeader,
  ApiOperation,
  ApiQuery,
  ApiSecurity,
  ApiTags,
} from '@nestjs/swagger';
import type { WithdrawalStatus } from '@roundup/domain';
import { idempotencyKeySchema, type WithdrawalBody, withdrawalSchema } from '@roundup/shared';
import { AdminAuthGuard, Roles } from '../admin/admin-auth.js';
import {
  AccessTokenGuard,
  type AuthContext,
  ClientIp,
  CurrentAuth,
  PinTokenGuard,
} from '../auth/guards.js';
import { Errors } from '../common/api-error.js';
import { openApiSchema, ZodValidationPipe } from '../common/zod.js';
import { WithdrawalsService } from './withdrawals.service.js';

@ApiTags('withdrawals')
@ApiBearerAuth()
@UseGuards(AccessTokenGuard)
@Controller('withdrawals')
export class WithdrawalsController {
  constructor(private readonly withdrawals: WithdrawalsService) {}

  @Post()
  @HttpCode(202)
  @UseGuards(PinTokenGuard)
  @ApiSecurity('pin-token')
  @ApiHeader({
    name: 'Idempotency-Key',
    required: true,
    description: 'Unique per withdrawal; replays return the original',
  })
  @ApiOperation({ summary: 'Withdraw an amount or everything to a linked account (PIN)' })
  @ApiBody({ schema: openApiSchema(withdrawalSchema) })
  request(
    @CurrentAuth() auth: AuthContext,
    @Body(new ZodValidationPipe(withdrawalSchema)) body: WithdrawalBody,
    @Headers('idempotency-key') key: string | undefined,
    @ClientIp() ip: string | null,
  ) {
    const parsed = idempotencyKeySchema.safeParse(key);
    if (!parsed.success)
      throw Errors.validation('Idempotency-Key header is required (8–100 chars)');
    return this.withdrawals.request(auth.userId, body, parsed.data, ip);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Withdrawal status' })
  get(@CurrentAuth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.withdrawals.get(auth.userId, id);
  }
}

const STATUSES: WithdrawalStatus[] = [
  'REQUESTED',
  'ORDER_SUBMITTED',
  'UNITS_REDEEMED',
  'PAID',
  'FAILED',
];

/** Ops view of withdrawals, including payouts that failed after units were redeemed. */
@ApiTags('admin')
@ApiBearerAuth()
@UseGuards(AdminAuthGuard)
@Controller('admin/v1/withdrawals')
export class AdminWithdrawalsController {
  constructor(private readonly withdrawals: WithdrawalsService) {}

  @Get()
  @Roles('OPS', 'COMPLIANCE', 'READ_ONLY')
  @ApiQuery({ name: 'status', required: false, enum: STATUSES })
  async list(@Query('status') status?: string) {
    if (status && !STATUSES.includes(status as WithdrawalStatus))
      throw Errors.validation('Unknown status');
    return {
      withdrawals: await this.withdrawals.listForOps(status as WithdrawalStatus | undefined),
    };
  }
}
