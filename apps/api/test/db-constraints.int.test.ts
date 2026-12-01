import { randomUUID } from 'node:crypto';
import { PrismaPg } from '@prisma/adapter-pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { inject } from 'vitest';
import { PrismaClient } from '../src/generated/prisma/client.js';
import { SYSTEM_OWNER_ID } from '../src/ledger/constants.js';

/** Database-level guarantees from the migration (defence in depth behind the domain layer). */
describe('database invariants', () => {
  let db: PrismaClient;
  let userAcct: string;
  let contraAcct: string;
  let unitsAcct: string;

  beforeAll(async () => {
    db = new PrismaClient({ adapter: new PrismaPg({ connectionString: inject('databaseUrl') }) });
    const ownerId = randomUUID();
    userAcct = (
      await db.ledgerAccount.create({
        data: { ownerType: 'USER', ownerId, code: 'PENDING_ROUNDUPS', asset: 'USD_CENTS' },
      })
    ).id;
    unitsAcct = (
      await db.ledgerAccount.create({
        data: { ownerType: 'USER', ownerId, code: 'FUND_UNITS_HELD', asset: 'FUND_UNITS' },
      })
    ).id;
    contraAcct = (
      await db.ledgerAccount.upsert({
        where: { id: '00000000-0000-0000-0000-000000000001' },
        update: {},
        create: {
          id: '00000000-0000-0000-0000-000000000001',
          ownerType: 'SYSTEM',
          ownerId: SYSTEM_OWNER_ID,
          code: 'TEST_CONTRA',
          asset: 'USD_CENTS',
        },
      })
    ).id;
  });
  afterAll(() => db.$disconnect());

  const entry = (
    journalId: string,
    accountId: string,
    amount: bigint,
    asset: 'USD_CENTS' | 'FUND_UNITS' = 'USD_CENTS',
  ) => ({
    journalId,
    accountId,
    amount,
    asset,
    refType: 'TEST',
    refId: journalId,
  });

  it('accepts a balanced journal', async () => {
    const j = randomUUID();
    await db.$transaction([
      db.journalEntry.create({ data: entry(j, userAcct, 40n) }),
      db.journalEntry.create({ data: entry(j, contraAcct, -40n) }),
    ]);
    expect(await db.journalEntry.count({ where: { journalId: j } })).toBe(2);
  });

  it('rejects an unbalanced journal at commit', async () => {
    const j = randomUUID();
    await expect(
      db.$transaction([
        db.journalEntry.create({ data: entry(j, userAcct, 40n) }),
        db.journalEntry.create({ data: entry(j, contraAcct, -39n) }),
      ]),
    ).rejects.toThrow(/unbalanced/);
    expect(await db.journalEntry.count({ where: { journalId: j } })).toBe(0);
  });

  it('rejects entries whose asset does not match the account', async () => {
    await expect(
      db.journalEntry.create({ data: entry(randomUUID(), unitsAcct, 5n, 'USD_CENTS') }),
    ).rejects.toThrow(/does not match/);
  });

  it('rejects zero-amount entries', async () => {
    const j = randomUUID();
    await expect(
      db.$transaction([db.journalEntry.create({ data: entry(j, userAcct, 0n) })]),
    ).rejects.toThrow();
  });

  it('journal entries are append-only', async () => {
    const j = randomUUID();
    await db.$transaction([
      db.journalEntry.create({ data: entry(j, userAcct, 7n) }),
      db.journalEntry.create({ data: entry(j, contraAcct, -7n) }),
    ]);
    await expect(
      db.journalEntry.updateMany({ where: { journalId: j }, data: { amount: 8n } }),
    ).rejects.toThrow(/append-only/);
    await expect(db.journalEntry.deleteMany({ where: { journalId: j } })).rejects.toThrow(
      /append-only/,
    );
  });

  it('the audit log is append-only', async () => {
    const a = await db.auditLog.create({
      data: { actorType: 'SYSTEM', action: 'TEST', entity: 'Test' },
    });
    await expect(
      db.auditLog.update({ where: { id: a.id }, data: { action: 'TAMPERED' } }),
    ).rejects.toThrow(/append-only/);
    await expect(db.auditLog.delete({ where: { id: a.id } })).rejects.toThrow(/append-only/);
  });

  it('enforces one account per owner and code', async () => {
    const code = `UNIQ_${randomUUID().slice(0, 8)}`;
    const data = {
      ownerType: 'SYSTEM' as const,
      ownerId: SYSTEM_OWNER_ID,
      code,
      asset: 'USD_CENTS' as const,
    };
    await db.ledgerAccount.create({ data });
    await expect(db.ledgerAccount.create({ data })).rejects.toThrow();
  });

  it('ties owner type to owner id (system ⇔ nil UUID)', async () => {
    await expect(
      db.ledgerAccount.create({
        data: {
          ownerType: 'USER',
          ownerId: SYSTEM_OWNER_ID,
          code: 'PENDING_ROUNDUPS',
          asset: 'USD_CENTS',
        },
      }),
    ).rejects.toThrow();
    await expect(
      db.ledgerAccount.create({
        data: { ownerType: 'SYSTEM', ownerId: randomUUID(), code: 'X', asset: 'USD_CENTS' },
      }),
    ).rejects.toThrow();
  });

  it('the runtime role can add to the audit log and ledger but never rewrite them', async () => {
    const role = `roundup_test_app_${randomUUID().slice(0, 8)}`;
    await db.$executeRawUnsafe(`CREATE ROLE "${role}" NOLOGIN`);
    await db.$executeRawUnsafe(`GRANT "${role}" TO CURRENT_USER`);
    await db.$executeRaw`SELECT roundup_grant_runtime_privileges(${role})`;
    /** Run one statement as the runtime role. */
    const asApp = (sql: string) =>
      db.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(`SET LOCAL ROLE "${role}"`);
        return tx.$executeRawUnsafe(sql);
      });
    try {
      const action = `TEST_${randomUUID()}`;
      await asApp(
        `INSERT INTO audit_logs (actor_type, action, entity) VALUES ('SYSTEM', '${action}', 'Test')`,
      );
      await expect(asApp(`SELECT 1 FROM users LIMIT 1`)).resolves.toBeDefined();
      for (const sql of [
        `UPDATE audit_logs SET action = 'X' WHERE action = '${action}'`,
        `DELETE FROM audit_logs WHERE action = '${action}'`,
        `TRUNCATE audit_logs`,
        `UPDATE journal_entries SET amount = amount WHERE false`,
        `DELETE FROM journal_entries WHERE false`,
        `ALTER TABLE audit_logs DISABLE TRIGGER USER`,
        `SELECT * FROM _prisma_migrations`,
      ]) {
        await expect(asApp(sql), sql).rejects.toThrow(/permission denied|must be owner/);
      }
    } finally {
      await db.$executeRawUnsafe(`DROP OWNED BY "${role}"`);
      await db.$executeRawUnsafe(`DROP ROLE "${role}"`);
    }
  });
});
