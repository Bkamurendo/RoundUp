import { randomUUID } from 'node:crypto';
import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import type { WalletAdapter } from '@roundup/adapters';
import { compareNames, postRoundUpCancelled } from '@roundup/domain';
import { type AppConfig, maskAccount, type SourceStartBody } from '@roundup/shared';
import { type AdapterRegistry, WALLET_ADAPTERS } from '../adapters/adapters.module.js';
import { AuditService } from '../audit/audit.service.js';
import { normalisePhone } from '../auth/phone.js';
import { ApiError, Errors } from '../common/api-error.js';
import { ComplianceService } from '../compliance/compliance.service.js';
import { APP_CONFIG } from '../config.module.js';
import type { PaymentSource } from '../generated/prisma/client.js';
import { Prisma } from '../generated/prisma/client.js';
import { FieldCryptoService } from '../infra/field-crypto.service.js';
import { PrismaService, type Tx } from '../infra/prisma.service.js';
import { LedgerService } from '../ledger/ledger.service.js';

type Actor = { type: 'USER'; userId: string; ip: string | null } | { type: 'SYSTEM' };

const partnerDown = () =>
  new ApiError(
    HttpStatus.BAD_GATEWAY,
    'PARTNER_UNAVAILABLE',
    'The provider is unavailable, try again',
  );

