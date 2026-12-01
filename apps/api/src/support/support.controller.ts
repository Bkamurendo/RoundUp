import { Body, Controller, Get, HttpCode, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiBody, ApiOperation, ApiTags } from '@nestjs/swagger';
import { type TicketBody, ticketSchema } from '@roundup/shared';
import { AccessTokenGuard, type AuthContext, CurrentAuth } from '../auth/guards.js';
import { openApiSchema, ZodValidationPipe } from '../common/zod.js';
import { SupportService } from './support.service.js';

@ApiTags('support')
@ApiBearerAuth()
@UseGuards(AccessTokenGuard)
@Controller('support/tickets')
export class SupportController {
  constructor(private readonly support: SupportService) {}

  @Post()
  @HttpCode(201)
  @ApiOperation({ summary: '"Get help": open a ticket (acknowledged within 1 working day)' })
  @ApiBody({ schema: openApiSchema(ticketSchema) })
  create(
    @CurrentAuth() auth: AuthContext,
    @Body(new ZodValidationPipe(ticketSchema)) body: TicketBody,
  ) {
    return this.support.create(auth.userId, body);
  }

  @Get()
  async list(@CurrentAuth() auth: AuthContext) {
    return { tickets: await this.support.listMine(auth.userId) };
  }
}
