import { Inject, Injectable, Logger } from '@nestjs/common';
import { canInvest, type KycTier, type TierPolicy } from '@roundup/domain';
import { type AppConfig, USER_CONSENT_TYPES } from '@roundup/shared';
import { AuditService } from '../audit/audit.service.js';
import { ApiError } from '../common/api-error.js';
import { APP_CONFIG } from '../config.module.js';
import { PrismaService, type Prisma, type Tx } from '../infra/prisma.service.js';
import { HttpStatus } from '@nestjs/common';

/**
 * KYC tier policy and simple AML rules. OPEN-QUESTION: Q7 — limits come from config.
 * The full AML rule engine and compliance queue arrive in M8.
 */
@Injectable()
export class ComplianceService {
  private readonly logger = new Logger('Compliance');
  readonly tierPolicy: TierPolicy;

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {
    this.tierPolicy = {
      monthlyLimitCents: {
        0: 0n,
        1: BigInt(config.TIER1_MONTHLY_LIMIT_CENTS),
        2: BigInt(config.TIER2_MONTHLY_LIMIT_CENTS),
      },
      minInvestTier: config.MIN_INVEST_TIER as KycTier,
      minAgeYears: 18,
    };
  }

  /**
   * Gate for linking a source (and, later, investing): KYC tier high enough and the current
   * terms, risk disclosure and data consent accepted. Throws a 403 with a specific code.
   */
  async assertCanLinkSources(userId: string): Promise<void> {
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: { kycTier: true },
    });
    if (!canInvest(user.kycTier as KycTier, this.tierPolicy)) {
      throw new ApiError(
        HttpStatus.FORBIDDEN,
        'KYC_REQUIRED',
        'Complete identity verification first',
        {
          kycTier: user.kycTier,
          requiredTier: this.tierPolicy.minInvestTier,
        },
      );
    }
    const current = {
      TERMS: this.config.TERMS_VERSION,
      RISK: this.config.RISK_DISCLOSURE_VERSION,
      DATA: this.config.DATA_CONSENT_VERSION,
    };
    const accepted = await this.prisma.consent.findMany({
      where: { userId, revokedAt: null, type: { in: [...USER_CONSENT_TYPES] } },
      select: { type: true, version: true },
    });
    const missing = USER_CONSENT_TYPES.filter(
      (t) => !accepted.some((c) => c.type === t && c.version === current[t]),
    );
    if (missing.length > 0) {
      throw new ApiError(
        HttpStatus.FORBIDDEN,
        'CONSENTS_REQUIRED',
        'Accept the current terms first',
        { missing },
      );
    }
  }

  /** AML: frequent link/unlink activity (COMPLIANCE_SECURITY.md). */
  async checkLinkChurn(userId: string): Promise<void> {
    const since = new Date(Date.now() - 30 * 86_400_000);
    const changes = await this.prisma.auditLog.count({
      where: {
        actorId: userId,
        action: { in: ['SOURCE_LINK_STARTED', 'SOURCE_UNLINKED'] },
        at: { gte: since },
      },
    });
    if (changes > this.config.AML_MAX_LINK_CHANGES_30D) {
      await this.raiseAlert(userId, 'FREQUENT_LINK_CHANGES', { changesIn30Days: changes });
    }
  }

  /** AML: weekly top-up far above the user's usual round-ups. */
  async checkTopupNorm(userId: string, topupCents: bigint): Promise<void> {
    if (topupCents < BigInt(this.config.AML_TOPUP_MIN_CENTS)) return;
    const since = new Date(Date.now() - 28 * 86_400_000);
    const agg = await this.prisma.roundUp.aggregate({
      where: { userId, createdAt: { gte: since }, status: { not: 'CANCELLED' } },
      _sum: { roundupCents: true },
    });
    const weeklyAvg = (agg._sum.roundupCents ?? 0n) / 4n;
    if (topupCents >= weeklyAvg * BigInt(this.config.AML_TOPUP_RATIO)) {
      await this.raiseAlert(userId, 'TOPUP_ABOVE_NORM', {
        topupCents: topupCents.toString(),
        avgWeeklyRoundupCents: weeklyAvg.toString(),
      });
    }
  }

  /** Raise an AML alert for the compliance queue (deduplicated per user + rule while open). */
  async raiseAlert(
    userId: string,
    rule: string,
    details: Record<string, unknown>,
    tx?: Tx,
  ): Promise<void> {
    const db = tx ?? this.prisma;
    const open = await db.amlAlert.findFirst({ where: { userId, rule, status: 'OPEN' } });
    if (open) return;
    const alert = await db.amlAlert.create({
      data: { userId, rule, details: details as Prisma.InputJsonValue },
    });
    await this.audit.record(
      {
        actorType: 'SYSTEM',
        action: 'AML_ALERT_RAISED',
        entity: 'AmlAlert',
        entityId: alert.id,
        after: { rule, userId },
      },
      tx,
    );
    this.logger.log(`AML alert ${rule} raised`);
  }
}
