import { Body, Controller, HttpCode, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiBody, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  type OtpRequest,
  otpRequestSchema,
  type OtpVerify,
  otpVerifySchema,
  type PinBody,
  pinSchema,
  type RefreshBody,
  refreshSchema,
} from '@roundup/shared';
import { openApiSchema, ZodValidationPipe } from '../common/zod.js';
import { AuthService } from './auth.service.js';
import { AccessTokenGuard, type AuthContext, ClientIp, CurrentAuth } from './guards.js';

@ApiTags('auth')
@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Post('otp/request')
  @HttpCode(202)
  @ApiOperation({ summary: 'Send a one-time code by SMS (public, rate-limited)' })
  @ApiBody({ schema: openApiSchema(otpRequestSchema) })
  requestOtp(
    @Body(new ZodValidationPipe(otpRequestSchema)) body: OtpRequest,
    @ClientIp() ip: string | null,
  ) {
    return this.auth.requestOtp(body.phone, ip);
  }

  @Post('otp/verify')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Verify the code; signs up or signs in. Returns access + refresh tokens',
  })
  @ApiBody({ schema: openApiSchema(otpVerifySchema) })
  verifyOtp(
    @Body(new ZodValidationPipe(otpVerifySchema)) body: OtpVerify,
    @ClientIp() ip: string | null,
  ) {
    return this.auth.verifyOtp(body, ip);
  }

  @Post('refresh')
  @HttpCode(200)
  @ApiOperation({ summary: 'Rotate tokens (refresh token is bound to the device)' })
  @ApiBody({ schema: openApiSchema(refreshSchema) })
  refresh(
    @Body(new ZodValidationPipe(refreshSchema)) body: RefreshBody,
    @ClientIp() ip: string | null,
  ) {
    return this.auth.refresh(body.refreshToken, body.deviceId, ip);
  }

  @Post('pin')
  @HttpCode(204)
  @UseGuards(AccessTokenGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Set a 4–6 digit PIN (first time only)' })
  @ApiBody({ schema: openApiSchema(pinSchema) })
  async setPin(
    @CurrentAuth() auth: AuthContext,
    @Body(new ZodValidationPipe(pinSchema)) body: PinBody,
    @ClientIp() ip: string | null,
  ): Promise<void> {
    await this.auth.setPin(auth.userId, body.pin, ip);
  }

  @Post('pin/verify')
  @HttpCode(200)
  @UseGuards(AccessTokenGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Verify PIN; returns a short-lived X-PIN-Token for sensitive actions' })
  @ApiBody({ schema: openApiSchema(pinSchema) })
  verifyPin(
    @CurrentAuth() auth: AuthContext,
    @Body(new ZodValidationPipe(pinSchema)) body: PinBody,
    @ClientIp() ip: string | null,
  ) {
    return this.auth.verifyPin(auth.userId, body.pin, ip);
  }
}
