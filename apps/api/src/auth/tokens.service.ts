import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import type { AppConfig } from '@roundup/shared';
import { ApiError, Errors } from '../common/api-error.js';
import { durationToSeconds } from '../common/duration.js';
import { APP_CONFIG } from '../config.module.js';
import { AuditService } from '../audit/audit.service.js';
import { PrismaService, type Tx } from '../infra/prisma.service.js';

export interface AccessClaims {
  sub: string;
  did: string;
  typ: 'access';
}

export interface PinClaims {
  sub: string;
  typ: 'pin';
}

export interface TokenPair {
  accessToken: string;
  refreshToken: string;
  tokenType: 'Bearer';
  expiresIn: number;
}

const sha256 = (v: string): string => createHash('sha256').update(v).digest('hex');

@Injectable()
export class TokensService {
  private readonly accessTtl: number;
  private readonly refreshTtl: number;

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly jwt: JwtService,
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {
    this.accessTtl = durationToSeconds(config.ACCESS_TOKEN_TTL);
    this.refreshTtl = durationToSeconds(config.REFRESH_TOKEN_TTL);
  }

  /** Issue an access token + a new refresh-token family bound to the device. */
  async issue(userId: string, deviceId: string, tx?: Tx): Promise<TokenPair> {
    return this.mint(userId, deviceId, randomUUID(), tx ?? this.prisma);
  }

  private async mint(
    userId: string,
    deviceId: string,
    familyId: string,
    db: Tx | PrismaService,
  ): Promise<TokenPair> {
    const refreshToken = randomBytes(32).toString('base64url');
    await db.refreshToken.create({
      data: {
        userId,
        deviceId,
        familyId,
        tokenHash: sha256(refreshToken),
        expiresAt: new Date(Date.now() + this.refreshTtl * 1000),
      },
    });
    const claims: AccessClaims = { sub: userId, did: deviceId, typ: 'access' };
    const accessToken = await this.jwt.signAsync(claims, {
      secret: this.config.JWT_ACCESS_SECRET,
      expiresIn: this.accessTtl,
    });
    return { accessToken, refreshToken, tokenType: 'Bearer', expiresIn: this.accessTtl };
  }

  /**
   * Rotate a refresh token. The token must belong to the presenting device. Re-use of an already
   * rotated or revoked token revokes the whole family (likely theft) and is audited.
   */
  async rotate(refreshToken: string, deviceKey: string, ip: string | null): Promise<TokenPair> {
    const invalid = Errors.unauthorized('REFRESH_INVALID', 'Refresh token is invalid or expired');
    const record = await this.prisma.refreshToken.findUnique({
      where: { tokenHash: sha256(refreshToken) },
      include: { device: true, user: true },
    });
    if (!record) throw invalid;

    if (record.rotatedAt || record.revokedAt) {
      await this.prisma.refreshToken.updateMany({
        where: { familyId: record.familyId, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      await this.audit.record({
        actorType: 'SYSTEM',
        action: 'REFRESH_TOKEN_REUSE_DETECTED',
        entity: 'User',
        entityId: record.userId,
        after: { familyId: record.familyId },
        ip,
      });
      throw invalid;
    }
    if (record.expiresAt <= new Date() || record.device.deviceKey !== deviceKey) throw invalid;
    if (record.user.status !== 'ACTIVE') {
      throw new ApiError(HttpStatus.FORBIDDEN, 'ACCOUNT_INACTIVE', 'Account is not active');
    }

    return this.prisma.$transaction(async (tx) => {
      // Conditional update guards against two concurrent rotations of the same token.
      const claimed = await tx.refreshToken.updateMany({
        where: { id: record.id, rotatedAt: null, revokedAt: null },
        data: { rotatedAt: new Date() },
      });
      if (claimed.count !== 1) throw invalid;
      await tx.device.update({ where: { id: record.deviceId }, data: { lastSeenAt: new Date() } });
      return this.mint(record.userId, record.deviceId, record.familyId, tx);
    });
  }

  async verifyAccess(token: string): Promise<AccessClaims> {
    try {
      const claims = await this.jwt.verifyAsync<AccessClaims>(token, {
        secret: this.config.JWT_ACCESS_SECRET,
      });
      if (claims.typ !== 'access') throw new Error('wrong token type');
      return claims;
    } catch {
      throw Errors.unauthorized('TOKEN_INVALID', 'Access token is invalid or expired');
    }
  }

  async issuePinToken(userId: string): Promise<{ pinToken: string; expiresIn: number }> {
    const ttl = this.config.PIN_TOKEN_TTL_SECONDS;
    const claims: PinClaims = { sub: userId, typ: 'pin' };
    const pinToken = await this.jwt.signAsync(claims, {
      secret: this.config.JWT_ACCESS_SECRET,
      expiresIn: ttl,
    });
    return { pinToken, expiresIn: ttl };
  }

  /** Verify an X-PIN-Token belongs to `userId` (used by PinTokenGuard on sensitive actions). */
  async verifyPinToken(token: string, userId: string): Promise<void> {
    let claims: PinClaims;
    try {
      claims = await this.jwt.verifyAsync<PinClaims>(token, {
        secret: this.config.JWT_ACCESS_SECRET,
      });
    } catch {
      throw Errors.unauthorized('PIN_TOKEN_INVALID', 'PIN confirmation is invalid or expired');
    }
    if (claims.typ !== 'pin' || claims.sub !== userId) {
      throw Errors.unauthorized('PIN_TOKEN_INVALID', 'PIN confirmation is invalid or expired');
    }
  }
}
