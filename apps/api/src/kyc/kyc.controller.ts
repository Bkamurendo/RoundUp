import { Body, Controller, Get, HttpCode, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiBody, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  type KycSubmitBody,
  kycSubmitSchema,
  type KycUploadBody,
  kycUploadSchema,
} from '@roundup/shared';
import { AccessTokenGuard, type AuthContext, ClientIp, CurrentAuth } from '../auth/guards.js';
import { openApiSchema, ZodValidationPipe } from '../common/zod.js';
import { KycService } from './kyc.service.js';

@ApiTags('kyc')
@ApiBearerAuth()
@UseGuards(AccessTokenGuard)
@Controller('kyc')
export class KycController {
  constructor(private readonly kyc: KycService) {}

  @Post('uploads')
  @HttpCode(201)
  @ApiOperation({ summary: 'Presigned upload URL for an ID image or selfie' })
  @ApiBody({ schema: openApiSchema(kycUploadSchema) })
  upload(
    @CurrentAuth() auth: AuthContext,
    @Body(new ZodValidationPipe(kycUploadSchema)) body: KycUploadBody,
  ) {
    return this.kyc.createUpload(auth.userId, body);
  }

  @Post()
  @HttpCode(202)
  @ApiOperation({ summary: 'Submit identity details (tier 1) plus documents (tier 2)' })
  @ApiBody({ schema: openApiSchema(kycSubmitSchema) })
  submit(
    @CurrentAuth() auth: AuthContext,
    @Body(new ZodValidationPipe(kycSubmitSchema)) body: KycSubmitBody,
    @ClientIp() ip: string | null,
  ) {
    return this.kyc.submit(auth.userId, body, ip);
  }

  @Get()
  @ApiOperation({ summary: 'Verification status, tier and limits' })
  status(@CurrentAuth() auth: AuthContext) {
    return this.kyc.status(auth.userId);
  }
}
