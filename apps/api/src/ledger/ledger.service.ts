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
    // Accounts are created on first use. INSERT … ON CONFLICT DO NOTHING is atomic: concurrent
    // first uses of the same account (e.g. a system account) wait for each other instead of
    // failing on the unique key, which Prisma's upsert does not guarantee.
    // No in-memory cache: an account created inside a transaction that later rolls back
    // must not be reused.
    await tx.$executeRaw`
      INSERT INTO ledger_accounts (id, owner_type, owner_id, code, asset)
      VALUES (gen_random_uuid(), ${ownerType}::"LedgerOwnerType", ${ownerId}::uuid, ${code},
              ${ACCOUNT_CHART[code].asset}::"LedgerAsset")
      ON CONFLICT (owner_type, owner_id, code) DO NOTHING`;
    const acct = await tx.ledgerAccount.findUniqueOrThrow({
      where: { ownerType_ownerId_code: { ownerType, ownerId, code } },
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
