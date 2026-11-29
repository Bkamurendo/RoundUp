import { Module } from '@nestjs/common';
import { AdminAuthGuard } from '../admin/admin-auth.js';
import { PortfolioController } from '../portfolio/portfolio.controller.js';
import { PortfolioService } from '../portfolio/portfolio.service.js';
import { AdminWithdrawalsController, WithdrawalsController } from './withdrawals.controller.js';
import { WithdrawalsService } from './withdrawals.service.js';

@Module({
  controllers: [PortfolioController, WithdrawalsController, AdminWithdrawalsController],
  providers: [PortfolioService, WithdrawalsService, AdminAuthGuard],
  exports: [WithdrawalsService, PortfolioService],
})
export class WithdrawalsModule {}
