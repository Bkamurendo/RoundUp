import {
  type CanActivate,
  createParamDecorator,
  type ExecutionContext,
  HttpStatus,
  Injectable,
} from '@nestjs/common';
import type { Request } from 'express';
import { ApiError, Errors } from '../common/api-error.js';
import { PrismaService } from '../infra/prisma.service.js';
import { TokensService } from './tokens.service.js';

export interface AuthContext {
  userId: string;
  deviceId: string;
}

type AuthedRequest = Request & { auth?: AuthContext };

/** Requires `Authorization: Bearer <access token>` for an ACTIVE user. */
@Injectable()
export class AccessTokenGuard implements CanActivate {
  constructor(
    private readonly tokens: TokensService,
    private readonly prisma: PrismaService,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest<AuthedRequest>();
    const header = req.headers.authorization ?? '';
    const [scheme, token] = header.split(' ');
    if (scheme !== 'Bearer' || !token) throw Errors.unauthorized();
    const claims = await this.tokens.verifyAccess(token);
    const user = await this.prisma.user.findUnique({
      where: { id: claims.sub },
      select: { status: true },
    });
    if (!user) throw Errors.unauthorized('TOKEN_INVALID', 'Access token is invalid or expired');
    if (user.status !== 'ACTIVE') {
      throw new ApiError(HttpStatus.FORBIDDEN, 'ACCOUNT_INACTIVE', 'Account is not active');
    }
    req.auth = { userId: claims.sub, deviceId: claims.did };
    return true;
  }
}

/** Requires a valid `X-PIN-Token` for the authenticated user. Use after AccessTokenGuard. */
@Injectable()
export class PinTokenGuard implements CanActivate {
  constructor(private readonly tokens: TokensService) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest<AuthedRequest>();
    const token = req.headers['x-pin-token'];
    if (!req.auth || typeof token !== 'string') {
      throw Errors.unauthorized('PIN_REQUIRED', 'Confirm with your PIN');
    }
    await this.tokens.verifyPinToken(token, req.auth.userId);
    return true;
  }
}

export const CurrentAuth = createParamDecorator(
  (_: unknown, ctx: ExecutionContext): AuthContext => {
    const auth = ctx.switchToHttp().getRequest<AuthedRequest>().auth;
    if (!auth) throw Errors.unauthorized();
    return auth;
  },
);

export const ClientIp = createParamDecorator(
  (_: unknown, ctx: ExecutionContext): string | null =>
    ctx.switchToHttp().getRequest<Request>().ip ?? null,
);
