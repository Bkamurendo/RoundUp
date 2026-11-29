import { Inject, Injectable } from '@nestjs/common';
import { centsToNumber, formatCents, type KycTier } from '@roundup/domain';
import {
  type AppConfig,
  type ConsentsBody,
  maskPhone,
  USER_CONSENT_TYPES,
  type UserConsentType,
} from '@roundup/shared';
import { AuditService } from '../audit/audit.service.js';
import { Errors } from '../common/api-error.js';
import { APP_CONFIG } from '../config.module.js';
import { FieldCryptoService } from '../infra/field-crypto.service.js';
import { PrismaService } from '../infra/prisma.service.js';

export interface ConsentStatus {
  type: UserConsentType;
  currentVersion: string;
  acceptedVersion: string | null;
  acceptedAt: string | null;
  upToDate: boolean;
}

@Injectable()
export class UsersService {
  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly prisma: PrismaService,
    private readonly crypto: FieldCryptoService,
    private readonly audit: AuditService,
  ) {}

  currentVersions(): Record<UserConsentType, string> {
    return {
      TERMS: this.config.TERMS_VERSION,
      RISK: this.config.RISK_DISCLOSURE_VERSION,
      DATA: this.config.DATA_CONSENT_VERSION,
    };
  }

  /** OPEN-QUESTION: Q7 — monthly limits come from config (defaults in COMPLIANCE_SECURITY.md). */
  monthlyLimitCents(tier: number): bigint {
    const limits: Record<KycTier, number> = {
      0: 0,
      1: this.config.TIER1_MONTHLY_LIMIT_CENTS,
      2: this.config.TIER2_MONTHLY_LIMIT_CENTS,
    };
    return BigInt(limits[tier as KycTier] ?? 0);
  }

  async me(userId: string) {
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    const consents = await this.consentStatus(userId);
    const limit = this.monthlyLimitCents(user.kycTier);
    return {
      id: user.id,
      phoneMasked: maskPhone(this.crypto.decrypt(user.phoneEnc)),
      name: user.name,
      status: user.status,
      kycTier: user.kycTier,
      hasPin: user.pinHash !== null,
      pinLocked: user.pinLockedAt !== null,
      limits: {
        monthlyInvestmentLimitCents: centsToNumber(limit),
        monthlyInvestmentLimitDisplay: formatCents(limit),
      },
      consents,
      requiredConsentsAccepted: consents.every((c) => c.upToDate),
      createdAt: user.createdAt.toISOString(),
    };
  }

  async consentStatus(userId: string): Promise<ConsentStatus[]> {
    const current = this.currentVersions();
    const rows = await this.prisma.consent.findMany({
      where: { userId, revokedAt: null, type: { in: [...USER_CONSENT_TYPES] } },
      orderBy: { grantedAt: 'desc' },
    });
    return USER_CONSENT_TYPES.map((type) => {
      const latest = rows.find((r) => r.type === type);
      return {
        type,
        currentVersion: current[type],
        acceptedVersion: latest?.version ?? null,
        acceptedAt: latest?.grantedAt.toISOString() ?? null,
        upToDate: latest?.version === current[type],
      };
    });
  }

  /**
   * Accept consent documents. Only the currently published version of each document can be
   * accepted. Re-accepting the same version is a no-op (idempotent). Each grant is audited.
   */
  async acceptConsents(
    userId: string,
    body: ConsentsBody,
    ip: string | null,
  ): Promise<ConsentStatus[]> {
    const current = this.currentVersions();
    const types = body.consents.map((c) => c.type);
    if (new Set(types).size !== types.length) {
      throw Errors.validation('Each consent type may appear once');
    }
    for (const c of body.consents) {
      if (c.version !== current[c.type]) {
        throw Errors.conflict(
          'CONSENT_VERSION_OUTDATED',
          `${c.type} version ${c.version} is not the current version`,
        );
      }
    }

    await this.prisma.$transaction(async (tx) => {
      for (const c of body.consents) {
        const existing = await tx.consent.findFirst({
          where: { userId, type: c.type, version: c.version, revokedAt: null },
        });
        if (existing) continue;
        const consent = await tx.consent.create({
          data: { userId, type: c.type, version: c.version },
        });
        await this.audit.record(
          {
            actorType: 'USER',
            actorId: userId,
            action: 'CONSENT_GRANTED',
            entity: 'Consent',
            entityId: consent.id,
            after: { type: c.type, version: c.version, grantedAt: consent.grantedAt },
            ip,
          },
          tx,
        );
      }
    });
    return this.consentStatus(userId);
  }
}
