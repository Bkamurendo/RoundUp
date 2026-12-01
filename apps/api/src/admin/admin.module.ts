import { Module } from '@nestjs/common';
import { KycModule } from '../kyc/kyc.module.js';
import { ReconciliationModule } from '../reconciliation/reconciliation.module.js';
import { SupportModule } from '../support/support.module.js';
import { SweepModule } from '../sweep/sweep.module.js';
import { WebhooksModule } from '../webhooks/webhooks.module.js';
import { AdminAuthController, AdminConsoleController } from './admin-console.controller.js';
import { AdminKycController } from './admin-kyc.controller.js';
import { AdminOpsController } from './admin-ops.controller.js';
import { AdminSweepsController } from './admin-sweeps.controller.js';
import { AdminUsersService } from './admin-users.service.js';

@Module({
  imports: [KycModule, SweepModule, ReconciliationModule, SupportModule, WebhooksModule],
  controllers: [
    AdminAuthController,
    AdminConsoleController,
    AdminKycController,
    AdminOpsController,
    AdminSweepsController,
  ],
  providers: [AdminUsersService],
})
export class AdminModule {}
