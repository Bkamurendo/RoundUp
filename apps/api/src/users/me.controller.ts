import { Body, Controller, Get, HttpCode, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiBody, ApiOperation, ApiTags } from '@nestjs/swagger';
import { type ConsentsBody, consentsSchema } from '@roundup/shared';
import { AccessTokenGuard, type AuthContext, ClientIp, CurrentAuth } from '../auth/guards.js';
import { openApiSchema, ZodValidationPipe } from '../common/zod.js';
import { UsersService } from './users.service.js';

@ApiTags('me')
@ApiBearerAuth()
@UseGuards(AccessTokenGuard)
@Controller('me')
export class MeController {
  constructor(private readonly users: UsersService) {}

  @Get()
  @ApiOperation({ summary: 'Profile, KYC tier, limits and consent status' })
  me(@CurrentAuth() auth: AuthContext) {
    return this.users.me(auth.userId);
  }

  @Post('consents')
  @HttpCode(200)
  @ApiOperation({ summary: 'Accept the current terms / risk disclosure / data consent versions' })
  @ApiBody({ schema: openApiSchema(consentsSchema) })
  async consents(
    @CurrentAuth() auth: AuthContext,
    @Body(new ZodValidationPipe(consentsSchema)) body: ConsentsBody,
    @ClientIp() ip: string | null,
  ) {
    return { consents: await this.users.acceptConsents(auth.userId, body, ip) };
  }
}
