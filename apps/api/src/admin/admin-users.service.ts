import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { formatCents, formatUnits } from '@roundup/domain';
import { type AppConfig, maskIdNumber, maskName, maskPhone } from '@roundup/shared';
import { AuditService } from '../audit/audit.service.js';
import { normalisePhone } from '../auth/phone.js';
import { ApiError, Errors } from '../common/api-error.js';
import { APP_CONFIG } from '../config.module.js';
import type { Prisma } from '../generated/prisma/client.js';
import { FieldCryptoService } from '../infra/field-crypto.service.js';
import { PrismaService } from '../infra/prisma.service.js';
import { LedgerService } from '../ledger/ledger.service.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Ops views of users (masked by default), the audit log, and the console overview. */
@Injectable()
export class AdminUsersService {
  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly prisma: PrismaService,
    private readonly crypto: FieldCryptoService,
    private readonly ledger: LedgerService,
    private readonly audit: AuditService,
  ) {}

  /** Search by user id, exact phone number (via its lookup hash) or part of a name. */
  async search(q: string) {
    const query = q.trim();
    if (query.length < 3) throw Errors.validation('Search needs at least 3 characters');
    let where: Prisma.UserWhereInput;
    if (UUID.test(query)) where = { id: query };
    else if (/^[+\d\s()-]{7,}$/.test(query)) {
      let phone: string;
      try {
        phone = normalisePhone(query, this.config.DEFAULT_PHONE_REGION);
      } catch {
        return [];
      }
      where = { phoneHash: this.crypto.hash(phone, 'phone') };
    } else where = { name: { contains: query, mode: 'insensitive' } };
    const users = await this.prisma.user.findMany({
      where,
      take: 50,
      orderBy: { createdAt: 'desc' },
    });
    return users.map((u) => ({
      id: u.id,
      nameMasked: maskName(u.name),
      phoneMasked: maskPhone(this.crypto.decrypt(u.phoneEnc)),
      status: u.status,
      kycTier: u.kycTier,
      createdAt: u.createdAt.toISOString(),
    }));
  }

  async detail(userId: string) {
    const u = await this.prisma.user.findUnique({
      where: { id: userId },
      include: {
        kycCases: { orderBy: { createdAt: 'desc' }, take: 5 },
        paymentSources: { orderBy: { createdAt: 'asc' } },
        roundUpSettings: true,
        amlAlerts: { orderBy: { createdAt: 'desc' }, take: 10 },
      },
    });
    if (!u) throw new ApiError(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'User not found');
    const bal = (code: 'PENDING_ROUNDUPS' | 'IN_TRANSIT_TO_FUND' | 'FUND_UNITS_HELD') =>
      this.prisma.$transaction((tx) => this.ledger.balance(tx, 'USER', u.id, code));
    const [pending, inTransit, units, roundUps, debits, withdrawals] = await Promise.all([
      bal('PENDING_ROUNDUPS'),
      bal('IN_TRANSIT_TO_FUND'),
      bal('FUND_UNITS_HELD'),
      this.prisma.roundUp.groupBy({
        by: ['status'],
        where: { userId },
        _count: true,
        _sum: { roundupCents: true },
      }),
      this.prisma.debitInstruction.findMany({
        where: { userId },
        orderBy: { createdAt: 'desc' },
        take: 10,
      }),
      this.prisma.withdrawal.findMany({
        where: { userId },
        orderBy: { createdAt: 'desc' },
        take: 10,
      }),
    ]);
    return {
      id: u.id,
      nameMasked: maskName(u.name),
      phoneMasked: maskPhone(this.crypto.decrypt(u.phoneEnc)),
      birthYear: u.dob?.getUTCFullYear() ?? null,
      status: u.status,
      kycTier: u.kycTier,
      pinLocked: u.pinLockedAt !== null,
      createdAt: u.createdAt.toISOString(),
      kycCases: u.kycCases.map((c) => ({
        id: c.id,
        status: c.status,
        requestedTier: c.requestedTier,
        resultReason: c.resultReason,
        idNumberMasked: c.idNumberEnc ? maskIdNumber(this.crypto.decrypt(c.idNumberEnc)) : null,
        createdAt: c.createdAt.toISOString(),
      })),
      sources: u.paymentSources.map((s) => ({
        id: s.id,
        provider: s.provider,
        type: s.type,
        maskedAccount: s.maskedAccount,
        status: s.status,
        nameCheck: s.nameCheck,
        linkedAt: s.linkedAt?.toISOString() ?? null,
      })),
      settings: u.roundUpSettings
        ? {
            multiplier: u.roundUpSettings.multiplier,
            weeklyCap: formatCents(u.roundUpSettings.weeklyCapCents),
            topup: formatCents(u.roundUpSettings.topupCents),
            paused: u.roundUpSettings.paused,
          }
        : null,
      ledger: {
        pendingRoundUps: formatCents(pending),
        inTransitToFund: formatCents(inTransit),
        unitsHeld: formatUnits(units),
      },
      roundUps: roundUps.map((r) => ({
        status: r.status,
        count: r._count,
        total: formatCents(r._sum.roundupCents ?? 0n),
      })),
      debits: debits.map((d) => ({
        id: d.id,
        batchId: d.batchId,
        amount: formatCents(d.amountCents),
        status: d.status,
        attempts: d.attempts,
        failureReason: d.failureReason,
        createdAt: d.createdAt.toISOString(),
      })),
      withdrawals: withdrawals.map((w) => ({
        id: w.id,
        amount: formatCents(w.payoutCents ?? w.amountCents),
        status: w.status,
        failureReason: w.failureReason,
        createdAt: w.createdAt.toISOString(),
      })),
      amlAlerts: u.amlAlerts.map((a) => ({
        id: a.id,
        rule: a.rule,
        status: a.status,
        createdAt: a.createdAt.toISOString(),
      })),
    };
  }

  /** Reveal phone, name, DOB and ID numbers. Reason required; audited (COMPLIANCE_SECURITY.md). */
  async unmask(userId: string, reason: string, adminId: string, ip: string | null) {
    const u = await this.prisma.user.findUnique({
      where: { id: userId },
      include: { kycCases: { orderBy: { createdAt: 'desc' }, take: 1 } },
    });
    if (!u) throw new ApiError(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'User not found');
    await this.audit.record({
      actorType: 'ADMIN',
      actorId: adminId,
      action: 'USER_UNMASKED',
      entity: 'User',
      entityId: u.id,
      after: { reason },
      ip,
    });
    const kyc = u.kycCases[0];
    return {
      id: u.id,
      fullName: u.name,
      phone: this.crypto.decrypt(u.phoneEnc),
      dob: u.dob?.toISOString().slice(0, 10) ?? null,
      idNumber: kyc?.idNumberEnc ? this.crypto.decrypt(kyc.idNumberEnc) : null,
    };
  }

  /** Audit log viewer (append-only; entries are already redacted at write time). */
  async auditLog(
    filter: {
      entity?: string;
      entityId?: string;
      actorId?: string;
      action?: string;
      before?: string;
    },
    limit = 100,
  ) {
    const where: Prisma.AuditLogWhereInput = {
      ...(filter.entity ? { entity: filter.entity } : {}),
      ...(filter.entityId ? { entityId: filter.entityId } : {}),
      ...(filter.actorId ? { actorId: filter.actorId } : {}),
      ...(filter.action ? { action: filter.action } : {}),
      ...(filter.before && /^\d+$/.test(filter.before)
        ? { id: { lt: BigInt(filter.before) } }
        : {}),
    };
    const rows = await this.prisma.auditLog.findMany({
      where,
      orderBy: { id: 'desc' },
      take: limit + 1,
    });
    const page = rows.slice(0, limit);
    return {
      items: page.map((a) => ({
        id: a.id.toString(),
        at: a.at.toISOString(),
        actorType: a.actorType,
        actorId: a.actorId,
        action: a.action,
        entity: a.entity,
        entityId: a.entityId,
        before: a.before,
        after: a.after,
        ip: a.ip,
      })),
      nextBefore: rows.length > limit ? page.at(-1)!.id.toString() : null,
    };
  }

  /** Counts for the console home page. */
  async overview() {
    const overdueBefore = new Date(Date.now() - 24 * 3_600_000);
    const [
      kycQueue,
      amlOpen,
      breaksOpen,
      ticketsOpen,
      ticketsOverdue,
      wdNeedsOps,
      batches,
      outboxFailed,
      webhooksFailed,
    ] = await Promise.all([
      this.prisma.kycCase.count({ where: { status: 'NEEDS_REVIEW' } }),
      this.prisma.amlAlert.count({ where: { status: 'OPEN' } }),
      this.prisma.reconciliationBreak.count({ where: { status: 'OPEN' } }),
      this.prisma.supportTicket.count({ where: { status: { in: ['OPEN', 'IN_PROGRESS'] } } }),
      this.prisma.supportTicket.count({
        where: { status: 'OPEN', firstResponseAt: null, openedAt: { lt: overdueBefore } },
      }),
      this.prisma.withdrawal.count({ where: { status: 'FAILED', payoutCents: { not: null } } }),
      this.prisma.sweepBatch.findMany({ orderBy: { scheduledFor: 'desc' }, take: 3 }),
      this.prisma.outboxMessage.count({ where: { status: 'FAILED' } }),
      this.prisma.webhookEvent.count({ where: { status: 'FAILED' } }),
    ]);
    return {
      kycQueue,
      amlOpen,
      breaksOpen,
      ticketsOpen,
      ticketsOverdue,
      withdrawalsNeedingOps: wdNeedsOps,
      // Dead letters: partner calls / webhooks that exhausted their retries (RUNBOOKS.md).
      outboxFailed,
      webhooksFailed,
      recentBatches: batches.map((b) => ({ id: b.id, weekKey: b.weekKey, status: b.status })),
    };
  }
}
