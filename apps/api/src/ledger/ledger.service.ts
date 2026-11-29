import { Injectable } from '@nestjs/common';
import type { Journal } from '@roundup/domain';
import { ACCOUNT_CHART } from '@roundup/domain';
import type { Tx } from '../infra/prisma.service.js';
import { SYSTEM_OWNER_ID } from './constants.js';

/**
 * Persists domain journals. The domain (`createJournal`) guarantees balance; the database
 * re-checks it at commit (deferred constraint trigger). Always call inside a transaction
 * together with the state change the journal records.
 */
@Injectable()
export class LedgerService {
  async post(tx: Tx, journal: Journal): Promise<void> {
    for (const e of journal.entries) {
      const ownerId = e.account.ownerType === 'USER' ? e.account.ownerId : SYSTEM_OWNER_ID;
      const accountId = await this.accountId(tx, e.account.ownerType, ownerId, e.account.code);
      await tx.journalEntry.create({
        data: {
          journalId: journal.journalId,
          accountId,
          amount: e.amount,
          asset: e.asset,
          refType: journal.refType,
          refId: journal.refId,
        },
      });
    }
  }

  private async accountId(
    tx: Tx,
    ownerType: 'USER' | 'SYSTEM',
    ownerId: string,
    code: keyof typeof ACCOUNT_CHART,
  ): Promise<string> {
    // No in-memory cache: an account created inside a transaction that later rolls back
    // must not be reused.
    const acct = await tx.ledgerAccount.upsert({
      where: { ownerType_ownerId_code: { ownerType, ownerId, code } },
      update: {},
      create: { ownerType, ownerId, code, asset: ACCOUNT_CHART[code].asset },
      select: { id: true },
    });
    return acct.id;
  }

  /** Balance of one account derived from its entries (never stored). */
  async balance(
    tx: Tx,
    ownerType: 'USER' | 'SYSTEM',
    ownerId: string,
    code: keyof typeof ACCOUNT_CHART,
  ): Promise<bigint> {
    const acct = await tx.ledgerAccount.findUnique({
      where: { ownerType_ownerId_code: { ownerType, ownerId, code } },
      select: { id: true },
    });
    if (!acct) return 0n;
    const agg = await tx.journalEntry.aggregate({
      where: { accountId: acct.id },
      _sum: { amount: true },
    });
    return agg._sum.amount ?? 0n;
  }
}
