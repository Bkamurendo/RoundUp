import { hash as argonHash, verify as argonVerify } from '@node-rs/argon2';
import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import type { AppConfig, OtpVerify } from '@roundup/shared';
import { AuditService } from '../audit/audit.service.js';
import { ApiError, Errors } from '../common/api-error.js';
import { APP_CONFIG } from '../config.module.js';
import { FieldCryptoService } from '../infra/field-crypto.service.js';
import { PrismaService } from '../infra/prisma.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { OtpService } from './otp.service.js';
import { normalisePhone } from './phone.js';
import { isWeakPin } from './pin-policy.js';
import { type TokenPair, TokensService } from './tokens.service.js';

export interface SignInResult extends TokenPair {
  user: { id: string; isNew: boolean; hasPin: boolean };
}

@Injectable()
export class AuthService {
  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly prisma: PrismaService,
    private readonly crypto: FieldCryptoService,
    private readonly otp: OtpService,
    private readonly tokens: TokensService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
  ) {}

  private phoneIdentity(input: string): { phone: string; phoneHash: string } {
    const phone = normalisePhone(input, this.config.DEFAULT_PHONE_REGION);
    return { phone, phoneHash: this.crypto.hash(phone, 'phone') };
  }

  async requestOtp(phoneInput: string, ip: string | null): Promise<{ expiresInSeconds: number }> {
    const { phone, phoneHash } = this.phoneIdentity(phoneInput);
    // Same response whether or not the number is registered (no account enumeration).
    return this.otp.request(phone, phoneHash, ip);
  }

  /** Verify OTP, then sign up (new phone) or sign in, binding the session to the device. */
  async verifyOtp(body: OtpVerify, ip: string | null): Promise<SignInResult> {
    const { phone, phoneHash } = this.phoneIdentity(body.phone);
    await this.otp.verify(phoneHash, body.code);

    const existing = await this.prisma.user.findUnique({ where: { phoneHash } });
    if (existing && existing.status !== 'ACTIVE') {
      throw new ApiError(HttpStatus.FORBIDDEN, 'ACCOUNT_INACTIVE', 'Account is not active');
    }

    const result = await this.prisma.$transaction(async (tx) => {
      const user =
        existing ??
        (await tx.user.create({
          data: {
            phoneEnc: this.crypto.encrypt(phone),
            phoneHash,
            roundUpSettings: {
              create: { weeklyCapCents: BigInt(this.config.DEFAULT_WEEKLY_CAP_CENTS) },
            },
          },
        }));

      const knownDevice = await tx.device.findUnique({
        where: { userId_deviceKey: { userId: user.id, deviceKey: body.deviceId } },
      });
      const device = knownDevice
        ? await tx.device.update({
            where: { id: knownDevice.id },
            data: { lastSeenAt: new Date() },
          })
        : await tx.device.create({
            data: { userId: user.id, deviceKey: body.deviceId, label: body.deviceLabel ?? null },
          });

      await this.audit.record(
        {
          actorType: 'USER',
          actorId: user.id,
          action: existing ? 'USER_SIGNED_IN' : 'USER_SIGNED_UP',
          entity: 'User',
          entityId: user.id,
          after: { deviceId: device.id, newDevice: !knownDevice },
          ip,
        },
        tx,
      );
      const tokens = await this.tokens.issue(user.id, device.id, tx);
      return { user, tokens, newDeviceForExistingUser: Boolean(existing) && !knownDevice };
    });

    if (result.newDeviceForExistingUser) {
      await this.notifications.sendSms({
        userId: result.user.id,
        phone,
        template: 'NEW_DEVICE_LOGIN',
      });
    }
    return {
      ...result.tokens,
      user: { id: result.user.id, isNew: !existing, hasPin: result.user.pinHash !== null },
    };
  }

  async refresh(refreshToken: string, deviceKey: string, ip: string | null): Promise<TokenPair> {
    return this.tokens.rotate(refreshToken, deviceKey, ip);
  }

  /** Set the PIN for the first time. Changing a PIN is a separate (later) flow. */
  async setPin(userId: string, pin: string, ip: string | null): Promise<void> {
    if (isWeakPin(pin)) {
      throw Errors.validation('PIN is too easy to guess', {
        fields: [{ path: 'pin', message: 'avoid repeated or sequential digits' }],
      });
    }
    const pinHash = await argonHash(pin);
    await this.prisma.$transaction(async (tx) => {
      const updated = await tx.user.updateMany({
        where: { id: userId, pinHash: null },
        data: { pinHash },
      });
      if (updated.count !== 1) throw Errors.conflict('PIN_ALREADY_SET', 'A PIN is already set');
      await this.audit.record(
        {
          actorType: 'USER',
          actorId: userId,
          action: 'PIN_SET',
          entity: 'User',
          entityId: userId,
          ip,
        },
        tx,
      );
    });
  }

  /**
   * Verify the PIN and issue a short-lived X-PIN-Token. After PIN_MAX_ATTEMPTS consecutive
   * failures the PIN locks; unlocking is an ops/recovery flow (later milestone).
   */
  async verifyPin(
    userId: string,
    pin: string,
    ip: string | null,
  ): Promise<{ pinToken: string; expiresIn: number }> {
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    if (!user.pinHash) throw Errors.conflict('PIN_NOT_SET', 'Set a PIN first');
    if (user.pinLockedAt)
      throw Errors.locked('PIN_LOCKED', 'PIN is locked after too many attempts');

    if (await argonVerify(user.pinHash, pin)) {
      if (user.pinFailedAttempts > 0) {
        await this.prisma.user.update({ where: { id: userId }, data: { pinFailedAttempts: 0 } });
      }
      return this.tokens.issuePinToken(userId);
    }

    const max = this.config.PIN_MAX_ATTEMPTS;
    const after = await this.prisma.user.update({
      where: { id: userId },
      data: { pinFailedAttempts: { increment: 1 } },
    });
    if (after.pinFailedAttempts >= max) {
      await this.prisma.$transaction(async (tx) => {
        await tx.user.update({ where: { id: userId }, data: { pinLockedAt: new Date() } });
        await this.audit.record(
          { actorType: 'SYSTEM', action: 'PIN_LOCKED', entity: 'User', entityId: userId, ip },
          tx,
        );
      });
      await this.notifications.sendSms({
        userId,
        phone: this.crypto.decrypt(user.phoneEnc),
        template: 'PIN_LOCKED',
      });
      throw Errors.locked('PIN_LOCKED', 'PIN is locked after too many attempts');
    }
    throw new ApiError(HttpStatus.UNAUTHORIZED, 'PIN_INVALID', 'PIN is incorrect', {
      attemptsRemaining: max - after.pinFailedAttempts,
    });
  }
}
