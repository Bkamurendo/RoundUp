import { Injectable } from '@nestjs/common';
import type { Journal } from '@roundup/domain';
import { ACCOUNT_CHART } from '@roundup/domain';
import type { Tx } from '../infra/prisma.service.js';
import { SYSTEM_OWNER_ID } from './constants.js';

type Code = keyof typeof ACCOUNT_CHART;

/**
 * Persists domain journals. The domain (`createJournal`) guarantees balance; the database
 * re-checks it at commit (deferred constraint trigger). Always call inside a transaction
 * together with the state change the journal records.
 */
@Injectable()
export class LedgerService {
  async post(tx: Tx, journal: Journal): Promise<void> {
    await this.postMany(tx, [journal]);
  }

  /**
   * Persist many journals with a constant number of statements (bulk account creation, one
   * lookup, one insert): the weekly sweep allocates units to every user at once.
   */
  async postMany(tx: Tx, journals: readonly Journal[]): Promise<void> {
    if (journals.length === 0) return;
    const keyOf = (t: string, o: string, c: string) => `${t}|${o}|${c}`;
    const accounts = new Map<string, { type: 'USER' | 'SYSTEM'; owner: string; code: Code }>();
    for (const j of journals) {
      for (const e of j.entries) {
        const owner = e.account.ownerType === 'USER' ? e.account.ownerId : SYSTEM_OWNER_ID;
        accounts.set(keyOf(e.account.ownerType, owner, e.account.code), {
          type: e.account.ownerType,
          owner,
          code: e.account.code,
        });
      }
    }
    const list = [...accounts.values()];
    const types = list.map((a) => a.type);
    const owners = list.map((a) => a.owner);
    const codes = list.map((a) => a.code);
    const assets = list.map((a) => ACCOUNT_CHART[a.code].asset);
    // Accounts are created on first use. INSERT … ON CONFLICT DO NOTHING is atomic: concurrent
    // first uses of the same account (e.g. a system account) wait for each other instead of
    // failing on the unique key. No in-memory cache: an account created inside a transaction
    // that later rolls back must not be reused.
    await tx.$executeRaw`
      INSERT INTO ledger_accounts (id, owner_type, owner_id, code, asset)
      SELECT gen_random_uuid(), t::"LedgerOwnerType", o, c, a::"LedgerAsset"
      FROM unnest(${types}::text[], ${owners}::uuid[], ${codes}::text[], ${assets}::text[])
        AS x(t, o, c, a)
      ON CONFLICT (owner_type, owner_id, code) DO NOTHING`;
    const rows = await tx.$queryRaw<{ id: string; t: string; o: string; c: string }[]>`
      SELECT la.id, la.owner_type::text AS t, la.owner_id::text AS o, la.code AS c
      FROM ledger_accounts la
      JOIN unnest(${types}::text[], ${owners}::uuid[], ${codes}::text[]) AS x(t, o, c)
        ON la.owner_type = x.t::"LedgerOwnerType" AND la.owner_id = x.o AND la.code = x.c`;
    const ids = new Map(rows.map((r) => [keyOf(r.t, r.o, r.c), r.id]));

    const data = journals.flatMap((j) =>
      j.entries.map((e) => {
        const owner = e.account.ownerType === 'USER' ? e.account.ownerId : SYSTEM_OWNER_ID;
        const accountId = ids.get(keyOf(e.account.ownerType, owner, e.account.code));
        if (!accountId) throw new Error(`ledger account missing: ${e.account.code}`);
        return {
          journalId: j.journalId,
          accountId,
          amount: e.amount,
          asset: e.asset,
          refType: j.refType,
          refId: j.refId,
        };
      }),
    );
    // Stay well under Postgres' 65,535 bind parameters per statement (6 per row).
    for (let i = 0; i < data.length; i += 5000) {
      await tx.journalEntry.createMany({ data: data.slice(i, i + 5000) });
    }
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
