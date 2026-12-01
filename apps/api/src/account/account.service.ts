import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { formatUnits } from '@roundup/domain';
import { maskIdNumber } from '@roundup/shared';
import { AuditService } from '../audit/audit.service.js';
import { ApiError } from '../common/api-error.js';
import { FieldCryptoService } from '../infra/field-crypto.service.js';
import { PrismaService } from '../infra/prisma.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { PortfolioService } from '../portfolio/portfolio.service.js';
import { SourcesService } from '../sources/sources.service.js';

const IN_FLIGHT_DEBITS = ['PENDING', 'SENT', 'RETRY_SCHEDULED'] as const;
const IN_FLIGHT_WITHDRAWALS = ['REQUESTED', 'ORDER_SUBMITTED', 'UNITS_REDEEMED'] as const;

/** JSON-safe copy: bigint and Prisma Decimal become strings, dates ISO strings. */
function plain(value: unknown): unknown {
  if (typeof value === 'bigint') return value.toString();
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(plain);
  if (value && typeof value === 'object') {
    if (typeof (value as { toFixed?: unknown }).toFixed === 'function') return String(value);
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, plain(v)]));
  }
  return value;
}

/**
 * Data export and account closure (COMPLIANCE_SECURITY.md, "Data protection").
 *
 * Closure stops all collection: every linked account is unlinked at the partner (cancelling
 * pending round-ups), sessions are revoked and the account is marked CLOSED. Money must be out
 * first: closure is refused while units are held or a collection/withdrawal is in flight, so
 * nothing is left with the fund that the user can no longer reach.
 *
 * OPEN-QUESTION: data retention. Financial records (ledger, orders, audit) are kept as the law
 * requires; erasing personal fields after the retention period is not built until the period is
 * confirmed. Personal data is never deleted early (safest default).
 */
@Injectable()
export class AccountService {
  private readonly logger = new Logger('Account');

  constructor(
    private readonly prisma: PrismaService,
    private readonly crypto: FieldCryptoService,
    private readonly audit: AuditService,
    private readonly sources: SourcesService,
    private readonly portfolio: PortfolioService,
    private readonly notifications: NotificationsService,
  ) {}

  /** `GET /v1/me/export`: everything we hold about the user, in one JSON document. */
  async export(userId: string, ip: string | null) {
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    const [consents, kycCases, sources, settings, roundUps, debits, withdrawals, goals, tickets] =
      await Promise.all([
        this.prisma.consent.findMany({
          where: { userId },
          select: { type: true, version: true, grantedAt: true, revokedAt: true },
          orderBy: { grantedAt: 'asc' },
        }),
        this.prisma.kycCase.findMany({
          where: { userId },
          select: {
            status: true,
            requestedTier: true,
            idNumberEnc: true,
            resultReason: true,
            createdAt: true,
            reviewedAt: true,
          },
          orderBy: { createdAt: 'asc' },
        }),
        this.prisma.paymentSource.findMany({
          where: { userId },
          select: {
            type: true,
            provider: true,
            maskedAccount: true,
            status: true,
            nameCheck: true,
            linkedAt: true,
            revokedAt: true,
          },
          orderBy: { createdAt: 'asc' },
        }),
        this.prisma.roundUpSettings.findUnique({
          where: { userId },
          select: { multiplier: true, weeklyCapCents: true, topupCents: true, paused: true },
        }),
        this.prisma.roundUp.findMany({
          where: { userId },
          select: {
            txnAmountCents: true,
            roundupCents: true,
            multiplier: true,
            weekKey: true,
            status: true,
            createdAt: true,
          },
          orderBy: { createdAt: 'asc' },
        }),
        this.prisma.debitInstruction.findMany({
          where: { userId },
          select: { amountCents: true, status: true, failureReason: true, createdAt: true },
          orderBy: { createdAt: 'asc' },
        }),
        this.prisma.withdrawal.findMany({
          where: { userId },
          select: {
            amountCents: true,
            units: true,
            status: true,
            payoutCents: true,
            paidAt: true,
            createdAt: true,
          },
          orderBy: { createdAt: 'asc' },
        }),
        this.prisma.goal.findMany({
          where: { userId },
          select: { name: true, targetCents: true, createdAt: true },
        }),
        this.prisma.supportTicket.findMany({
          where: { userId },
          select: {
            category: true,
            message: true,
            status: true,
            openedAt: true,
            resolvedAt: true,
            messages: { select: { authorType: true, body: true, createdAt: true } },
          },
        }),
      ]);
    const { held } = await this.portfolio.holdings(userId);

    await this.audit.record({
      actorType: 'USER',
      actorId: userId,
      action: 'DATA_EXPORTED',
      entity: 'User',
      entityId: userId,
      ip,
    });

    return plain({
      exportedAt: new Date(),
      profile: {
        phone: this.crypto.decrypt(user.phoneEnc),
        name: user.name,
        dob: user.dob?.toISOString().slice(0, 10) ?? null,
        status: user.status,
        kycTier: user.kycTier,
        createdAt: user.createdAt,
      },
      consents,
      // The ID number is shown masked: the export may be shared or stored insecurely.
      kycCases: kycCases.map(({ idNumberEnc, ...c }) => ({
        ...c,
        idNumber: idNumberEnc ? maskIdNumber(this.crypto.decrypt(idNumberEnc)) : null,
      })),
      paymentSources: sources,
      roundUpSettings: settings,
      roundUps,
      collections: debits,
      withdrawals,
      holding: { units: formatUnits(held) },
      goals,
      supportTickets: tickets,
    });
  }

