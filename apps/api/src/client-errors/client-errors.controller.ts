import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiBody, ApiOperation, ApiTags } from '@nestjs/swagger';
import { type ClientErrorBody, clientErrorSchema } from '@roundup/shared';
import { AdminAuthGuard, Roles } from '../admin/admin-auth.js';
import { ClientIp } from '../auth/guards.js';
import { ApiError } from '../common/api-error.js';
import { openApiSchema, ZodValidationPipe } from '../common/zod.js';
import { ClientErrorsService } from './client-errors.service.js';

@ApiTags('app')
@Controller('client-errors')
export class ClientErrorsController {
  constructor(private readonly errors: ClientErrorsService) {}

  /** Public: crashes can happen before sign-in. Rate-limited per IP; scrubbed on arrival. */
  @Post()
  @HttpCode(202)
  @ApiOperation({ summary: 'Report an app crash or unhandled error (no personal data)' })
  @ApiBody({ schema: openApiSchema(clientErrorSchema) })
  async report(
    @Body(new ZodValidationPipe(clientErrorSchema)) body: ClientErrorBody,
    @ClientIp() ip: string | null,
  ) {
    await this.errors.record(body, ip);
    return { accepted: true };
  }
}

@ApiTags('admin')
@ApiBearerAuth()
@UseGuards(AdminAuthGuard)
@Controller('admin/v1/app-errors')
export class AdminClientErrorsController {
  constructor(private readonly errors: ClientErrorsService) {}

  @Get()
  @Roles('OPS', 'COMPLIANCE', 'READ_ONLY')
  @ApiOperation({ summary: 'App errors grouped by cause, most frequent first' })
  async groups(@Query('days') days?: string) {
    const d = Math.min(Math.max(Number(days ?? 7) || 7, 1), 90);
    return { days: d, groups: await this.errors.groups(d) };
  }

  @Get(':fingerprint')
  @Roles('OPS', 'COMPLIANCE', 'READ_ONLY')
  @ApiOperation({ summary: 'Latest occurrence of one error group, with its stack trace' })
  async latest(@Param('fingerprint') fingerprint: string) {
    const e = await this.errors.latest(fingerprint);
    if (!e) throw new ApiError(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'Unknown error group');
    return e;
  }
}
