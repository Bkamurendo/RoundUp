import { randomUUID } from 'node:crypto';
import { MockPartnersFundAdapter } from '@roundup/adapters';
import { businessDate, parseUnits, postDebitSucceeded, postUnitsAllocated } from '@roundup/domain';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { totpCode, totpStep } from '../src/admin/totp.js';
import { LedgerService } from '../src/ledger/ledger.service.js';
import { OutboxService } from '../src/outbox/outbox.service.js';
import {
  acceptConsents,
  bearer,
  createAdmin,
  createStack,
  type Session,
  setPinAndGetToken,
  signIn,
  type Stack,
  TEST_WEBHOOK_SECRET,
  verifiedUser,
  waitFor,
} from './helpers.js';

const FUND_ID = randomUUID();
let t: Stack;
let price: string;

beforeAll(async () => {
  t = await createStack({ FUND_ID });
  t.mock.state.opts.fundId = FUND_ID;
  await t.prisma.fund.create({
    data: { id: FUND_ID, name: 'Recon Test Fund', manager: 'M', licenceNo: 'L', custodian: 'C' },
  });
  price = (
    await new MockPartnersFundAdapter({
      baseUrl: t.mockUrl,
      webhookSecret: TEST_WEBHOOK_SECRET,
    }).getPrice(businessDate(new Date()))
  ).pricePerUnit;
  await t.prisma.fundPrice.create({
    data: {
      fundId: FUND_ID,
      priceDate: new Date(new Date().toISOString().slice(0, 10)),
      pricePerUnit: price,
      source: 'TEST',
    },
  });
});
afterAll(() => t.close());

interface Investor {
  s: Session;
  sourceId: string;
  pinToken: string;
}

async function investor(units = '20.000000', cents = 2000n): Promise<Investor> {
  const s = await verifiedUser(t);
  const account = `0776${String(Date.now() % 1e5).padStart(5, '0')}${Math.floor(Math.random() * 9)}`;
  const start = await t.http
    .post('/v1/sources')
    .set(...bearer(s))
    .send({ provider: 'mock', type: 'WALLET', account })
    .expect(201);
  await t.http
    .post(`/v1/sources/${start.body.id}/confirm`)
    .set(...bearer(s))
    .expect(200);
  const u = { s, sourceId: start.body.id as string, pinToken: await setPinAndGetToken(t, s) };
  const ledger = t.app.get(LedgerService);
  await t.prisma.$transaction(async (tx) => {
    const batch = await tx.sweepBatch.create({
      data: { weekKey: `TEST-${randomUUID()}`, scheduledFor: new Date(), status: 'CLOSED' },
    });
    const order = await tx.fundOrder.create({
      data: {
        fundId: FUND_ID,
        sweepBatchId: batch.id,
        type: 'SUBSCRIPTION',
        amountCents: cents,
        units,
        price,
        status: 'CONFIRMED',
        idempotencyKey: `sub:${randomUUID()}`,
      },
    });
    const d = await tx.debitInstruction.create({
      data: {
        batchId: batch.id,
        userId: s.userId,
        sourceId: u.sourceId,
        amountCents: cents,
        roundupPortionCents: 0n,
        idempotencyKey: `sweep:${batch.id}:${s.userId}`,
        status: 'SUCCEEDED',
        fundOrderId: order.id,
        attempts: 1,
      },
    });
    await tx.unitAllocation.create({
      data: { fundOrderId: order.id, userId: s.userId, amountCents: cents, units },
    });
    await ledger.post(
      tx,
      postDebitSucceeded(
        { journalId: randomUUID(), refType: 'DEBIT_INSTRUCTION', refId: d.id },
        s.userId,
        cents,
        0n,
      ),
    );
    await ledger.post(
      tx,
      postUnitsAllocated(
        { journalId: randomUUID(), refType: 'UNIT_ALLOCATION', refId: order.id },
        s.userId,
        cents,
        parseUnits(units),
      ),
    );
  });
  return u;
}