  /** `POST /v1/me/close` (PIN). */
  async close(userId: string, ip: string | null) {
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    if (user.status === 'CLOSED') return { status: 'CLOSED' as const };

    const { held } = await this.portfolio.holdings(userId);
    if (held > 0n) {
      throw new ApiError(
        HttpStatus.CONFLICT,
        'HOLDINGS_REMAIN',
        'Withdraw your balance before closing your account',
        { units: formatUnits(held) },
      );
    }
    const [debits, withdrawals] = await Promise.all([
      this.prisma.debitInstruction.count({
        where: { userId, status: { in: [...IN_FLIGHT_DEBITS] } },
      }),
      this.prisma.withdrawal.count({
        where: { userId, status: { in: [...IN_FLIGHT_WITHDRAWALS] } },
      }),
    ]);
    if (debits > 0 || withdrawals > 0) {
      throw new ApiError(
        HttpStatus.CONFLICT,
        'MONEY_IN_FLIGHT',
        'A collection or withdrawal is still being processed. Try again once it has finished.',
      );
    }

    // Stop collection first: unlink at each partner (this also cancels pending round-ups).
    const linked = await this.prisma.paymentSource.findMany({
      where: { userId, status: { in: ['ACTIVE', 'PENDING_CONSENT'] } },
      select: { id: true },
    });
    for (const s of linked) await this.sources.unlink(userId, s.id, ip);

    await this.prisma.$transaction(async (tx) => {
      await tx.user.update({ where: { id: userId }, data: { status: 'CLOSED' } });
      await tx.refreshToken.updateMany({
        where: { userId, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      await tx.roundUpSettings.updateMany({ where: { userId }, data: { paused: true } });
      await tx.device.updateMany({
        where: { userId },
        data: { pushTokenEnc: null, pushTokenHash: null, pushUpdatedAt: new Date() },
      });
      await this.audit.record(
        {
          actorType: 'USER',
          actorId: userId,
          action: 'ACCOUNT_CLOSED',
          entity: 'User',
          entityId: userId,
          before: { status: user.status },
          after: { status: 'CLOSED', sourcesUnlinked: linked.length },
          ip,
        },
        tx,
      );
    });
    await this.notifications.sendSms({
      userId,
      phone: this.crypto.decrypt(user.phoneEnc),
      template: 'ACCOUNT_CLOSED',
    });
    this.logger.log(`Account closed (${linked.length} sources unlinked)`);
    return { status: 'CLOSED' as const };
  }
}
