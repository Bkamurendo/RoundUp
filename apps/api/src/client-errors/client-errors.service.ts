import { createHash } from 'node:crypto';
import { HttpStatus, Injectable } from '@nestjs/common';
import { type ClientErrorBody, scrubText } from '@roundup/shared';
import { ApiError } from '../common/api-error.js';
import { FieldCryptoService } from '../infra/field-crypto.service.js';
import { PrismaService } from '../infra/prisma.service.js';
import { RedisService } from '../infra/redis.service.js';

const PER_IP_PER_MINUTE = 30;
export const CLIENT_ERROR_RETENTION_DAYS = 90;

/**
 * App crash reports (self-hosted instead of a third-party crash service while the hosting
 * region is open, Q8; DECISIONS #110). Everything is scrubbed of personal data again here; the
 * install id is stored only as a keyed hash, to count affected installs.
 */
@Injectable()
export class ClientErrorsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly crypto: FieldCryptoService,
  ) {}

  async record(body: ClientErrorBody, ip: string | null): Promise<void> {
    if (ip && (await this.redis.hit(`client-errors:ip:${ip}`, 60)) > PER_IP_PER_MINUTE) {
      throw new ApiError(HttpStatus.TOO_MANY_REQUESTS, 'RATE_LIMITED', 'Too many reports');
    }
    const message = scrubText(body.message).slice(0, 1000);
    const stack = body.stack ? scrubText(body.stack).slice(0, 8000) : null;
    const topFrame = stack?.split('\n').find((l) => l.trim().startsWith('at ')) ?? '';
    const fingerprint = createHash('sha256')
      .update(`${message.replace(/\d+/g, 'N')}|${topFrame.replace(/:\d+:\d+/g, '')}`)
      .digest('hex')
      .slice(0, 16);
    const now = new Date();
    const occurredAt = body.occurredAt ? new Date(body.occurredAt) : now;
    await this.prisma.clientError.create({
      data: {
        fingerprint,
        message,
        stack,
        fatal: body.fatal,
        appVersion: body.appVersion,
        platform: body.platform,
        osVersion: body.osVersion ?? null,
        route: body.route ? scrubText(body.route) : null,
        installHash: body.installId ? this.crypto.hash(body.installId, 'install') : null,
        // A clock far off on the phone must not hide the report.
        occurredAt:
          Math.abs(occurredAt.getTime() - now.getTime()) > 7 * 86_400_000 ? now : occurredAt,
      },
    });
  }

  /** Grouped view for ops: most frequent first, over the last `days`. */
  async groups(days = 7) {
    const since = new Date(Date.now() - days * 86_400_000);
    const rows = await this.prisma.$queryRaw<
      {
        fingerprint: string;
        message: string;
        count: bigint;
        fatal: bigint;
        installs: bigint;
        last_seen: Date;
        versions: string[];
        route: string | null;
      }[]
    >`
      SELECT fingerprint,
             (array_agg(message ORDER BY received_at DESC))[1] AS message,
             count(*) AS count,
             count(*) FILTER (WHERE fatal) AS fatal,
             count(DISTINCT install_hash) AS installs,
             max(received_at) AS last_seen,
             array_agg(DISTINCT app_version) AS versions,
             (array_agg(route ORDER BY received_at DESC))[1] AS route
      FROM client_errors WHERE received_at >= ${since}
      GROUP BY fingerprint ORDER BY count(*) DESC LIMIT 100`;
    return rows.map((r) => ({
      fingerprint: r.fingerprint,
      message: r.message,
      count: Number(r.count),
      fatal: Number(r.fatal),
      installs: Number(r.installs),
      lastSeen: r.last_seen.toISOString(),
      versions: r.versions,
      route: r.route,
    }));
  }

  async latest(fingerprint: string) {
    return this.prisma.clientError.findFirst({
      where: { fingerprint },
      orderBy: { receivedAt: 'desc' },
      select: {
        message: true,
        stack: true,
        appVersion: true,
        platform: true,
        osVersion: true,
        route: true,
        fatal: true,
        receivedAt: true,
      },
    });
  }

  async prune(now: Date = new Date()): Promise<number> {
    const res = await this.prisma.clientError.deleteMany({
      where: {
        receivedAt: { lt: new Date(now.getTime() - CLIENT_ERROR_RETENTION_DAYS * 86_400_000) },
      },
    });
    return res.count;
  }
}
