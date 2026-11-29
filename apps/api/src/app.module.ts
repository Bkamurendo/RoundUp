import { type DynamicModule, Module } from '@nestjs/common';
import type { AppConfig } from '@roundup/shared';
import { AuditModule } from './audit/audit.module.js';
import { AuthModule } from './auth/auth.module.js';
import { ConfigModule } from './config.module.js';
import { HealthController } from './health/health.controller.js';
import { InfraModule } from './infra/infra.module.js';
import { NotificationsModule } from './notifications/notifications.module.js';
import { UsersModule } from './users/users.module.js';

@Module({})
export class AppModule {
  static register(config?: AppConfig): DynamicModule {
    return {
      module: AppModule,
      imports: [
        ConfigModule.forRoot(config),
        InfraModule,
        AuditModule,
        NotificationsModule,
        AuthModule,
        UsersModule,
      ],
      controllers: [HealthController],
    };
  }
}