async function withdrawPaid(u: Investor, amountCents: number): Promise<string> {
  const res = await t.http
    .post('/v1/withdrawals')
    .set(...bearer(u.s))
    .set('X-PIN-Token', u.pinToken)
    .set('Idempotency-Key', randomUUID())
    .send({ destinationSourceId: u.sourceId, amountCents })
    .expect(202);
  await waitFor(
    async () =>
      (await t.prisma.withdrawal.findUniqueOrThrow({ where: { id: res.body.id } })).status ===
      'PAID',
  );
  return (
    await t.prisma.withdrawal.findUniqueOrThrow({
      where: { id: res.body.id },
      include: { fundOrder: true },
    })
  ).fundOrder!.partnerRef!;
}

const today = () => businessDate(new Date());

describe('M8 acceptance: an injected statement mismatch appears as a break in admin', () => {
  it('reconciles clean, then flags, resolves and auto-clears breaks', async () => {
    const ops = await createAdmin(t, 'OPS');
    const u = await investor();
    const refA = await withdrawPaid(u, 300);
    const refB = await withdrawPaid(u, 400);

    // 1. Clean statement → no breaks for our orders.
    const clean = await t.http
      .post('/admin/v1/reconciliation/run')
      .set(...ops.auth)
      .send({ date: today() })
      .expect(200);
    expect(clean.body.fundReport).toMatchObject({ scope: 'FUND_ORDERS', date: today() });
    expect(
      clean.body.fundReport.breaks.filter((b: { status: string }) => b.status === 'OPEN'),
    ).toEqual([]);
    expect(clean.body.fundReport.summary).toMatchObject({
      matched: 2,
      statementLines: 2,
      platformOrders: 2,
    });

    // 2. The fund's statement disagrees on one order's amount (injected at the mock).
    await t.mock.inject({
      method: 'POST',
      url: '/mock/scenarios/statement-mismatch',
      payload: { partnerRef: refA, deltaCents: 7 },
    });
    const run = await t.http
      .post('/admin/v1/reconciliation/run')
      .set(...ops.auth)
      .send({ date: today() })
      .expect(200);
    const open = run.body.fundReport.breaks.filter((b: { status: string }) => b.status === 'OPEN');
    expect(open).toHaveLength(1);
    expect(open[0]).toMatchObject({
      kind: 'AMOUNT_MISMATCH',
      partnerRef: refA,
      entityType: 'FundOrder',
    });
    expect(Number(open[0].actual.amountCents) - Number(open[0].expected.amountCents)).toBe(7);

    // It's on the admin reconciliation page (open breaks list) …
    const list = await t.http
      .get('/admin/v1/reconciliation')
      .set(...ops.auth)
      .expect(200);
    expect(list.body.openBreaks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: open[0].id, kind: 'AMOUNT_MISMATCH', partnerRef: refA }),
      ]),
    );
    // … and in the overview counts.
    expect(
      (await t.http.get('/admin/v1/overview').set(...ops.auth)).body.breaksOpen,
    ).toBeGreaterThanOrEqual(1);

    // 3. Ops resolves it with a reason (audited); a re-run keeps it resolved.
    await t.http
      .post(`/admin/v1/reconciliation/breaks/${open[0].id}/resolve`)
      .set(...ops.auth)
      .send({ reason: 'short' })
      .expect(400);
    await t.http
      .post(`/admin/v1/reconciliation/breaks/${open[0].id}/resolve`)
      .set(...ops.auth)
      .send({ reason: 'Fund confirmed a 7c fee on their side; adjusted in fund register' })
      .expect(200);
    const again = await t.http
      .post('/admin/v1/reconciliation/run')
      .set(...ops.auth)
      .send({ date: today() })
      .expect(200);
    expect(
      again.body.fundReport.breaks.find((b: { id: string }) => b.id === open[0].id),
    ).toMatchObject({ status: 'RESOLVED', resolvedBy: ops.id });
    expect(again.body.fundReport.runs).toBe(3);
    expect(
      await t.prisma.auditLog.findFirst({
        where: { action: 'RECONCILIATION_BREAK_RESOLVED', entityId: open[0].id, actorId: ops.id },
      }),
    ).not.toBeNull();
    await t.http
      .post(`/admin/v1/reconciliation/breaks/${open[0].id}/resolve`)
      .set(...ops.auth)
      .send({ reason: 'resolving twice is refused' })
      .expect(409);

    // 4. An order we recorded that the fund doesn't have → MISSING_AT_PARTNER; fixed → AUTO_CLEARED.
    const ghost = await t.prisma.fundOrder.create({
      data: {
        fundId: FUND_ID,
        type: 'SUBSCRIPTION',
        amountCents: 100n,
        units: '0.100000',
        price,
        status: 'CONFIRMED',
        partnerRef: `sub_ghost_${randomUUID().slice(0, 8)}`,
        idempotencyKey: `ghost:${randomUUID()}`,
        confirmedAt: new Date(),
      },
    });
    const withGhost = await t.http
      .post('/admin/v1/reconciliation/run')
      .set(...ops.auth)
      .send({ date: today() })
      .expect(200);
    const missing = withGhost.body.fundReport.breaks.find(
      (b: { kind: string }) => b.kind === 'MISSING_AT_PARTNER',
    );
    expect(missing).toMatchObject({
      status: 'OPEN',
      partnerRef: ghost.partnerRef,
      entityId: ghost.id,
    });
    await t.prisma.fundOrder.update({ where: { id: ghost.id }, data: { status: 'REJECTED' } });
    const cleared = await t.http
      .post('/admin/v1/reconciliation/run')
      .set(...ops.auth)
      .send({ date: today() })
      .expect(200);
    expect(
      cleared.body.fundReport.breaks.find((b: { id: string }) => b.id === missing.id).status,
    ).toBe('AUTO_CLEARED');
    expect(refB).toBeTruthy();
    delete t.mock.state.scenarios.statementMismatch;
  });

  it('read-only can view reconciliation but not run or resolve', async () => {
    const ro = await createAdmin(t, 'READ_ONLY');
    await t.http
      .get('/admin/v1/reconciliation')
      .set(...ro.auth)
      .expect(200);
    await t.http
      .post('/admin/v1/reconciliation/run')
      .set(...ro.auth)
      .send({})
      .expect(403);
  });
});

