import { Global, Module } from '@nestjs/common';
import { MockNotificationAdapter, type NotificationAdapter } from '@roundup/adapters';
import type { AppConfig } from '@roundup/shared';
import { APP_CONFIG } from '../config.module.js';
import { NOTIFICATION_ADAPTER, NotificationsService } from './notifications.service.js';

export function createNotificationAdapter(config: AppConfig): NotificationAdapter {
  switch (config.NOTIFICATION_ADAPTER) {
    case 'mock':
      return new MockNotificationAdapter();
    default:
      throw new Error(`NOTIFICATION_ADAPTER "${config.NOTIFICATION_ADAPTER}" is not implemented`);
  }
}

@Global()
@Module({
  providers: [
    { provide: NOTIFICATION_ADAPTER, inject: [APP_CONFIG], useFactory: createNotificationAdapter },
    NotificationsService,
  ],
  exports: [NotificationsService, NOTIFICATION_ADAPTER],
})
export class NotificationsModule {}
