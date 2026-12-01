import { Controller, Get, HttpCode, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiSecurity, ApiTags } from '@nestjs/swagger';
import {
  AccessTokenGuard,
  type AuthContext,
  ClientIp,
  CurrentAuth,
  PinTokenGuard,
} from '../auth/guards.js';
import { AccountService } from './account.service.js';

@ApiTags('me')
@ApiBearerAuth()
@UseGuards(AccessTokenGuard)
@Controller('me')
export class AccountController {
  constructor(private readonly account: AccountService) {}

  @Get('export')
  @ApiOperation({ summary: 'Download all personal and financial data held about the user (JSON)' })
  export(@CurrentAuth() auth: AuthContext, @ClientIp() ip: string | null) {
    return this.account.export(auth.userId, ip);
  }

  @Post('close')
  @HttpCode(200)
  @UseGuards(PinTokenGuard)
  @ApiSecurity('pin-token')
  @ApiOperation({
    summary:
      'Close the account (PIN). Needs a zero balance and nothing in flight; unlinks every source',
  })
  close(@CurrentAuth() auth: AuthContext, @ClientIp() ip: string | null) {
    return this.account.close(auth.userId, ip);
  }
}
