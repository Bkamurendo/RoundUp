import { Body, Controller, Delete, Get, HttpCode, Param, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiBody, ApiOperation, ApiSecurity, ApiTags } from '@nestjs/swagger';
import { type SourceStartBody, sourceStartSchema } from '@roundup/shared';
import {
  AccessTokenGuard,
  type AuthContext,
  ClientIp,
  CurrentAuth,
  PinTokenGuard,
} from '../auth/guards.js';
import { openApiSchema, ZodValidationPipe } from '../common/zod.js';
import { SourcesService } from './sources.service.js';

@ApiTags('sources')
@ApiBearerAuth()
@UseGuards(AccessTokenGuard)
@Controller('sources')
export class SourcesController {
  constructor(private readonly sources: SourcesService) {}

  @Get()
  @ApiOperation({ summary: 'Linked payment sources (masked)' })
  async list(@CurrentAuth() auth: AuthContext) {
    return { sources: await this.sources.list(auth.userId) };
  }

  @Post()
  @HttpCode(201)
  @ApiOperation({
    summary: 'Start linking; returns the partner consent flow (requires KYC + consents)',
  })
  @ApiBody({ schema: openApiSchema(sourceStartSchema) })
  start(
    @CurrentAuth() auth: AuthContext,
    @Body(new ZodValidationPipe(sourceStartSchema)) body: SourceStartBody,
    @ClientIp() ip: string | null,
  ) {
    return this.sources.start(auth.userId, body, ip);
  }

  @Post(':id/confirm')
  @HttpCode(200)
  @ApiOperation({ summary: 'Complete linking after partner consent; stores consent + mandate' })
  confirm(
    @CurrentAuth() auth: AuthContext,
    @Param('id') id: string,
    @ClientIp() ip: string | null,
  ) {
    return this.sources.confirm(auth.userId, id, ip);
  }

  @Delete(':id')
  @HttpCode(200)
  @UseGuards(PinTokenGuard)
  @ApiSecurity('pin-token')
  @ApiOperation({
    summary: 'Unlink (PIN). Revokes consent at the partner and cancels pending round-ups',
  })
  unlink(@CurrentAuth() auth: AuthContext, @Param('id') id: string, @ClientIp() ip: string | null) {
    return this.sources.unlink(auth.userId, id, ip);
  }
}
