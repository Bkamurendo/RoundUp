import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import {
  type CanActivate,
  createParamDecorator,
  type ExecutionContext,
  HttpStatus,
  Inject,
  Injectable,
  SetMetadata,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import type { AdminRoleName, AppConfig } from '@roundup/shared';
import type { Request } from 'express';
import { AuditService } from '../audit/audit.service.js';
import { ApiError, Errors } from '../common/api-error.js';
import { durationToSeconds } from '../common/duration.js';
import { APP_CONFIG } from '../config.module.js';
import { FieldCryptoService } from '../infra/field-crypto.service.js';
import { PrismaService } from '../infra/prisma.service.js';
import { RedisService } from '../infra/redis.service.js';
import { verifyTotp } from './totp.js';

export interface AdminContext {
  adminId: string;
  role: AdminRoleName;
}

type AdminRequest = Request & { admin?: AdminContext };

const ROLES_KEY = 'admin_roles';
/** Roles allowed on an admin route. ADMIN is always allowed. */
export const Roles = (...roles: AdminRoleName[]) => SetMetadata(ROLES_KEY, roles);

export const ADMIN_TOKEN_PREFIX = 'rua_';
export const hashAdminToken = (token: string): string =>
  createHash('sha256').update(token).digest('hex');
export const newAdminToken = (): string =>
  `${ADMIN_TOKEN_PREFIX}${randomBytes(32).toString('base64url')}`;

interface AdminClaims {
  sub: string;
  typ: 'admin';
}

/**
 * Admin sign-in: personal token (something you have, stored hashed) + TOTP code (second factor)
 * → short-lived session JWT. The console keeps the session in an httpOnly cookie.
 * OPEN-QUESTION: SSO — replace the token step with the organisation's IdP (OIDC) when chosen.
 */
@Injectable()
export class AdminSessionService {
  private readonly ttl: number;

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
    private readonly crypto: FieldCryptoService,
    private readonly redis: RedisService,
    private readonly audit: AuditService,
  ) {
    this.ttl = durationToSeconds(config.ADMIN_SESSION_TTL);
  }

  async signIn(email: string, token: string, code: string, ip: string | null) {
    const invalid = Errors.unauthorized(
      'ADMIN_SIGN_IN_FAILED',
      'Email, token or code is incorrect',
    );
    // Lock out after 5 failed attempts in 15 minutes (successful sign-ins don't count).
    const failKey = `admin:signin:fail:${email.toLowerCase()}`;
    if (Number((await this.redis.get(failKey)) ?? 0) >= 5) {
      throw Errors.tooManyRequests('Too many sign-in attempts. Try again later.', 900);
    }

    const admin = await this.prisma.adminUser.findUnique({ where: { email: email.toLowerCase() } });
    const tokenOk =
      admin !== null &&
      timingSafeEqual(
        Buffer.from(admin.tokenHash, 'hex'),
        Buffer.from(hashAdminToken(token), 'hex'),
      );
    const step =
      tokenOk && admin.totpSecretEnc
        ? verifyTotp(this.crypto.decrypt(admin.totpSecretEnc), code)
        : null;
    if (
      !admin ||
      !admin.active ||
      !tokenOk ||
      step === null ||
      (admin.totpLastStep !== null && step <= admin.totpLastStep)
    ) {
      await this.audit.record({
        actorType: 'ADMIN',
        actorId: admin?.id ?? null,
        action: 'ADMIN_SIGN_IN_FAILED',
        entity: 'AdminUser',
        entityId: admin?.id ?? null,
        after: { email: email.toLowerCase() },
        ip,
      });
      await this.redis.hit(failKey, 900);
      throw invalid;
    }
    // Conditional update: the same code can't open two sessions.
    const claimed = await this.prisma.adminUser.updateMany({
      where: { id: admin.id, OR: [{ totpLastStep: null }, { totpLastStep: { lt: step } }] },
      data: { totpLastStep: step, lastUsedAt: new Date() },
    });
    if (claimed.count !== 1) throw invalid;
    await this.audit.record({
      actorType: 'ADMIN',
      actorId: admin.id,
      action: 'ADMIN_SIGNED_IN',
      entity: 'AdminUser',
      entityId: admin.id,
      ip,
    });
    const claims: AdminClaims = { sub: admin.id, typ: 'admin' };
    const session = await this.jwt.signAsync(claims, {
      secret: this.config.JWT_ACCESS_SECRET,
      expiresIn: this.ttl,
    });
    return {
      session,
      expiresIn: this.ttl,
      admin: { id: admin.id, email: admin.email, name: admin.name, role: admin.role },
    };
  }

  async verify(token: string): Promise<string> {
    try {
      const c = await this.jwt.verifyAsync<AdminClaims>(token, {
        secret: this.config.JWT_ACCESS_SECRET,
      });
      if (c.typ !== 'admin') throw new Error('wrong type');
      return c.sub;
    } catch {
      throw Errors.unauthorized('ADMIN_SESSION_INVALID', 'Sign in again');
    }
  }

  /** Optional IP allowlist (ARCHITECTURE.md "Admin console … IP allowlist option"). */
  ipAllowed(ip: string | null | undefined): boolean {
    const list = this.config.ADMIN_IP_ALLOWLIST.split(',')
      .map((x) => x.trim())
      .filter(Boolean);
    if (list.length === 0) return true;
    const norm = (v: string) => v.replace(/^::ffff:/, '');
    return ip ? list.some((allowed) => norm(allowed) === norm(ip)) : false;
  }
}

/** Requires a console session (token + TOTP sign-in) and, optionally, specific roles. */
@Injectable()
export class AdminAuthGuard implements CanActivate {
  constructor(
    private readonly prisma: PrismaService,
    private readonly reflector: Reflector,
    private readonly sessions: AdminSessionService,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest<AdminRequest>();
    if (!this.sessions.ipAllowed(req.ip)) {
      throw new ApiError(
        HttpStatus.FORBIDDEN,
        'IP_NOT_ALLOWED',
        'Admin access is not allowed from this network',
      );
    }
    const [scheme, token] = (req.headers.authorization ?? '').split(' ');
    if (scheme !== 'Bearer' || !token) throw Errors.unauthorized();
    const adminId = await this.sessions.verify(token);
    // Role and active flag come from the database, so revocation takes effect immediately.
    const admin = await this.prisma.adminUser.findUnique({ where: { id: adminId } });
    if (!admin || !admin.active)
      throw Errors.unauthorized('ADMIN_SESSION_INVALID', 'Sign in again');

    const allowed = this.reflector.getAllAndOverride<AdminRoleName[] | undefined>(ROLES_KEY, [
      ctx.getHandler(),
      ctx.getClass(),
    ]);
    if (allowed && admin.role !== 'ADMIN' && !allowed.includes(admin.role)) {
      throw new ApiError(HttpStatus.FORBIDDEN, 'ROLE_FORBIDDEN', 'Your role cannot do this');
    }
    req.admin = { adminId: admin.id, role: admin.role };
    return true;
  }
}

export const CurrentAdmin = createParamDecorator(
  (_: unknown, ctx: ExecutionContext): AdminContext => {
    const admin = ctx.switchToHttp().getRequest<AdminRequest>().admin;
    if (!admin) throw Errors.unauthorized();
    return admin;
  },
);
