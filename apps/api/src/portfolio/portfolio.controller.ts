import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiBody, ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import { type GoalBody, goalSchema } from '@roundup/shared';
import { AccessTokenGuard, type AuthContext, CurrentAuth } from '../auth/guards.js';
import { Errors } from '../common/api-error.js';
import { openApiSchema, ZodValidationPipe } from '../common/zod.js';
import { FundService } from '../fund/fund.service.js';
import { PortfolioService } from './portfolio.service.js';

@ApiTags('portfolio')
@ApiBearerAuth()
@UseGuards(AccessTokenGuard)
@Controller()
export class PortfolioController {
  constructor(
    private readonly portfolio: PortfolioService,
    private readonly funds: FundService,
  ) {}

  @Get('portfolio')
  @ApiOperation({ summary: 'Units, latest price, value, net invested, gain/loss (not guaranteed)' })
  get(@CurrentAuth() auth: AuthContext) {
    return this.portfolio.portfolio(auth.userId);
  }

  @Get('activity')
  @ApiOperation({ summary: 'Unified timeline: round-ups, sweeps, units bought, withdrawals' })
  @ApiQuery({ name: 'cursor', required: false })
  @ApiQuery({ name: 'limit', required: false, description: '1–100, default 30' })
  activity(
    @CurrentAuth() auth: AuthContext,
    @Query('cursor') cursor?: string,
    @Query('limit') limit?: string,
  ) {
    const n = limit === undefined ? 30 : Number(limit);
    if (!Number.isInteger(n) || n < 1 || n > 100) throw Errors.validation('limit must be 1–100');
    return this.portfolio.activity(auth.userId, cursor, n);
  }

  @Get('fund')
  @ApiOperation({
    summary: 'Fund details, licence, custodian, historical returns (labelled), risk disclosure',
  })
  fund() {
    return this.funds.info();
  }

  @Get('goals')
  @ApiOperation({ summary: 'Savings goals with progress (display only)' })
  async goals(@CurrentAuth() auth: AuthContext) {
    return { goals: await this.portfolio.listGoals(auth.userId) };
  }

  @Post('goals')
  @HttpCode(201)
  @ApiBody({ schema: openApiSchema(goalSchema) })
  createGoal(
    @CurrentAuth() auth: AuthContext,
    @Body(new ZodValidationPipe(goalSchema)) body: GoalBody,
  ) {
    return this.portfolio.createGoal(auth.userId, body);
  }

  @Put('goals/:id')
  @ApiBody({ schema: openApiSchema(goalSchema) })
  updateGoal(
    @CurrentAuth() auth: AuthContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(goalSchema)) body: GoalBody,
  ) {
    return this.portfolio.updateGoal(auth.userId, id, body);
  }

  @Delete('goals/:id')
  @HttpCode(204)
  async deleteGoal(
    @CurrentAuth() auth: AuthContext,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<void> {
    await this.portfolio.deleteGoal(auth.userId, id);
  }
}