describe('reconciliation of stale requests', () => {
  async function staleDebit(u: Investor, partnerRef: string) {
    const batch = await t.prisma.sweepBatch.create({
      data: { weekKey: `TEST-${randomUUID()}`, scheduledFor: new Date(), status: 'DEBITING' },
    });
    const d = await t.prisma.debitInstruction.create({
      data: {
        batchId: batch.id,
        userId: u.s.userId,
        sourceId: u.sourceId,
        amountCents: 500n,
        roundupPortionCents: 0n,
        idempotencyKey: `sweep:${batch.id}:${u.s.userId}`,
        status: 'SENT',
        partnerRef,
        attempts: 1,
      },
    });
    await t.prisma
      .$executeRaw`UPDATE debit_instructions SET updated_at = now() - interval '2 days' WHERE id = ${d.id}::uuid`;
    return d;
  }

  it('applies a result the partner has but whose webhook was lost; flags debits still pending', async () => {
    const ops = await createAdmin(t, 'OPS');
    const u = await investor();
    const src = await t.prisma.paymentSource.findUniqueOrThrow({
      where: { id: u.sourceId },
      include: { mandate: true },
    });
    const wallet = t.mock.state;

    // Lost webhook: the partner debited, but its result never reached us.
    const savedUrl = wallet.opts.apiWebhookUrl;
    wallet.opts.apiWebhookUrl = 'http://127.0.0.1:9/lost';
    const delays = { ...wallet.opts.delays };
    const done = await fetch(`${t.mockUrl}/wallet/debits`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        sourceRef: src.partnerRef,
        mandateRef: src.mandate!.partnerRef,
        amountCents: 500,
        idempotencyKey: `lost:${randomUUID()}`,
        destination: 'FUND_COLLECTION',
        reference: 'x',
      }),
    }).then((r) => r.json() as Promise<{ partnerRef: string }>);
    await waitFor(async () => wallet.debits.get(done.partnerRef)?.status === 'SUCCEEDED');
    // Still pending at the partner:
    wallet.opts.delays.debitMs = 600_000;
    const pending = await fetch(`${t.mockUrl}/wallet/debits`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        sourceRef: src.partnerRef,
        mandateRef: src.mandate!.partnerRef,
        amountCents: 500,
        idempotencyKey: `slow:${randomUUID()}`,
        destination: 'FUND_COLLECTION',
        reference: 'x',
      }),
    }).then((r) => r.json() as Promise<{ partnerRef: string }>);
    wallet.opts.apiWebhookUrl = savedUrl;
    wallet.opts.delays = delays;

    const healedDebit = await staleDebit(u, done.partnerRef);
    const u2 = await investor();
    const stuckDebit = await staleDebit(u2, pending.partnerRef);

    const run = await t.http
      .post('/admin/v1/reconciliation/run')
      .set(...ops.auth)
      .send({})
      .expect(200);
    expect(run.body.pendingReport.summary.healed).toBeGreaterThanOrEqual(1);
    expect(
      (await t.prisma.debitInstruction.findUniqueOrThrow({ where: { id: healedDebit.id } })).status,
    ).toBe('SUCCEEDED');
    const stale = run.body.pendingReport.breaks.find(
      (b: { entityId: string }) => b.entityId === stuckDebit.id,
    );
    expect(stale).toMatchObject({
      kind: 'STALE_DEBIT',
      status: 'OPEN',
      partnerRef: pending.partnerRef,
    });
  });
});

