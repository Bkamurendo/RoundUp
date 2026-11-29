import { Module } from '@nestjs/common';
import { KycModule } from '../kyc/kyc.module.js';
import { SweepModule } from '../sweep/sweep.module.js';
import { AdminAuthGuard } from './admin-auth.js';
import { AdminKycController } from './admin-kyc.controller.js';
import { AdminSweepsController } from './admin-sweeps.controller.js';

@Module({
  imports: [KycModule, SweepModule],
  controllers: [AdminKycController, AdminSweepsController],
  providers: [AdminAuthGuard],
})
export class AdminModule {}
