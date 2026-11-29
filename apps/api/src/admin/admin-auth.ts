import { createHash, randomBytes } from 'node:crypto';
import {
  type CanActivate,
  createParamDecorator,
  type ExecutionContext,
  HttpStatus,
  Injectable,
  SetMetadata,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { AdminRoleName } from '@roundup/shared';
import type { Request } from 'express';
import { ApiError, Errors } from '../common/api-error.js';
import { PrismaService } from '../infra/prisma.service.js';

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

/**
 * Interim admin authentication: personal bearer tokens (`rua_…`, stored hashed) with roles.
 * Replaced by SSO + 2FA for the admin console in M8 (COMPLIANCE_SECURITY.md).
 */
@Injectable()
export class AdminAuthGuard implements CanActivate {
  constructor(
    private readonly prisma: PrismaService,
    private readonly reflector: Reflector,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest<AdminRequest>();
    const [scheme, token] = (req.headers.authorization ?? '').split(' ');
    if (scheme !== 'Bearer' || !token?.startsWith(ADMIN_TOKEN_PREFIX)) throw Errors.unauthorized();
    const admin = await this.prisma.adminUser.findUnique({
      where: { tokenHash: hashAdminToken(token) },
    });
    if (!admin || !admin.active)
      throw Errors.unauthorized('TOKEN_INVALID', 'Admin token is invalid');

    const allowed = this.reflector.getAllAndOverride<AdminRoleName[] | undefined>(ROLES_KEY, [
      ctx.getHandler(),
      ctx.getClass(),
    ]);
    if (allowed && admin.role !== 'ADMIN' && !allowed.includes(admin.role)) {
      throw new ApiError(HttpStatus.FORBIDDEN, 'ROLE_FORBIDDEN', 'Your role cannot do this');
    }
    req.admin = { adminId: admin.id, role: admin.role };
    await this.prisma.adminUser.update({
      where: { id: admin.id },
      data: { lastUsedAt: new Date() },
    });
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