describe('AML rules and the compliance queue', () => {
  const alerts = (userId: string) => t.prisma.amlAlert.findMany({ where: { userId } });

  it('PEP screening hit: approved, alert raised', async () => {
    const s = await verifiedUser(t, { idLast: '8' });
    expect((await t.prisma.user.findUniqueOrThrow({ where: { id: s.userId } })).kycTier).toBe(1);
    await waitFor(async () => (await alerts(s.userId)).some((a) => a.rule === 'PEP_MATCH'));
  });

  it('sanctions screening hit: never auto-approved; held for review with an alert', async () => {
    const s = await verifiedUser(t, { idLast: '7', waitForStatus: 'NEEDS_REVIEW' });
    const c = await t.prisma.kycCase.findFirstOrThrow({ where: { userId: s.userId } });
    expect(c.resultReason).toBe('SANCTIONS_SCREENING_HIT');
    expect((await t.prisma.user.findUniqueOrThrow({ where: { id: s.userId } })).kycTier).toBe(0);
    await waitFor(async () => (await alerts(s.userId)).some((a) => a.rule === 'SANCTIONS_MATCH'));
  });

  it('frequent link changes and top-ups far above the norm raise alerts', async () => {
    const s = await verifiedUser(t);
    for (let i = 0; i < 5; i++) {
      await t.http
        .post('/v1/sources')
        .set(...bearer(s))
        .send({
          provider: 'mock',
          type: 'WALLET',
          account: `07790000${i}${Math.floor(Math.random() * 9)}`,
        })
        .expect(201);
    }
    expect((await alerts(s.userId)).map((a) => a.rule)).toContain('FREQUENT_LINK_CHANGES');

    await t.http
      .put('/v1/settings/roundup')
      .set(...bearer(s))
      .send({ multiplier: 1, weeklyCapCents: 2000, topupCents: 5000, paused: false })
      .expect(200);
    expect((await alerts(s.userId)).find((a) => a.rule === 'TOPUP_ABOVE_NORM')).toMatchObject({
      details: { topupCents: '5000' },
    });
  });

  it('compliance reviews, decides and exports alerts; ops cannot', async () => {
    const s = await verifiedUser(t, { idLast: '8' });
    await waitFor(async () => (await alerts(s.userId)).length > 0);
    const alert = (await alerts(s.userId))[0]!;
    const comp = await createAdmin(t, 'COMPLIANCE');
    const ops = await createAdmin(t, 'OPS');

    const queue = await t.http
      .get('/admin/v1/aml/alerts')
      .set(...comp.auth)
      .expect(200);
    expect(queue.body.alerts.find((a: { id: string }) => a.id === alert.id)).toMatchObject({
      rule: 'PEP_MATCH',
      userNameMasked: 'T***** M***',
    });
    await t.http
      .get('/admin/v1/aml/alerts')
      .set(...ops.auth)
      .expect(403);
    await t.http
      .post(`/admin/v1/aml/alerts/${alert.id}/decision`)
      .set(...ops.auth)
      .send({ status: 'DISMISSED', reason: 'Not my call to make' })
      .expect(403);

    await t.http
      .post(`/admin/v1/aml/alerts/${alert.id}/decision`)
      .set(...comp.auth)
      .send({ status: 'ESCALATED', reason: 'PEP: enhanced due diligence needed' })
      .expect(200);
    const exp = await t.http
      .post(`/admin/v1/aml/alerts/${alert.id}/export`)
      .set(...comp.auth)
      .send({ reason: 'Preparing STR for FIU submission' })
      .expect(200);
    expect(exp.body.subject).toMatchObject({
      userId: s.userId,
      fullName: 'Tendai Moyo',
      phone: s.phone.e164,
    });
    expect(exp.body.subject.nationalId).toMatch(/8$/);
    await t.http
      .post(`/admin/v1/aml/alerts/${alert.id}/decision`)
      .set(...comp.auth)
      .send({ status: 'REPORTED', reason: 'STR filed with the FIU, reference 123' })
      .expect(200);
    await t.http
      .post(`/admin/v1/aml/alerts/${alert.id}/decision`)
      .set(...comp.auth)
      .send({ status: 'DISMISSED', reason: 'already reported, final' })
      .expect(409);
    const actions = (await t.prisma.auditLog.findMany({ where: { entityId: alert.id } })).map(
      (a) => a.action,
    );
    expect(actions).toEqual(
      expect.arrayContaining(['AML_ALERT_ESCALATED', 'AML_ALERT_EXPORTED', 'AML_ALERT_REPORTED']),
    );
  });
});

