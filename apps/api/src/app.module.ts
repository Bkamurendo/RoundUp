import { type DynamicModule, Module } from '@nestjs/common';
import type { AppConfig } from '@roundup/shared';
import { AccountModule } from './account/account.module.js';
import { AdaptersModule } from './adapters/adapters.module.js';
import { AdminAuthModule } from './admin/admin-auth.module.js';
import { AdminModule } from './admin/admin.module.js';
import { AuditModule } from './audit/audit.module.js';
import { ClientErrorsModule } from './client-errors/client-errors.module.js';
import { AuthModule } from './auth/auth.module.js';
import { ComplianceModule } from './compliance/compliance.module.js';
import { ConfigModule } from './config.module.js';
import { FundModule } from './fund/fund.service.js';
import { HealthController } from './health/health.controller.js';
import { InfraModule } from './infra/infra.module.js';
import { JobsModule } from './jobs/jobs.module.js';
import { KycModule } from './kyc/kyc.module.js';
import { MonitoringModule } from './monitoring/monitoring.module.js';
import { PilotModule } from './pilot/pilot.module.js';
import { NotificationsModule } from './notifications/notifications.module.js';
import { OutboxModule } from './outbox/outbox.module.js';
import { RoundUpsModule } from './roundups/roundups.module.js';
import { ReconciliationModule } from './reconciliation/reconciliation.module.js';
import { SourcesModule } from './sources/sources.module.js';
import { SupportModule } from './support/support.module.js';
import { SweepModule } from './sweep/sweep.module.js';
import { UsersModule } from './users/users.module.js';
import { WebhooksModule } from './webhooks/webhooks.module.js';
import { WithdrawalsModule } from './withdrawals/withdrawals.module.js';

@Module({})
export class AppModule {
  static register(config?: AppConfig): DynamicModule {
    return {
      module: AppModule,
      imports: [
        ConfigModule.forRoot(config),
        InfraModule,
        AuditModule,
        MonitoringModule,
        AdaptersModule,
        ComplianceModule,
        OutboxModule,
        FundModule,
        NotificationsModule,
        AuthModule,
        UsersModule,
        AccountModule,
        ClientErrorsModule,
        PilotModule,
        KycModule,
        SourcesModule,
        RoundUpsModule,
        SweepModule,
        WithdrawalsModule,
        WebhooksModule,
        SupportModule,
        ReconciliationModule,
        JobsModule,
        AdminAuthModule,
        AdminModule,
      ],
      controllers: [HealthController],
    };
  }
}
