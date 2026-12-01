import { Body, Controller, Delete, Get, HttpCode, Post, Put, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiBody, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  type ConsentsBody,
  consentsSchema,
  type PushTokenBody,
  pushTokenSchema,
} from '@roundup/shared';
import { AccessTokenGuard, type AuthContext, ClientIp, CurrentAuth } from '../auth/guards.js';
import { openApiSchema, ZodValidationPipe } from '../common/zod.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { UsersService } from './users.service.js';

@ApiTags('me')
@ApiBearerAuth()
@UseGuards(AccessTokenGuard)
@Controller('me')
export class MeController {
  constructor(
    private readonly users: UsersService,
    private readonly notifications: NotificationsService,
  ) {}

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

  @Put('push-token')
  @HttpCode(204)
  @ApiOperation({
    summary: "Register this device's push token (informational notifications; SMS otherwise)",
  })
  @ApiBody({ schema: openApiSchema(pushTokenSchema) })
  async setPushToken(
    @CurrentAuth() auth: AuthContext,
    @Body(new ZodValidationPipe(pushTokenSchema)) body: PushTokenBody,
  ): Promise<void> {
    await this.notifications.registerPushToken(auth.userId, auth.deviceId, body.token);
  }

  @Delete('push-token')
  @HttpCode(204)
  @ApiOperation({ summary: "Stop push notifications to this device (sign-out, or user's choice)" })
  async removePushToken(@CurrentAuth() auth: AuthContext): Promise<void> {
    await this.notifications.removePushTokens({ userId: auth.userId, deviceId: auth.deviceId });
  }
}