@Injectable()
export class SourcesService {
  private readonly logger = new Logger('Sources');

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly prisma: PrismaService,
    private readonly crypto: FieldCryptoService,
    private readonly audit: AuditService,
    private readonly compliance: ComplianceService,
    private readonly ledger: LedgerService,
    @Inject(WALLET_ADAPTERS) private readonly wallets: AdapterRegistry<WalletAdapter>,
  ) {}

  private adapter(slug: string): WalletAdapter {
    const a = this.wallets.get(slug);
    if (!a) {
      throw Errors.validation('Unknown provider', {
        fields: [{ path: 'provider', message: 'not supported' }],
      });
    }
    return a;
  }

  private slugOf(provider: string): string {
    for (const [slug, a] of this.wallets) if (a.provider === provider) return slug;
    throw new Error(`no adapter for provider ${provider}`);
  }

  private normaliseAccount(type: 'WALLET' | 'BANK', account: string): string {
    if (type === 'WALLET') return normalisePhone(account, this.config.DEFAULT_PHONE_REGION);
    const digits = account.replace(/[\s-]/g, '');
    if (!/^[0-9A-Za-z]{6,34}$/.test(digits)) {
      throw Errors.validation('Account number is invalid', {
        fields: [{ path: 'account', message: 'invalid' }],
      });
    }
    return digits.toUpperCase();
  }

  view(s: PaymentSource) {
    return {
      id: s.id,
      type: s.type,
      provider: s.provider,
      maskedAccount: s.maskedAccount,
      currency: s.currency,
      status: s.status,
      nameCheck: s.nameCheck,
      linkedAt: s.linkedAt?.toISOString() ?? null,
      createdAt: s.createdAt.toISOString(),
    };
  }

  async list(userId: string) {
    const rows = await this.prisma.paymentSource.findMany({
      where: { userId },
      orderBy: { createdAt: 'asc' },
    });
    return rows.map((r) => this.view(r));
  }

  /** Step 1: start the partner consent flow (transaction-read consent + debit mandate). */
  async start(userId: string, body: SourceStartBody, ip: string | null) {
    await this.compliance.assertCanLinkSources(userId);
    const adapter = this.adapter(body.provider);
    const account = this.normaliseAccount(body.type, body.account);
    const accountHash = this.crypto.hash(`${adapter.provider}:${account}`, 'account');

    const mine = await this.prisma.paymentSource.findFirst({
      where: { userId, accountHash, status: { in: ['PENDING_CONSENT', 'ACTIVE'] } },
    });
    if (mine) throw Errors.conflict('SOURCE_EXISTS', 'This account is already linked or pending');

    const othersActive = await this.prisma.paymentSource.count({
      where: { accountHash, userId: { not: userId }, status: 'ACTIVE' },
    });
    if (othersActive > 0) {
      await this.compliance.raiseAlert(userId, 'SHARED_ACCOUNT', { provider: adapter.provider });
    }

    let flow: { flowId: string; redirectUrl?: string };
    try {
      flow = await adapter.startLink({ userRef: userId, account });
    } catch {
      throw partnerDown();
    }
    const source = await this.prisma.$transaction(async (tx) => {
      const s = await tx.paymentSource.create({
        data: {
          userId,
          type: body.type,
          provider: adapter.provider,
          maskedAccount: maskAccount(account),
          accountEnc: this.crypto.encrypt(account),
          accountHash,
          linkFlowId: flow.flowId,
        },
      });
      await this.audit.record(
        {
          actorType: 'USER',
          actorId: userId,
          action: 'SOURCE_LINK_STARTED',
          entity: 'PaymentSource',
          entityId: s.id,
          after: { provider: s.provider, type: s.type },
          ip,
        },
        tx,
      );
      return s;
    });
    await this.compliance.checkLinkChurn(userId);
    return { ...this.view(source), flowId: flow.flowId, redirectUrl: flow.redirectUrl ?? null };
  }

  /** Step 2: after the user approves at the partner, record consent + mandate and activate. */
  async confirm(userId: string, sourceId: string, ip: string | null) {
    const source = await this.owned(userId, sourceId);
    if (source.status === 'ACTIVE') return this.view(source);
    if (source.status === 'REVOKED' || !source.linkFlowId) {
      throw Errors.conflict('SOURCE_NOT_PENDING', 'Start linking again');
    }
    // KYC can change between start and confirm (e.g. rejected on review).
    await this.compliance.assertCanLinkSources(userId);

    let link: Awaited<ReturnType<WalletAdapter['completeLink']>>;
    try {
      link = await this.adapter(this.slugOf(source.provider)).completeLink(source.linkFlowId);
    } catch {
      throw partnerDown();
    }

    // COMPLIANCE_SECURITY.md: the name on the account must match the KYC name (partner check if
    // available, else flag for review). A mismatch is not linked: the consent is revoked again.
    // OPEN-QUESTION: confirm the matching rule and whether a mismatch may go to manual review.
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    const nameCheck = compareNames(user.name ?? '', link.holderName);
    if (nameCheck === 'MISMATCHED') {
      await this.adapter(this.slugOf(source.provider))
        .revokeLink(link.sourceRef)
        .catch(() => this.logger.warn(`Could not revoke mismatched link ${source.id}`));
      await this.prisma.$transaction(async (tx) => {
        await tx.paymentSource.update({
          where: { id: source.id },
          data: { status: 'REVOKED', nameCheck, linkFlowId: null, revokedAt: new Date() },
        });
        await this.audit.record(
          {
            actorType: 'SYSTEM',
            action: 'SOURCE_NAME_MISMATCH',
            entity: 'PaymentSource',
            entityId: source.id,
            after: { provider: source.provider },
            ip,
          },
          tx,
        );
        await this.compliance.raiseAlert(
          userId,
          'SOURCE_NAME_MISMATCH',
          { sourceId: source.id, provider: source.provider },
          tx,
        );
      });
      throw new ApiError(
        HttpStatus.UNPROCESSABLE_ENTITY,
        'NAME_MISMATCH',
        'The name on this account does not match your verified name. Link an account in your own name.',
      );
    }

    let activated: PaymentSource;
    try {
      activated = await this.prisma.$transaction(async (tx) => {
        const consent = await tx.consent.create({
          data: { userId, type: 'TXN_READ', version: 'partner', partnerRef: link.consentRef },
        });
        const mandate = await tx.consent.create({
          data: { userId, type: 'DEBIT_MANDATE', version: 'partner', partnerRef: link.mandateRef },
        });
        const s = await tx.paymentSource.update({
          where: { id: source.id },
          data: {
            status: 'ACTIVE',
            partnerRef: link.sourceRef,
            maskedAccount: link.maskedAccount,
            consentId: consent.id,
            mandateId: mandate.id,
            linkedAt: new Date(),
            linkFlowId: null,
            nameCheck,
          },
        });
        for (const c of [consent, mandate]) {
          await this.audit.record(
            {
              actorType: 'USER',
              actorId: userId,
              action: 'CONSENT_GRANTED',
              entity: 'Consent',
              entityId: c.id,
              after: { type: c.type, sourceId: s.id },
              ip,
            },
            tx,
          );
        }
        await this.audit.record(
          {
            actorType: 'USER',
            actorId: userId,
            action: 'SOURCE_LINKED',
            entity: 'PaymentSource',
            entityId: s.id,
            after: { provider: s.provider },
            ip,
          },
          tx,
        );
        return s;
      });
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        throw Errors.conflict('SOURCE_EXISTS', 'This account is already linked');
      }
      throw err;
    }

    if (nameCheck === 'UNVERIFIED') {
      await this.compliance.raiseAlert(userId, 'SOURCE_NAME_UNVERIFIED', {
        sourceId: activated.id,
        provider: activated.provider,
      });
    }
    const active = await this.prisma.paymentSource.count({ where: { userId, status: 'ACTIVE' } });
    if (active > this.config.AML_MAX_ACTIVE_SOURCES) {
      await this.compliance.raiseAlert(userId, 'MANY_SOURCES', { activeSources: active });
    }
    return this.view(activated);
  }

  /** User unlinks (PIN-confirmed): revoke at the partner, then locally. */
  async unlink(userId: string, sourceId: string, ip: string | null) {
    const source = await this.owned(userId, sourceId);
    if (source.status === 'REVOKED') return this.view(source);
    if (source.status === 'ACTIVE' && source.partnerRef) {
      try {
        await this.adapter(this.slugOf(source.provider)).revokeLink(source.partnerRef);
      } catch {
        throw partnerDown();
      }
    }
    const revoked = await this.revokeLocally(
      source,
      { type: 'USER', userId, ip },
      'SOURCE_UNLINKED',
    );
    await this.compliance.checkLinkChurn(userId);
    return this.view(revoked);
  }

  /** Partner tells us consent was withdrawn (webhook). */
  async revokedByPartner(provider: string, sourceRef: string): Promise<string> {
    const source = await this.prisma.paymentSource.findUnique({
      where: { provider_partnerRef: { provider, partnerRef: sourceRef } },
    });
    if (!source) return 'UNKNOWN_SOURCE';
    if (source.status === 'REVOKED') return 'ALREADY_REVOKED';
    await this.revokeLocally(source, { type: 'SYSTEM' }, 'SOURCE_REVOKED_BY_PARTNER');
    return 'SOURCE_REVOKED';
  }

  /**
   * Mark the source revoked, revoke its consents and cancel its un-swept round-ups
   * (PRD §2), reversing their ledger memo postings — all in one transaction.
   */
  private async revokeLocally(
    source: PaymentSource,
    actor: Actor,
    action: string,
  ): Promise<PaymentSource> {
    return this.prisma.$transaction(async (tx) => {
      const now = new Date();
      const s = await tx.paymentSource.update({
        where: { id: source.id },
        data: { status: 'REVOKED', revokedAt: now },
      });
      const consentIds = [source.consentId, source.mandateId].filter((x): x is string =>
        Boolean(x),
      );
      if (consentIds.length) {
        await tx.consent.updateMany({
          where: { id: { in: consentIds }, revokedAt: null },
          data: { revokedAt: now },
        });
      }
      const cancelled = await this.cancelPendingRoundUps(tx, source.id);
      await this.audit.record(
        {
          actorType: actor.type,
          actorId: actor.type === 'USER' ? actor.userId : null,
          action,
          entity: 'PaymentSource',
          entityId: source.id,
          before: { status: source.status },
          after: {
            status: 'REVOKED',
            cancelledRoundUps: cancelled.count,
            cancelledCents: cancelled.cents,
          },
          ip: actor.type === 'USER' ? actor.ip : null,
        },
        tx,
      );
      return s;
    });
  }

  private async cancelPendingRoundUps(
    tx: Tx,
    sourceId: string,
  ): Promise<{ count: number; cents: bigint }> {
    const pending = await tx.roundUp.findMany({
      where: { sourceId, status: { in: ['PENDING', 'ROLLED_OVER'] }, debitInstructionId: null },
    });
    let cents = 0n;
    for (const r of pending) {
      const moved = await tx.roundUp.updateMany({
        where: { id: r.id, status: r.status },
        data: { status: 'CANCELLED' },
      });
      if (moved.count !== 1) continue;
      await this.ledger.post(
        tx,
        postRoundUpCancelled(
          { journalId: randomUUID(), refType: 'ROUNDUP_CANCELLED', refId: r.id },
          r.userId,
          r.roundupCents,
        ),
      );
      cents += r.roundupCents;
    }
    return { count: pending.length, cents };
  }

  private async owned(userId: string, sourceId: string): Promise<PaymentSource> {
    const s = /^[0-9a-f-]{36}$/i.test(sourceId)
      ? await this.prisma.paymentSource.findFirst({ where: { id: sourceId, userId } })
      : null;
    if (!s) throw new ApiError(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'Payment source not found');
    return s;
  }
}
