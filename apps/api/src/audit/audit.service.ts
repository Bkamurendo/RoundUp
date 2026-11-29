import { Injectable } from '@nestjs/common';
import { redact } from '@roundup/shared';
import type { ActorType } from '../generated/prisma/enums.js';
import { PrismaService, type Prisma, type Tx } from '../infra/prisma.service.js';

export interface AuditEntry {
  readonly actorType: ActorType;
  readonly actorId?: string | null;
  readonly action: string;
  readonly entity: string;
  readonly entityId?: string | null;
  readonly before?: unknown;
  readonly after?: unknown;
  readonly ip?: string | null;
}

/**
 * Append-only audit log (CLAUDE.md rule 7). `before`/`after` are passed through `redact`, so
 * PINs, OTPs, tokens and full phone/ID numbers never land in the log. The table rejects
 * UPDATE/DELETE at the database level.
 */
@Injectable()
export class AuditService {
  constructor(private readonly prisma: PrismaService) {}

  /** Record an entry. Pass `tx` to write atomically with the change being audited. */
  async record(entry: AuditEntry, tx?: Tx): Promise<void> {
    const db = tx ?? this.prisma;
    await db.auditLog.create({
      data: {
        actorType: entry.actorType,
        actorId: entry.actorId ?? null,
        action: entry.action,
        entity: entry.entity,
        entityId: entry.entityId ?? null,
        ...(entry.before === undefined ? {} : { before: toJson(entry.before) }),
        ...(entry.after === undefined ? {} : { after: toJson(entry.after) }),
        ip: entry.ip ?? null,
      },
    });
  }
}

function toJson(value: unknown): Prisma.InputJsonValue {
  return redact(value) as Prisma.InputJsonValue;
}
