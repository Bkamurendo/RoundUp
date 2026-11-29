import { randomInt, timingSafeEqual } from 'node:crypto';
import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import type { AppConfig } from '@roundup/shared';
import { ApiError, Errors } from '../common/api-error.js';
import { APP_CONFIG } from '../config.module.js';
import { FieldCryptoService } from '../infra/field-crypto.service.js';
import { RedisService } from '../infra/redis.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';

interface StoredOtp {
  h: string; // keyed hash of the code — the code itself is never stored
  a: number; // failed verification attempts
}

/**
 * One-time passcodes over SMS. Codes live only in Redis (hashed, TTL = OTP_TTL_SECONDS).
 * Requests are rate-limited per phone and per IP; verification attempts are capped per code.
 */
@Injectable()
export class OtpService {
  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly redis: RedisService,
    private readonly crypto: FieldCryptoService,
    private readonly notifications: NotificationsService,
  ) {}

  private key(phoneHash: string): string {
    return `otp:code:${phoneHash}`;
  }

  async request(
    phone: string,
    phoneHash: string,
    ip: string | null,
  ): Promise<{ expiresInSeconds: number }> {
    const window = this.config.OTP_REQUEST_WINDOW_SECONDS;
    const perPhone = await this.redis.hit(`otp:req:phone:${phoneHash}`, window);
    if (perPhone > this.config.OTP_REQUESTS_PER_WINDOW) {
      throw Errors.tooManyRequests('Too many codes requested. Try again later.', window);
    }
    if (ip) {
      const perIp = await this.redis.hit(`otp:req:ip:${ip}`, window);
      if (perIp > this.config.OTP_IP_REQUESTS_PER_WINDOW) {
        throw Errors.tooManyRequests('Too many requests. Try again later.', window);
      }
    }

    const code = randomInt(0, 1_000_000).toString().padStart(6, '0');
    const stored: StoredOtp = { h: this.crypto.hash(code, `otp:${phoneHash}`), a: 0 };
    await this.redis.set(
      this.key(phoneHash),
      JSON.stringify(stored),
      'EX',
      this.config.OTP_TTL_SECONDS,
    );
    await this.notifications.sendSms({
      userId: null,
      phone,
      template: 'OTP',
      vars: {
        code,
        appName: this.config.APP_NAME,
        minutes: String(Math.ceil(this.config.OTP_TTL_SECONDS / 60)),
      },
      throwOnFailure: true,
    });
    return { expiresInSeconds: this.config.OTP_TTL_SECONDS };
  }

  /** Verify and consume a code. Too many wrong attempts invalidates the code. */
  async verify(phoneHash: string, code: string): Promise<void> {
    const invalid = new ApiError(
      HttpStatus.BAD_REQUEST,
      'OTP_INVALID',
      'Code is incorrect or has expired',
    );
    const key = this.key(phoneHash);
    const raw = await this.redis.get(key);
    if (!raw) throw invalid;
    const stored = JSON.parse(raw) as StoredOtp;

    const expected = Buffer.from(stored.h, 'hex');
    const actual = Buffer.from(this.crypto.hash(code, `otp:${phoneHash}`), 'hex');
    if (expected.length === actual.length && timingSafeEqual(expected, actual)) {
      // Single use: only the caller that deletes the key wins (guards concurrent verifies).
      if ((await this.redis.del(key)) !== 1) throw invalid;
      return;
    }

    stored.a += 1;
    if (stored.a >= this.config.OTP_MAX_VERIFY_ATTEMPTS) {
      await this.redis.del(key);
    } else {
      await this.redis.set(key, JSON.stringify(stored), 'KEEPTTL');
    }
    throw invalid;
  }
}
