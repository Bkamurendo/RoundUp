import { randomUUID } from 'node:crypto';
import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import type { DocumentStorage, KycAdapter, KycResultStatus } from '@roundup/adapters';
import {
  businessDate,
  centsToNumber,
  formatCents,
  isAdult,
  KycCaseMachine,
  type KycCaseStatus,
  type KycTier,
} from '@roundup/domain';
import {
  type AppConfig,
  type KycSubmitBody,
  type KycUploadBody,
  maskIdNumber,
  maskName,
  normaliseIdNumber,
} from '@roundup/shared';
import {
  type AdapterRegistry,
  DOCUMENT_STORAGE,
  KYC_ADAPTERS,
} from '../adapters/adapters.module.js';
import { AuditService } from '../audit/audit.service.js';
import { ApiError, Errors } from '../common/api-error.js';
import { ComplianceService } from '../compliance/compliance.service.js';
import { APP_CONFIG } from '../config.module.js';
import type { KycCase } from '../generated/prisma/client.js';
import { FieldCryptoService } from '../infra/field-crypto.service.js';
import { PrismaService } from '../infra/prisma.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';

const OPEN_STATUSES: KycCaseStatus[] = ['SUBMITTED', 'NEEDS_REVIEW'];

export type KycActor =
  { type: 'SYSTEM'; source: 'PROVIDER' } | { type: 'ADMIN'; adminId: string; ip: string | null };