describe('admin sign-in (token + authenticator code)', () => {
  it('requires the right token and a fresh code; codes cannot be replayed', async () => {
    const a = await createAdmin(t, 'OPS');
    const code = () => totpCode(a.totpSecret, totpStep());
    const signIn2 = (body: Record<string, string>) =>
      t.http
        .post('/admin/v1/auth/session')
        .send({ email: a.email, token: a.token, code: code(), ...body });

    // createAdmin already used the current code → replay refused.
    expect((await signIn2({})).status).toBe(401);
    expect((await signIn2({ token: 'rua_wrong-token-value' })).body.error.code).toBe(
      'ADMIN_SIGN_IN_FAILED',
    );
    expect((await signIn2({ code: '000000' === code() ? '111111' : '000000' })).status).toBe(401);
    // Next time step's code works (clock drift window), then can't be reused.
    const next = totpCode(a.totpSecret, totpStep() + 1n);
    const ok = await t.http
      .post('/admin/v1/auth/session')
      .send({ email: a.email, token: a.token, code: next });
    expect(ok.status).toBe(200);
    expect(ok.body.admin).toMatchObject({ email: a.email, role: 'OPS' });
    expect(
      (
        await t.http
          .post('/admin/v1/auth/session')
          .send({ email: a.email, token: a.token, code: next })
      ).status,
    ).toBe(401);
    // Locked out after 5 failed attempts (4 so far).
    expect((await signIn2({ code: '123456' })).status).toBe(401);
    expect((await signIn2({ code: '123456' })).status).toBe(429);
    expect(
      await t.prisma.auditLog.count({ where: { actorId: a.id, action: 'ADMIN_SIGN_IN_FAILED' } }),
    ).toBeGreaterThanOrEqual(3);
  });

  it('sessions: raw tokens and user tokens are not accepted; deactivation is immediate', async () => {
    const a = await createAdmin(t, 'OPS');
    await t.http
      .get('/admin/v1/me')
      .set(...a.auth)
      .expect(200);
    await t.http.get('/admin/v1/me').set('Authorization', `Bearer ${a.token}`).expect(401);
    const user = await signIn(t);
    await t.http
      .get('/admin/v1/me')
      .set(...bearer(user))
      .expect(401);
    await t.prisma.adminUser.update({ where: { id: a.id }, data: { active: false } });
    await t.http
      .get('/admin/v1/me')
      .set(...a.auth)
      .expect(401);
  });

  it('enforces the IP allowlist when configured', async () => {
    const locked = await createStack({ FUND_ID, ADMIN_IP_ALLOWLIST: '10.9.9.9' });
    try {
      const res = await locked.http
        .post('/admin/v1/auth/session')
        .send({ email: 'x@test.invalid', token: 'rua_xxxxxxxxxxxx', code: '123456' });
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('IP_NOT_ALLOWED');
    } finally {
      await locked.close();
    }
  });
});

