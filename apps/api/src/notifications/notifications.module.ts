import { Global, Module } from '@nestjs/common';
import {
  ExpoPushAdapter,
  MockNotificationAdapter,
  MockPartnersNotificationAdapter,
  type NotificationAdapter,
  type PushAdapter,
} from '@roundup/adapters';
import type { AppConfig } from '@roundup/shared';
import { APP_CONFIG } from '../config.module.js';
import {
  NOTIFICATION_ADAPTER,
  NotificationsService,
  PUSH_ADAPTER,
} from './notifications.service.js';

export function createNotificationAdapter(config: AppConfig): NotificationAdapter {
  switch (config.NOTIFICATION_ADAPTER) {
    case 'mock':
      // Delivers to the mock-partners SMS inbox so developers can read OTPs.
      return new MockPartnersNotificationAdapter(config.MOCK_PARTNERS_URL);
    case 'memory':
      return new MockNotificationAdapter();
    default:
      throw new Error(`NOTIFICATION_ADAPTER "${config.NOTIFICATION_ADAPTER}" is not implemented`);
  }
}

export function createPushAdapter(
  config: AppConfig,
  notifications: NotificationAdapter,
): PushAdapter | null {
  switch (config.PUSH_ADAPTER) {
    case 'off':
      return null;
    case 'expo':
      return new ExpoPushAdapter(
        config.EXPO_ACCESS_TOKEN ? { accessToken: config.EXPO_ACCESS_TOKEN } : {},
      );
    case 'notification': {
      const send = notifications.sendPush?.bind(notifications);
      return send ? { provider: notifications.provider, sendPush: send } : null;
    }
  }
}

@Global()
@Module({
  providers: [
    { provide: NOTIFICATION_ADAPTER, inject: [APP_CONFIG], useFactory: createNotificationAdapter },
    {
      provide: PUSH_ADAPTER,
      inject: [APP_CONFIG, NOTIFICATION_ADAPTER],
      useFactory: createPushAdapter,
    },
    NotificationsService,
  ],
  exports: [NotificationsService, NOTIFICATION_ADAPTER, PUSH_ADAPTER],
})
export class NotificationsModule {}
