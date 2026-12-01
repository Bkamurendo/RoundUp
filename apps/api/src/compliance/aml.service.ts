import { HttpStatus, Injectable } from '@nestjs/common';
import { formatCents, formatUnits } from '@roundup/domain';
import { maskName, maskPhone } from '@roundup/shared';
import { AuditService } from '../audit/audit.service.js';
import { ApiError, Errors } from '../common/api-error.js';
import type { AmlAlertStatus } from '../generated/prisma/enums.js';
import { FieldCryptoService } from '../infra/field-crypto.service.js';
import { PrismaService } from '../infra/prisma.service.js';
import { LedgerService } from '../ledger/ledger.service.js';

/** Compliance alerts queue: review, decide (audited), export for suspicious-transaction reports. */
@Injectable()
export class AmlService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly crypto: FieldCryptoService,
    private readonly ledger: LedgerService,
  ) {}

  async list(status: AmlAlertStatus = 'OPEN') {
    const rows = await this.prisma.amlAlert.findMany({
      where: { status },
      orderBy: { createdAt: 'asc' },
      take: 200,
      include: { user: { select: { id: true, name: true, kycTier: true } } },
    });
    return rows.map((a) => ({
      id: a.id,
      rule: a.rule,
      status: a.status,
      details: a.details,
      userId: a.userId,
      userNameMasked: maskName(a.user.name),
      kycTier: a.user.kycTier,
      decisionReason: a.decisionReason,
      reviewedBy: a.reviewedBy,
      createdAt: a.createdAt.toISOString(),
      decidedAt: a.decidedAt?.toISOString() ?? null,
    }));
  }

  async decide(
    id: string,
    status: 'ESCALATED' | 'DISMISSED' | 'REPORTED',
    reason: string,
    adminId: string,
    ip: string | null,
  ) {
    const a = await this.prisma.amlAlert.findUnique({ where: { id } });
    if (!a) throw new ApiError(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'Alert not found');
    // OPEN → any decision; ESCALATED → DISMISSED or REPORTED. Final decisions are final.
    const allowed = a.status === 'OPEN' || (a.status === 'ESCALATED' && status !== 'ESCALATED');
    if (!allowed) throw Errors.conflict('ALERT_ALREADY_DECIDED', `Alert is ${a.status}`);
    await this.prisma.$transaction(async (tx) => {
      await tx.amlAlert.update({
        where: { id },
        data: { status, decisionReason: reason, reviewedBy: adminId, decidedAt: new Date() },
      });
      await this.audit.record(
        {
          actorType: 'ADMIN',
          actorId: adminId,
          action: `AML_ALERT_${status}`,
          entity: 'AmlAlert',
          entityId: id,
          before: { status: a.status },
          after: { status, reason },
          ip,
        },
        tx,
      );
    });
    return { id, status };
  }

  /**
   * Export for a suspicious-transaction report to the FIU: unmasked identity plus the user's money
   * activity. Requires a reason; every export is audited.
   */
  async export(id: string, reason: string, adminId: string, ip: string | null) {
    const a = await this.prisma.amlAlert.findUnique({
      where: { id },
      include: {
        user: {
          include: { kycCases: { orderBy: { createdAt: 'desc' }, take: 1 }, paymentSources: true },
        },
      },
    });
    if (!a) throw new ApiError(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'Alert not found');
    const u = a.user;
    const [debits, withdrawals, unitsHeld, related] = await Promise.all([
      this.prisma.debitInstruction.findMany({
        where: { userId: u.id },
        orderBy: { createdAt: 'asc' },
      }),
      this.prisma.withdrawal.findMany({ where: { userId: u.id }, orderBy: { createdAt: 'asc' } }),
      this.prisma.$transaction((tx) => this.ledger.balance(tx, 'USER', u.id, 'FUND_UNITS_HELD')),
      this.prisma.amlAlert.findMany({ where: { userId: u.id }, orderBy: { createdAt: 'asc' } }),
    ]);
    await this.audit.record({
      actorType: 'ADMIN',
      actorId: adminId,
      action: 'AML_ALERT_EXPORTED',
      entity: 'AmlAlert',
      entityId: id,
      after: { reason },
      ip,
    });
    const kyc = u.kycCases[0];
    return {
      generatedAt: new Date().toISOString(),
      alert: {
        id: a.id,
        rule: a.rule,
        status: a.status,
        details: a.details,
        createdAt: a.createdAt.toISOString(),
      },
      subject: {
        userId: u.id,
        fullName: u.name,
        dob: u.dob?.toISOString().slice(0, 10) ?? null,
        phone: this.crypto.decrypt(u.phoneEnc),
        nationalId: kyc?.idNumberEnc ? this.crypto.decrypt(kyc.idNumberEnc) : null,
        kycTier: u.kycTier,
        accountOpened: u.createdAt.toISOString(),
      },
      sources: u.paymentSources.map((s) => ({
        provider: s.provider,
        type: s.type,
        account: s.accountEnc ? this.crypto.decrypt(s.accountEnc) : s.maskedAccount,
        status: s.status,
        linkedAt: s.linkedAt?.toISOString() ?? null,
      })),
      debits: debits.map((d) => ({
        at: d.createdAt.toISOString(),
        amount: formatCents(d.amountCents),
        status: d.status,
      })),
      withdrawals: withdrawals.map((w) => ({
        at: w.createdAt.toISOString(),
        amount: formatCents(w.payoutCents ?? w.amountCents),
        status: w.status,
      })),
      unitsHeld: formatUnits(unitsHeld),
      relatedAlerts: related.map((r) => ({
        id: r.id,
        rule: r.rule,
        status: r.status,
        createdAt: r.createdAt.toISOString(),
      })),
    };
  }

  /** Masked phone for list views (exposed for user search). */
  maskedPhone(phoneEnc: string): string {
    return maskPhone(this.crypto.decrypt(phoneEnc));
  }
}