describe('users, audit and support tickets', () => {
  it('search and view users masked; unmask needs a reason and is audited', async () => {
    const ops = await createAdmin(t, 'OPS');
    const ro = await createAdmin(t, 'READ_ONLY');
    const u = await investor();
    const byPhone = await t.http
      .get(`/admin/v1/users?q=${encodeURIComponent(u.s.phone.local)}`)
      .set(...ro.auth)
      .expect(200);
    expect(byPhone.body.users).toEqual([
      expect.objectContaining({ id: u.s.userId, nameMasked: 'T***** M***', kycTier: 1 }),
    ]);
    expect(JSON.stringify(byPhone.body)).not.toContain(u.s.phone.e164);
    expect(
      (await t.http.get(`/admin/v1/users?q=${u.s.userId}`).set(...ro.auth)).body.users,
    ).toHaveLength(1);
    await t.http
      .get('/admin/v1/users?q=ab')
      .set(...ro.auth)
      .expect(400);

    const detail = await t.http
      .get(`/admin/v1/users/${u.s.userId}`)
      .set(...ro.auth)
      .expect(200);
    expect(detail.body).toMatchObject({
      kycTier: 1,
      ledger: { unitsHeld: '20.000000' },
      sources: [expect.objectContaining({ status: 'ACTIVE' })],
    });
    expect(JSON.stringify(detail.body)).not.toContain('Tendai');

    await t.http
      .post(`/admin/v1/users/${u.s.userId}/unmask`)
      .set(...ro.auth)
      .send({ reason: 'Customer called about a payout' })
      .expect(403);
    const un = await t.http
      .post(`/admin/v1/users/${u.s.userId}/unmask`)
      .set(...ops.auth)
      .send({ reason: 'Customer called about a payout' })
      .expect(200);
    expect(un.body).toMatchObject({ fullName: 'Tendai Moyo', phone: u.s.phone.e164 });

    const audit = await t.http
      .get(`/admin/v1/audit?entityId=${u.s.userId}&action=USER_UNMASKED`)
      .set(...ops.auth)
      .expect(200);
    expect(audit.body.items[0]).toMatchObject({
      actorType: 'ADMIN',
      actorId: ops.id,
      after: { reason: 'Customer called about a payout' },
    });
    await t.http
      .get('/admin/v1/audit')
      .set(...ro.auth)
      .expect(403);
  });

  it('audit log pages backwards', async () => {
    const comp = await createAdmin(t, 'COMPLIANCE');
    const p1 = (
      await t.http
        .get('/admin/v1/audit')
        .set(...comp.auth)
        .expect(200)
    ).body;
    expect(p1.items.length).toBeGreaterThan(0);
    expect(p1.nextBefore).toBeTruthy();
    const p2 = (await t.http.get(`/admin/v1/audit?before=${p1.nextBefore}`).set(...comp.auth)).body;
    expect(BigInt(p2.items[0].id)).toBeLessThan(BigInt(p1.items.at(-1).id));
  });

  it('tickets: user opens, ops sees SLA status, replies and resolves', async () => {
    const s = await signIn(t);
    await acceptConsents(t, s);
    const created = await t.http
      .post('/v1/support/tickets')
      .set(...bearer(s))
      .send({ category: 'WITHDRAWAL', message: 'My withdrawal has not arrived yet' })
      .expect(201);
    expect(created.body).toMatchObject({
      status: 'OPEN',
      category: 'WITHDRAWAL',
      ackOverdue: false,
    });
    await t.http
      .post('/v1/support/tickets')
      .set(...bearer(s))
      .send({ category: 'NOPE', message: 'hello there' })
      .expect(400);

    // Make it look 2 days old: acknowledgement is overdue.
    await t.prisma.supportTicket.update({
      where: { id: created.body.id },
      data: { openedAt: new Date(Date.now() - 2 * 86_400_000) },
    });
    const ops = await createAdmin(t, 'OPS');
    const queue = await t.http
      .get('/admin/v1/tickets')
      .set(...ops.auth)
      .expect(200);
    expect(queue.body.tickets.find((x: { id: string }) => x.id === created.body.id)).toMatchObject({
      ackOverdue: true,
      userNameMasked: null,
    });
    expect(
      (await t.http.get('/admin/v1/overview').set(...ops.auth)).body.ticketsOverdue,
    ).toBeGreaterThanOrEqual(1);

    await t.http
      .post(`/admin/v1/tickets/${created.body.id}/reply`)
      .set(...ops.auth)
      .send({ message: 'We are checking with the fund.' })
      .expect(200);
    const resolved = await t.http
      .post(`/admin/v1/tickets/${created.body.id}/resolve`)
      .set(...ops.auth)
      .send({ reason: 'Payout confirmed by the fund today.' })
      .expect(200);
    expect(resolved.body).toMatchObject({ status: 'RESOLVED', ackOverdue: false });
    const mine = await t.http
      .get('/v1/support/tickets')
      .set(...bearer(s))
      .expect(200);
    expect(mine.body.tickets[0].messages.map((m: { from: string }) => m.from)).toEqual([
      'USER',
      'ADMIN',
      'ADMIN',
    ]);
    await t.http
      .post(`/admin/v1/tickets/${created.body.id}/reply`)
      .set(...ops.auth)
      .send({ message: 'late' })
      .expect(409);
  });
});

