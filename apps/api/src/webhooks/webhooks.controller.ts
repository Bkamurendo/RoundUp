import { Controller, HttpCode, Param, Post, type RawBodyRequest, Req } from '@nestjs/common';
import { ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { WebhooksService } from './webhooks.service.js';

/** Public, signature-verified partner webhooks (docs/API.md). */
@ApiTags('webhooks')
@ApiHeader({ name: 'X-Event-Id', required: true })
@ApiHeader({ name: 'X-Timestamp', required: true, description: 'Unix seconds; ±5 min tolerance' })
@ApiHeader({
  name: 'X-Signature',
  required: true,
  description: 'hex HMAC-SHA256 of `${timestamp}.${eventId}.${rawBody}`',
})
@Controller('webhooks')
export class WebhooksController {
  constructor(private readonly webhooks: WebhooksService) {}

  @Post('wallet/:provider')
  @HttpCode(200)
  @ApiOperation({ summary: 'Wallet/bank events: transactions, debit results, consent changes' })
  wallet(@Param('provider') provider: string, @Req() req: RawBodyRequest<Request>) {
    return this.webhooks.wallet(provider, req.headers, req.rawBody);
  }

  @Post('fund/:fundId')
  @HttpCode(200)
  @ApiOperation({ summary: 'Fund manager events: order confirmations, prices, payouts' })
  fund(@Param('fundId') fundId: string, @Req() req: RawBodyRequest<Request>) {
    return this.webhooks.fundEvent(fundId, req.headers, req.rawBody);
  }

  @Post('kyc/:provider')
  @HttpCode(200)
  @ApiOperation({ summary: 'KYC provider results' })
  kyc(@Param('provider') provider: string, @Req() req: RawBodyRequest<Request>) {
    return this.webhooks.kycEvent(provider, req.headers, req.rawBody);
  }
}
