import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  type NotificationAdapter,
  type PushAdapter,
  PushTokenInvalidError,
} from '@roundup/adapters';
import { isPushTemplate, maskPhone, pushText } from '@roundup/shared';
import { FieldCryptoService } from '../infra/field-crypto.service.js';
import { PrismaService } from '../infra/prisma.service.js';

export const NOTIFICATION_ADAPTER = Symbol('NOTIFICATION_ADAPTER');
/** Push delivery; `null` when push is off (PUSH_ADAPTER=off). */
export const PUSH_ADAPTER = Symbol('PUSH_ADAPTER');

export type SmsTemplate =
  | 'OTP'
  | 'NEW_DEVICE_LOGIN'
  | 'PIN_LOCKED'
  | 'KYC_RESULT'
  | 'SWEEP_INVESTED'
  | 'DEBIT_FAILED'
  | 'WITHDRAWAL_PAID'
  | 'WITHDRAWAL_FAILED'
  | 'ACCOUNT_CLOSED';

@Injectable()
export class NotificationsService {
  private readonly logger = new Logger('Notifications');

  constructor(
    private readonly prisma: PrismaService,
    private readonly crypto: FieldCryptoService,
    @Inject(NOTIFICATION_ADAPTER) private readonly adapter: NotificationAdapter,
    @Inject(PUSH_ADAPTER) private readonly push: PushAdapter | null,
  ) {}

  // ---------- Push tokens (one per signed-in device) ----------

  /** Store this device's push token. A token moves with the phone: it is removed from any
   *  other device (e.g. a previous account signed in on the same phone). */
  async registerPushToken(userId: string, deviceId: string, token: string): Promise<void> {
    const pushTokenHash = this.crypto.hash(token, 'push');
    await this.prisma.$transaction([
      this.prisma.device.updateMany({
        where: { pushTokenHash, id: { not: deviceId } },
        data: { pushTokenEnc: null, pushTokenHash: null, pushUpdatedAt: new Date() },
      }),
      this.prisma.device.update({
        where: { id: deviceId, userId },
        data: {
          pushTokenEnc: this.crypto.encrypt(token),
          pushTokenHash,
          pushUpdatedAt: new Date(),
        },
      }),
    ]);
  }

  async removePushTokens(where: { userId: string; deviceId?: string }): Promise<void> {
    await this.prisma.device.updateMany({
      where: { userId: where.userId, ...(where.deviceId ? { id: where.deviceId } : {}) },
      data: { pushTokenEnc: null, pushTokenHash: null, pushUpdatedAt: new Date() },
    });
  }

  /**
   * Informational message to a user: push to their signed-in devices if they have any (free,
   * and no phone number leaves the platform), otherwise SMS. Security messages use `sendSms`
   * directly so they always reach the phone number (DECISIONS #109).
   */
  async notify(input: {
    userId: string;
    phone: string;
    template: SmsTemplate;
    vars?: Record<string, string>;
  }): Promise<'PUSH' | 'SMS'> {
    if (this.push && isPushTemplate(input.template)) {
      const devices = await this.prisma.device.findMany({
        where: { userId: input.userId, pushTokenEnc: { not: null } },
        select: { id: true, pushTokenEnc: true },
      });
      if (devices.length > 0) {
        const { title, body } = pushText(input.template, input.vars);
        let delivered = 0;
        for (const d of devices) {
          try {
            await this.push.sendPush(this.crypto.decrypt(d.pushTokenEnc!), title, body);
            delivered += 1;
          } catch (err) {
            if (err instanceof PushTokenInvalidError) {
              await this.removePushTokens({ userId: input.userId, deviceId: d.id });
            } else {
              this.logger.warn(`push ${input.template} failed: ${(err as Error).message}`);
            }
          }
        }
        if (delivered > 0) {
          await this.prisma.notification.create({
            data: {
              userId: input.userId,
              channel: 'PUSH',
              template: input.template,
              status: 'SENT',
              sentAt: new Date(),
            },
          });
          return 'PUSH';
        }
      }
    }
    await this.sendSms(input);
    return 'SMS';
  }

  /**
   * Send an SMS and record it. Only the template name is stored — never the variables, which can
   * include OTPs. Failures are recorded and logged (masked), not thrown, except for OTPs where
   * the caller must know delivery failed.
   */
  async sendSms(input: {
    userId: string | null;
    phone: string;
    template: SmsTemplate;
    vars?: Record<string, string>;
    throwOnFailure?: boolean;
  }): Promise<void> {
    const n = await this.prisma.notification.create({
      data: { userId: input.userId, channel: 'SMS', template: input.template },
    });
    try {
      await this.adapter.sendSms(input.phone, input.template, input.vars ?? {});
      await this.prisma.notification.update({
        where: { id: n.id },
        data: { status: 'SENT', sentAt: new Date() },
      });
    } catch (err) {
      await this.prisma.notification.update({ where: { id: n.id }, data: { status: 'FAILED' } });
      this.logger.warn(`SMS ${input.template} to ${maskPhone(input.phone)} failed`);
      if (input.throwOnFailure) throw err;
    }
  }
}
