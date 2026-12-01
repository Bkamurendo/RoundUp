/**
 * Weekly sweep load test (MILESTONES M10). Generates LOAD_USERS users (default 100,000), each
 * with an active mock wallet and three pending round-ups (accrued in the ledger), then runs the
 * real weekly sweep against the in-process mock partners and waits for the batch to close.
 *
 *   LOAD_USERS=100000 pnpm --filter @roundup/api load:sweep
 *
 * Reports the time of each phase and checks the invariants: every journal balances, every user
 * is debited once, units issued = units allocated, nothing left pending or in transit.
 * Uses the isolated test database (reset on every run). Results: docs/LOAD_TEST.md.
 */
import { randomInt } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { buildServer } from '@roundup/mock-partners';
import { Client } from 'pg';
import { afterAll, beforeAll, expect, inject, it } from 'vitest';
import { FieldCryptoService } from '../src/infra/field-crypto.service.js';
import { SweepService } from '../src/sweep/sweep.service.js';
import { createTestApp, TEST_WEBHOOK_SECRET, type TestApp } from '../test/helpers.js';

const USERS = Number(process.env.LOAD_USERS ?? 100_000);
const ROUNDUPS_PER_USER = 3;
const CHUNK = 10_000;
const FUND_ID = '00000000-0000-4000-8000-0000000000f1';
const SYSTEM = '00000000-0000-0000-0000-000000000000';

const dbUrl = inject('isolatedDatabaseUrl');
let pg: Client;
let t: TestApp;
let mock: ReturnType<typeof buildServer>;
const marks: Record<string, number> = {};
const t0 = Date.now();
const mark = (name: string) => {
  marks[name] = (Date.now() - t0) / 1000;
  console.warn(`[load] ${marks[name]!.toFixed(1)}s ${name}`);
};
const q = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) =>
  (await pg.query(sql, params)).rows as T[];
const one = async (sql: string) => Number(Object.values((await q(sql))[0] ?? { v: 0 })[0]);

beforeAll(async () => {
  pg = new Client({ connectionString: dbUrl });
  await pg.connect();

  mock = buildServer({
    webhookSecret: TEST_WEBHOOK_SECRET,
    // Partners answer asynchronously, as in production.
    delays: { debitMs: 200, orderMs: 500, payoutMs: 0, kycMs: 0 },
    webhookRetries: 5,
    seed: randomInt(1, 2 ** 31),
    fundId: FUND_ID,
  });
  const mockUrl = await mock.listen({ port: 0, host: '127.0.0.1' });
  t = await createTestApp({
    DATABASE_URL: dbUrl,
    MOCK_PARTNERS_URL: mockUrl,
    FUND_ID,
    // Enough headroom for three round-ups per user in a fresh month.
    TIER1_MONTHLY_LIMIT_CENTS: '100000',
  });
  await t.app.listen(0, '127.0.0.1');
  const apiUrl = (await t.app.getUrl()).replace('[::1]', '127.0.0.1');
  mock.state.opts.apiWebhookUrl = `${apiUrl}/v1/webhooks`;
  mark('stack up');

  await generate();
  mark(`generated ${USERS} users`);
});

afterAll(async () => {
  await mock?.close();
  await t?.close();
  await pg?.end();
});

