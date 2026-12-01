import { Module } from '@nestjs/common';
import { SourcesModule } from '../sources/sources.module.js';
import { WithdrawalsModule } from '../withdrawals/withdrawals.module.js';
import { AccountController } from './account.controller.js';
import { AccountService } from './account.service.js';

@Module({
  imports: [SourcesModule, WithdrawalsModule],
  controllers: [AccountController],
  providers: [AccountService],
})
export class AccountModule {}