@Injectable()
export class KycService {
  private readonly logger = new Logger('Kyc');

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly prisma: PrismaService,
    private readonly crypto: FieldCryptoService,
    private readonly audit: AuditService,
    private readonly compliance: ComplianceService,
    private readonly notifications: NotificationsService,
    @Inject(KYC_ADAPTERS) private readonly kycAdapters: AdapterRegistry<KycAdapter>,
    @Inject(DOCUMENT_STORAGE) private readonly storage: DocumentStorage,
  ) {}

  private get adapter(): KycAdapter {
    const a = this.kycAdapters.get(this.config.KYC_ADAPTER);
    if (!a) throw new Error(`KYC adapter "${this.config.KYC_ADAPTER}" not registered`);
    return a;
  }

  /** Create a presigned upload slot for an ID image or selfie. */
  async createUpload(userId: string, body: KycUploadBody) {
    const id = randomUUID();
    const key = `kyc/${userId}/${id}`;
    const ttl = this.config.UPLOAD_URL_TTL_SECONDS;
    const upload = await this.storage.createUploadUrl({
      key,
      contentType: body.contentType,
      expiresInSeconds: ttl,
    });
    await this.prisma.kycDocument.create({
      data: {
        id,
        userId,
        kind: body.kind,
        storageKeyEnc: this.crypto.encrypt(key),
        contentType: body.contentType,
        expiresAt: new Date(upload.expiresAt),
      },
    });
    return { uploadId: id, kind: body.kind, ...upload };
  }

  /**
   * Submit identity details to the KYC provider. Without documents this is a tier 1 check
   * (ID number); with an ID image + selfie it is a tier 2 check.
   */
  async submit(userId: string, body: KycSubmitBody, ip: string | null) {
    const today = businessDate(new Date(), this.config.TZ_BUSINESS);
    if (!isAdult(body.dob, today, this.compliance.tierPolicy)) {
      await this.audit.record({
        actorType: 'USER',
        actorId: userId,
        action: 'KYC_UNDERAGE_REJECTED',
        entity: 'User',
        entityId: userId,
        ip,
      });
      throw new ApiError(
        HttpStatus.UNPROCESSABLE_ENTITY,
        'UNDERAGE',
        'You must be 18 or older to invest',
      );
    }

    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    const requestedTier: KycTier = body.idImageUploadId ? 2 : 1;
    if (user.kycTier >= requestedTier) {
      throw Errors.conflict('KYC_ALREADY_APPROVED', `Already verified at tier ${user.kycTier}`);
    }
    const open = await this.prisma.kycCase.findFirst({
      where: { userId, status: { in: OPEN_STATUSES } },
    });
    if (open) throw Errors.conflict('KYC_IN_PROGRESS', 'A verification is already in progress');

    const idNumber = normaliseIdNumber(body.idNumber);
    const idNumberHash = this.crypto.hash(idNumber, 'national-id');
    const docs =
      body.idImageUploadId && body.selfieUploadId
        ? await this.claimDocuments(userId, body.idImageUploadId, body.selfieUploadId)
        : undefined;

    const kycCase = await this.prisma.$transaction(async (tx) => {
      if (docs) {
        const claimed = await tx.kycDocument.updateMany({
          where: { id: { in: [docs.idImage.id, docs.selfie.id] }, usedAt: null },
          data: { usedAt: new Date() },
        });
        if (claimed.count !== 2) throw Errors.validation('Uploads have already been used');
      }
      await tx.user.update({
        where: { id: userId },
        data: { name: body.fullName, dob: new Date(body.dob) },
      });
      const c = await tx.kycCase.create({
        data: {
          userId,
          status: 'NOT_STARTED',
          requestedTier,
          idNumberEnc: this.crypto.encrypt(idNumber),
          idNumberHash,
          idImageRefEnc: docs?.idImage.storageKeyEnc ?? null,
          selfieRefEnc: docs?.selfie.storageKeyEnc ?? null,
        },
      });
      await this.audit.record(
        {
          actorType: 'USER',
          actorId: userId,
          action: 'KYC_SUBMITTED',
          entity: 'KycCase',
          entityId: c.id,
          after: { requestedTier },
          ip,
        },
        tx,
      );
      return c;
    });

    // One identity, many accounts → compliance review (submission still proceeds).
    const sameIdentity = await this.prisma.kycCase.count({
      where: {
        idNumberHash,
        userId: { not: userId },
        status: { in: ['SUBMITTED', 'NEEDS_REVIEW', 'APPROVED'] },
      },
    });
    if (sameIdentity > 0) {
      await this.compliance.raiseAlert(userId, 'DUPLICATE_IDENTITY', {
        kycCaseId: kycCase.id,
        otherAccounts: sameIdentity,
      });
    }

    let caseRef: string;
    try {
      ({ caseRef } = await this.adapter.submit({
        userRef: userId,
        fullName: body.fullName,
        dob: body.dob,
        idNumber,
        ...(docs
          ? {
              idImageRef: this.crypto.decrypt(docs.idImage.storageKeyEnc),
              selfieRef: this.crypto.decrypt(docs.selfie.storageKeyEnc),
            }
          : {}),
      }));
    } catch (err) {
      this.logger.warn(
        `KYC provider submit failed: ${err instanceof Error ? err.message : 'error'}`,
      );
      await this.prisma.$transaction(async (tx) => {
        await tx.kycCase.update({
          where: { id: kycCase.id },
          data: { resultReason: 'PROVIDER_UNAVAILABLE' },
        });
        if (docs)
          await tx.kycDocument.updateMany({
            where: { id: { in: [docs.idImage.id, docs.selfie.id] } },
            data: { usedAt: null },
          });
      });
      throw new ApiError(
        HttpStatus.BAD_GATEWAY,
        'PARTNER_UNAVAILABLE',
        'Verification service unavailable, try again',
      );
    }

    const submitted = await this.prisma.kycCase.update({
      where: { id: kycCase.id },
      data: { status: KycCaseMachine.transition('NOT_STARTED', 'SUBMITTED'), providerRef: caseRef },
    });
    return this.view(submitted);
  }

  private async claimDocuments(userId: string, idImageId: string, selfieId: string) {
    const rows = await this.prisma.kycDocument.findMany({
      where: { id: { in: [idImageId, selfieId] }, userId },
    });
    const idImage = rows.find((r) => r.id === idImageId && r.kind === 'ID_IMAGE');
    const selfie = rows.find((r) => r.id === selfieId && r.kind === 'SELFIE');
    const now = new Date();
    for (const d of [idImage, selfie]) {
      if (!d || d.usedAt || d.expiresAt < now) {
        throw Errors.validation('Upload not found, already used or expired', {
          fields: [
            {
              path: d === selfie ? 'selfieUploadId' : 'idImageUploadId',
              message: 'invalid upload',
            },
          ],
        });
      }
    }
    return { idImage: idImage!, selfie: selfie! };
  }

  async status(userId: string) {
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    const latest = await this.prisma.kycCase.findFirst({
      where: { userId },
      orderBy: { createdAt: 'desc' },
    });
    const limit = this.compliance.tierPolicy.monthlyLimitCents[user.kycTier as KycTier] ?? 0n;
    return {
      kycTier: user.kycTier,
      monthlyInvestmentLimitCents: centsToNumber(limit),
      monthlyInvestmentLimitDisplay: formatCents(limit),
      latestCase: latest ? this.view(latest) : null,
    };
  }

  private view(c: KycCase) {
    return {
      id: c.id,
      status: c.status,
      requestedTier: c.requestedTier,
      resultReason: c.resultReason,
      createdAt: c.createdAt.toISOString(),
      updatedAt: c.updatedAt.toISOString(),
    };
  }

  /** Provider webhook result. Throws if the case isn't known yet so the queue retries. */
  async applyProviderResult(
    caseRef: string,
    status: KycResultStatus,
    reason: string | undefined,
    screening?: { sanctions: boolean; pep: boolean },
  ): Promise<string> {
    const c = await this.prisma.kycCase.findUnique({ where: { providerRef: caseRef } });
    if (!c) throw new Error('KYC case not found for provider reference (will retry)');
    // Sanctions hit: never auto-approve — hold for compliance review. PEP: approve, flag for EDD.
    const sanctionsHold = Boolean(screening?.sanctions) && status === 'APPROVED';
    const outcome = await this.applyResult(
      c,
      sanctionsHold ? 'NEEDS_REVIEW' : status,
      sanctionsHold ? 'SANCTIONS_SCREENING_HIT' : reason,
      { type: 'SYSTEM', source: 'PROVIDER' },
    );
    if (screening?.sanctions)
      await this.compliance.raiseAlert(c.userId, 'SANCTIONS_MATCH', { kycCaseId: c.id });
    if (screening?.pep)
      await this.compliance.raiseAlert(c.userId, 'PEP_MATCH', { kycCaseId: c.id });
    return outcome;
  }

  /** Manual decision on a NEEDS_REVIEW case from the admin review queue. */
  async decide(
    caseId: string,
    decision: 'APPROVED' | 'REJECTED',
    reason: string,
    adminId: string,
    ip: string | null,
  ) {
    const c = await this.prisma.kycCase.findUnique({ where: { id: caseId } });
    if (!c) throw new ApiError(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'KYC case not found');
    if (c.status !== 'NEEDS_REVIEW') {
      throw Errors.conflict('KYC_NOT_IN_REVIEW', `Case is ${c.status}, not awaiting review`);
    }
    await this.applyResult(c, decision, reason, { type: 'ADMIN', adminId, ip });
    return this.view(await this.prisma.kycCase.findUniqueOrThrow({ where: { id: caseId } }));
  }

  /**
   * Apply a KYC outcome: state-machine transition, tier change on approval, audit and SMS.
   * Re-delivered results for a case already in that state are no-ops.
   */
  private async applyResult(
    c: KycCase,
    status: KycResultStatus,
    reason: string | undefined,
    actor: KycActor,
  ): Promise<string> {
    if (c.status === status) return 'ALREADY_APPLIED';
    if (!KycCaseMachine.canTransition(c.status, status)) return `IGNORED_FROM_${c.status}`;

    const user = await this.prisma.$transaction(async (tx) => {
      const moved = await tx.kycCase.updateMany({
        where: { id: c.id, status: c.status },
        data: {
          status,
          resultReason: reason ?? null,
          ...(actor.type === 'ADMIN' ? { reviewedBy: actor.adminId, reviewedAt: new Date() } : {}),
        },
      });
      if (moved.count !== 1) throw new Error('KYC case changed concurrently (will retry)');
      const u = await tx.user.findUniqueOrThrow({ where: { id: c.userId } });
      const newTier = status === 'APPROVED' ? Math.max(u.kycTier, c.requestedTier) : u.kycTier;
      if (newTier !== u.kycTier)
        await tx.user.update({ where: { id: u.id }, data: { kycTier: newTier } });
      await this.audit.record(
        {
          actorType: actor.type,
          actorId: actor.type === 'ADMIN' ? actor.adminId : null,
          action: `KYC_${status}`,
          entity: 'KycCase',
          entityId: c.id,
          before: { status: c.status, kycTier: u.kycTier },
          after: { status, kycTier: newTier, reason: reason ?? null },
          ip: actor.type === 'ADMIN' ? actor.ip : null,
        },
        tx,
      );
      return u;
    });

    if (status !== 'NEEDS_REVIEW') {
      await this.notifications.sendSms({
        userId: user.id,
        phone: this.crypto.decrypt(user.phoneEnc),
        template: 'KYC_RESULT',
        vars: { status },
      });
    }
    return `KYC_${status}`;
  }

  // ---------- Admin views (masked by default) ----------

  async reviewQueue(status: KycCaseStatus = 'NEEDS_REVIEW') {
    const cases = await this.prisma.kycCase.findMany({
      where: { status },
      orderBy: { createdAt: 'asc' },
      take: 100,
      include: { user: { select: { id: true, name: true, dob: true, kycTier: true } } },
    });
    return cases.map((c) => ({
      ...this.view(c),
      userId: c.userId,
      kycTier: c.user.kycTier,
      fullNameMasked: maskName(c.user.name),
      idNumberMasked: c.idNumberEnc ? maskIdNumber(this.crypto.decrypt(c.idNumberEnc)) : null,
      birthYear: c.user.dob ? c.user.dob.getUTCFullYear() : null,
      hasDocuments: c.idImageRefEnc !== null,
    }));
  }

  /** Reveal personal data for a case. Requires a reason; every unmask is audited. */
  async unmask(caseId: string, reason: string, adminId: string, ip: string | null) {
    const c = await this.prisma.kycCase.findUnique({
      where: { id: caseId },
      include: { user: true },
    });
    if (!c) throw new ApiError(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'KYC case not found');
    await this.audit.record({
      actorType: 'ADMIN',
      actorId: adminId,
      action: 'KYC_UNMASKED',
      entity: 'KycCase',
      entityId: c.id,
      after: { reason },
      ip,
    });
    return {
      id: c.id,
      fullName: c.user.name,
      dob: c.user.dob?.toISOString().slice(0, 10) ?? null,
      idNumber: c.idNumberEnc ? this.crypto.decrypt(c.idNumberEnc) : null,
    };
  }
}