/** Bulk-generate users, linked wallets, settings, round-ups and their ledger accruals. */
async function generate() {
  const crypto = t.app.get(FieldCryptoService);
  await q(
    `INSERT INTO funds (id, name, manager, licence_no, custodian)
           VALUES ($1, 'Load Test MMF', 'Load Manager', 'SEC-LOAD', 'Load Custodian')`,
    [FUND_ID],
  );
  await q(
    `INSERT INTO ledger_accounts (id, owner_type, owner_id, code, asset)
           VALUES (gen_random_uuid(), 'SYSTEM', $1, 'COMMITMENTS_CONTRA', 'USD_CENTS')
           ON CONFLICT DO NOTHING`,
    [SYSTEM],
  );

  for (let start = 0; start < USERS; start += CHUNK) {
    const n = Math.min(CHUNK, USERS - start);
    const idx = Array.from({ length: n }, (_, k) => start + k);
    const phones = idx.map((i) => crypto.encrypt(`+26371${String(i).padStart(7, '0')}`));
    await q(
      `INSERT INTO users (id, phone_enc, phone_hash, name, dob, kyc_tier, updated_at)
       SELECT gen_random_uuid(), p, 'load-' || i, 'Load User ' || i, '1990-01-01', 1, now()
       FROM unnest($1::text[], $2::int[]) AS x(p, i)`,
      [phones, idx],
    );
  }
  const sql = [
    `INSERT INTO roundup_settings (user_id, weekly_cap_cents, updated_at)
     SELECT id, 2000, now() FROM users`,
    `INSERT INTO consents (id, user_id, type, version, partner_ref)
     SELECT gen_random_uuid(), id, t::"ConsentType", 'partner',
            CASE t WHEN 'TXN_READ' THEN 'cns_' ELSE 'mdt_' END || substr(phone_hash, 6)
     FROM users, unnest(ARRAY['TXN_READ', 'DEBIT_MANDATE']) AS t`,
    `INSERT INTO payment_sources (id, user_id, type, provider, partner_ref, masked_account,
            consent_id, mandate_id, status, linked_at, name_check, updated_at)
     SELECT gen_random_uuid(), u.id, 'WALLET', 'MOCK', 'src_' || substr(u.phone_hash, 6),
            '******' || lpad(substr(u.phone_hash, 6), 4, '0'), c.id, m.id, 'ACTIVE', now(),
            'MATCHED', now()
     FROM users u
     JOIN consents c ON c.user_id = u.id AND c.type = 'TXN_READ'
     JOIN consents m ON m.user_id = u.id AND m.type = 'DEBIT_MANDATE'`,
    `INSERT INTO partner_transaction_events (id, partner, partner_event_id, source_id, raw,
            occurred_at, processed_at, outcome)
     SELECT gen_random_uuid(), 'MOCK', 'load-' || s.id || '-' || k, s.id, '{}', now(), now(),
            'ROUNDUP_CREATED'
     FROM payment_sources s, generate_series(1, ${ROUNDUPS_PER_USER}) AS k`,
    // Round-ups of 40–99 cents: every user has at least the US$1 minimum sweep.
    `INSERT INTO roundups (id, user_id, source_id, txn_event_id, txn_amount_cents, roundup_cents,
            multiplier, week_key, updated_at)
     SELECT gen_random_uuid(), s.user_id, s.id, e.id, 1000 - r, r, 1, 'LOAD', now()
     FROM partner_transaction_events e
     JOIN payment_sources s ON s.id = e.source_id,
     LATERAL (SELECT 40 + (abs(hashtext(e.id::text)) % 60) AS r) x`,
    `INSERT INTO ledger_accounts (id, owner_type, owner_id, code, asset)
     SELECT gen_random_uuid(), 'USER', id, 'PENDING_ROUNDUPS', 'USD_CENTS' FROM users`,
    `WITH j AS MATERIALIZED (
       SELECT r.id AS rid, r.user_id, r.roundup_cents AS c, gen_random_uuid() AS jid FROM roundups r)
     INSERT INTO journal_entries (id, journal_id, account_id, amount, asset, ref_type, ref_id)
     SELECT gen_random_uuid(), j.jid, la.id, j.c, 'USD_CENTS'::"LedgerAsset", 'ROUNDUP', j.rid::text
       FROM j JOIN ledger_accounts la ON la.owner_id = j.user_id AND la.code = 'PENDING_ROUNDUPS'
     UNION ALL
     SELECT gen_random_uuid(), j.jid, sa.id, -j.c, 'USD_CENTS'::"LedgerAsset", 'ROUNDUP', j.rid::text
       FROM j, ledger_accounts sa WHERE sa.owner_type = 'SYSTEM' AND sa.code = 'COMMITMENTS_CONTRA'`,
    'ANALYZE',
  ];
  for (const s of sql) await q(s);

  // The mock wallet must know each linked source and its mandate.
  for (let i = 0; i < USERS; i++) {
    mock.state.sources.set(`src_${i}`, {
      sourceRef: `src_${i}`,
      userRef: `load-${i}`,
      account: '',
      mandateRef: `mdt_${i}`,
      active: true,
      transactions: [],
    });
  }
}