describe('queue health and requeue after a partner outage', () => {
  it('shows dead letters and requeues them (OPS only, reason, audited)', async () => {
    t.app.get(OutboxService).register('TEST_NOOP', async () => undefined);
    const msg = await t.prisma.outboxMessage.create({
      data: { kind: 'TEST_NOOP', refId: randomUUID(), status: 'FAILED', attempts: 10 },
    });
    const occurredAt = new Date().toISOString();
    const event = await t.prisma.webhookEvent.create({
      data: {
        source: 'WALLET',
        provider: 'mock',
        eventId: randomUUID(),
        type: 'UNKNOWN',
        payload: {},
        event: { eventId: 'x', type: 'UNKNOWN', occurredAt, rawType: 'test.outage' },
        status: 'FAILED',
        attempts: 5,
      },
    });
    const ops = await createAdmin(t, 'OPS');
    const viewer = await createAdmin(t, 'READ_ONLY');

    const queues = await t.http
      .get('/admin/v1/ops/queues')
      .set(...viewer.auth)
      .expect(200);
    expect(queues.body.outbox.failed).toBeGreaterThanOrEqual(1);
    expect(queues.body.webhooks.failed).toBeGreaterThanOrEqual(1);
    const overview = await t.http
      .get('/admin/v1/overview')
      .set(...ops.auth)
      .expect(200);
    expect(overview.body.outboxFailed).toBeGreaterThanOrEqual(1);

    const reason = { reason: 'Wallet partner outage resolved, retrying' };
    await t.http
      .post('/admin/v1/ops/requeue')
      .set(...viewer.auth)
      .send(reason)
      .expect(403);
    await t.http
      .post('/admin/v1/ops/requeue')
      .set(...ops.auth)
      .send({ reason: 'short' })
      .expect(400);
    const res = await t.http
      .post('/admin/v1/ops/requeue')
      .set(...ops.auth)
      .send(reason)
      .expect(200);
    expect(res.body.requeued.outbox).toBeGreaterThanOrEqual(1);

    await waitFor(
      async () =>
        (await t.prisma.outboxMessage.findUniqueOrThrow({ where: { id: msg.id } })).status ===
        'SENT',
    );
    await waitFor(
      async () =>
        (await t.prisma.webhookEvent.findUniqueOrThrow({ where: { id: event.id } })).status ===
        'IGNORED',
    );
    expect(
      await t.prisma.auditLog.findFirst({
        where: { actorId: ops.id, action: 'QUEUES_REQUEUED' },
      }),
    ).toMatchObject({ after: expect.objectContaining({ reason: reason.reason }) });
  });
});
