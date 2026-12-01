import { Inject, Injectable, Logger } from '@nestjs/common';
import { type NotificationAdapter } from '@roundup/adapters';
import { maskPhone } from '@roundup/shared';
import { PrismaService } from '../infra/prisma.service.js';

export const NOTIFICATION_ADAPTER = Symbol('NOTIFICATION_ADAPTER');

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
    @Inject(NOTIFICATION_ADAPTER) private readonly adapter: NotificationAdapter,
  ) {}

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