it(`sweeps ${USERS} users into the fund`, async () => {
  const pendingCents = await one(`SELECT sum(roundup_cents) FROM roundups`);
  const sweep = t.app.get(SweepService);

  mark('sweep started');
  const planned = await sweep.runWeeklySweep();
  mark(`planned (${planned.status})`);

  let last = '';
  for (;;) {
    const [b] = await q<{ status: string }>(`SELECT status FROM sweep_batches`);
    const status = await q<{ status: string; n: string }>(
      `SELECT status, count(*) AS n FROM debit_instructions GROUP BY status ORDER BY status`,
    );
    const outbox = await one(`SELECT count(*) FROM outbox_messages WHERE status = 'PENDING'`);
    const orders = await q<{ status: string }>(`SELECT status FROM fund_orders`);
    const line = `batch ${b?.status} | debits ${status.map((s) => `${s.status}:${s.n}`).join(' ')} | outbox pending ${outbox} | orders ${orders.map((o) => o.status).join(',')}`;
    if (line !== last) console.warn(`[load] ${((Date.now() - t0) / 1000).toFixed(1)}s ${line}`);
    last = line;
    if (outbox === 0 && !marks['debits sent']) mark('debits sent');
    if (status.length === 1 && status[0]!.status === 'SUCCEEDED' && !marks['debits settled'])
      mark('debits settled');
    if (orders.some((o) => o.status === 'SUBMITTED') && !marks['order submitted'])
      mark('order submitted');
    if (orders.some((o) => o.status === 'CONFIRMED') && !marks['order confirmed'])
      mark('order confirmed');
    if (b?.status === 'CLOSED') break;
    await new Promise((r) => setTimeout(r, 2000));
  }
  mark('batch closed');

  // ---- Invariants ----
  const result = {
    users: USERS,
    roundUps: USERS * ROUNDUPS_PER_USER,
    pendingCents,
    debits: await one(`SELECT count(*) FROM debit_instructions WHERE status = 'SUCCEEDED'`),
    debitedCents: await one(`SELECT sum(amount_cents) FROM debit_instructions`),
    partnerDebits: mock.state.debits.size,
    orders: await one(`SELECT count(*) FROM fund_orders`),
    orderUnits: (await q<{ u: string }>(`SELECT sum(units)::text AS u FROM fund_orders`))[0]!.u,
    allocations: await one(`SELECT count(*) FROM unit_allocations`),
    allocatedUnits: (
      await q<{ u: string }>(`SELECT sum(units)::text AS u FROM unit_allocations`)
    )[0]!.u,
    unbalancedJournals: await one(
      `SELECT count(*) FROM (SELECT journal_id FROM journal_entries GROUP BY journal_id
       HAVING sum(amount) <> 0) x`,
    ),
    leftPendingCents: await one(
      `SELECT coalesce(sum(je.amount), 0) FROM journal_entries je
       JOIN ledger_accounts la ON la.id = je.account_id
       WHERE la.owner_type = 'USER' AND la.code IN ('PENDING_ROUNDUPS', 'IN_TRANSIT_TO_FUND')`,
    ),
    unsweptRoundUps: await one(`SELECT count(*) FROM roundups WHERE status <> 'SWEPT'`),
    usersWithoutUnits: await one(
      `SELECT count(*) FROM users u WHERE NOT EXISTS
         (SELECT 1 FROM unit_allocations a WHERE a.user_id = u.id AND a.units > 0)`,
    ),
    smsSent: await one(`SELECT count(*) FROM notifications WHERE template = 'SWEEP_INVESTED'`),
    seconds: marks,
  };
  console.warn(`[load] ${JSON.stringify(result, null, 2)}`);
  writeFileSync(
    resolve(process.env.LOAD_RESULT_FILE ?? `load-result-${USERS}.json`),
    `${JSON.stringify(result, null, 2)}\n`,
  );

  expect(result.debits).toBe(USERS);
  expect(result.debitedCents).toBe(pendingCents);
  expect(result.partnerDebits).toBe(USERS); // exactly one partner debit per user
  expect(result.allocations).toBe(USERS);
  expect(result.allocatedUnits).toBe(result.orderUnits);
  expect(result.unbalancedJournals).toBe(0);
  expect(result.leftPendingCents).toBe(0);
  expect(result.unsweptRoundUps).toBe(0);
  expect(result.usersWithoutUnits).toBe(0);
  expect(result.smsSent).toBe(USERS);
});
