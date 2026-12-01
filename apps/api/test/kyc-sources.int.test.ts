import { randomUUID } from 'node:crypto';
import { postRoundUpAccrued } from '@roundup/domain';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LedgerService } from '../src/ledger/ledger.service.js';
import {
  acceptConsents,
  bearer,
  createAdmin,
  createStack,
  type Session,
  setPinAndGetToken,
  signIn,
  type Stack,
  testIdNumber,
  verifiedUser,
  waitFor,
} from './helpers.js';

let t: Stack;
beforeAll(async () => {
  t = await createStack();
});
afterAll(() => t.close());

const kycCase = (userId: string) =>
  t.prisma.kycCase.findFirstOrThrow({ where: { userId }, orderBy: { createdAt: 'desc' } });
const tierOf = async (userId: string) =>
  (await t.prisma.user.findUniqueOrThrow({ where: { id: userId } })).kycTier;

async function link(s: Session, account = '0771234567') {
  const start = await t.http
    .post('/v1/sources')
    .set(...bearer(s))
    .send({ provider: 'mock', type: 'WALLET', account });
  return start;
}

async function linkAndConfirm(s: Session, account = '0771234567') {
  const start = await link(s, account);
  expect(start.status).toBe(201);
  const res = await t.http
    .post(`/v1/sources/${start.body.id}/confirm`)
    .set(...bearer(s))
    .expect(200);
  return res.body as { id: string; status: string; maskedAccount: string };
}

/** Upload both tier 2 documents through presigned URLs; returns their upload ids. */
async function uploadDocuments(s: Session) {
  const ids: string[] = [];
  for (const kind of ['ID_IMAGE', 'SELFIE']) {
    const up = await t.http
      .post('/v1/kyc/uploads')
      .set(...bearer(s))
      .send({ kind, contentType: 'image/jpeg' })
      .expect(201);
    const put = await fetch(up.body.url, {
      method: 'PUT',
      headers: up.body.headers,
      body: Buffer.from('fake-jpeg'),
    });
    expect(put.status).toBe(200);
    ids.push(up.body.uploadId);
  }
  return { idImageUploadId: ids[0]!, selfieUploadId: ids[1]! };
}

describe('KYC', () => {
  it('tier 1: ID number check approved by the provider → tier 1 and US$100/month', async () => {
    const s = await verifiedUser(t);
    expect(await tierOf(s.userId)).toBe(1);
    const status = await t.http
      .get('/v1/kyc')
      .set(...bearer(s))
      .expect(200);
    expect(status.body).toMatchObject({
      kycTier: 1,
      monthlyInvestmentLimitCents: 10_000,
      monthlyInvestmentLimitDisplay: 'US$100.00',
      latestCase: { status: 'APPROVED', requestedTier: 1 },
    });
    await waitFor(async () => t.sms.lastTo(s.phone.e164, 'KYC_RESULT')?.vars.status === 'APPROVED');
  });

  it('tier 2: ID image + selfie via presigned uploads → tier 2 and US$1,000/month', async () => {
    const s = await signIn(t);
    const docs = await uploadDocuments(s);
    await t.http
      .post('/v1/kyc')
      .set(...bearer(s))
      .send({ fullName: 'Rudo Chikwanha', dob: '1988-02-29', idNumber: testIdNumber('3'), ...docs })
      .expect(202);
    await waitFor(async () => (await kycCase(s.userId)).status === 'APPROVED');
    expect(await tierOf(s.userId)).toBe(2);
    const c = await kycCase(s.userId);
    expect(c.idImageRefEnc?.startsWith('enc:v1:')).toBe(true);
    expect((await t.http.get('/v1/kyc').set(...bearer(s))).body.monthlyInvestmentLimitDisplay).toBe(
      'US$1,000.00',
    );

    // Uploads are single-use.
    const reuse = await t.http
      .post('/v1/kyc')
      .set(...bearer(s))
      .send({
        fullName: 'Rudo Chikwanha',
        dob: '1988-02-29',
        idNumber: testIdNumber('3'),
        ...docs,
      });
    expect(reuse.status).toBe(409); // already approved at tier 2
  });

  it('upgrades a tier 1 user to tier 2', async () => {
    const s = await verifiedUser(t);
    const docs = await uploadDocuments(s);
    await t.http
      .post('/v1/kyc')
      .set(...bearer(s))
      .send({ fullName: 'Tendai Moyo', dob: '1990-04-12', idNumber: testIdNumber('1'), ...docs })
      .expect(202);
    await waitFor(async () => (await tierOf(s.userId)) === 2);
  });

  it('rejects uploads belonging to another user', async () => {
    const owner = await signIn(t);
    const docs = await uploadDocuments(owner);
    const thief = await signIn(t);
    const res = await t.http
      .post('/v1/kyc')
      .set(...bearer(thief))
      .send({ fullName: 'Someone Else', dob: '1990-01-01', idNumber: testIdNumber('1'), ...docs })
      .expect(400);
    expect(res.body.error.code).toBe('VALIDATION_FAILED');
  });

  it('rejects under-18s (and audits the attempt)', async () => {
    const s = await signIn(t);
    const today = new Date();
    const dob = `${today.getUTCFullYear() - 17}-01-01`;
    const res = await t.http
      .post('/v1/kyc')
      .set(...bearer(s))
      .send({ fullName: 'Young Person', dob, idNumber: testIdNumber('1') })
      .expect(422);
    expect(res.body.error.code).toBe('UNDERAGE');
    expect(await t.prisma.kycCase.count({ where: { userId: s.userId } })).toBe(0);
    expect(
      await t.prisma.auditLog.count({
        where: { actorId: s.userId, action: 'KYC_UNDERAGE_REJECTED' },
      }),
    ).toBe(1);
  });

  it('provider rejection leaves the user at tier 0', async () => {
    const s = await verifiedUser(t, { idLast: '0', waitForStatus: 'REJECTED' });
    expect(await tierOf(s.userId)).toBe(0);
    expect((await kycCase(s.userId)).resultReason).toBe('ID_NOT_VERIFIED');
    await waitFor(async () => t.sms.lastTo(s.phone.e164, 'KYC_RESULT')?.vars.status === 'REJECTED');
  });

  it('one verification at a time', async () => {
    const s = await verifiedUser(t, { idLast: '9', waitForStatus: 'NEEDS_REVIEW' });
    const again = await t.http
      .post('/v1/kyc')
      .set(...bearer(s))
      .send({ fullName: 'Tendai Moyo', dob: '1990-04-12', idNumber: testIdNumber('1') })
      .expect(409);
    expect(again.body.error.code).toBe('KYC_IN_PROGRESS');
  });

  it('stores the ID number encrypted and never in the audit log', async () => {
    const s = await signIn(t);
    const idNumber = testIdNumber('1');
    await acceptConsents(t, s);
    await t.http
      .post('/v1/kyc')
      .set(...bearer(s))
      .send({ fullName: 'Tendai Moyo', dob: '1990-04-12', idNumber })
      .expect(202);
    const c = await kycCase(s.userId);
    const plain = idNumber.replace(/[^0-9A-Z]/gi, '');
    expect(c.idNumberEnc?.startsWith('enc:v1:')).toBe(true);
    expect(JSON.stringify(c)).not.toContain(plain);
    const audit = await t.prisma.auditLog.findMany({
      where: { OR: [{ actorId: s.userId }, { entityId: c.id }] },
    });
    expect(
      JSON.stringify(audit, (_k, v) => (typeof v === 'bigint' ? v.toString() : v)),
    ).not.toContain(plain);
  });

  it('flags the same identity on a second account for compliance', async () => {
    const idNumber = testIdNumber('1');
    for (let i = 0; i < 2; i++) {
      const s = await signIn(t);
      await t.http
        .post('/v1/kyc')
        .set(...bearer(s))
        .send({ fullName: 'Same Person', dob: '1990-04-12', idNumber })
        .expect(202);
      if (i === 1) {
        await waitFor(
          async () =>
            (await t.prisma.amlAlert.count({
              where: { userId: s.userId, rule: 'DUPLICATE_IDENTITY' },
            })) === 1,
        );
      }
    }
  });
});

describe('admin KYC review queue', () => {
  it('ops reviews a NEEDS_REVIEW case: masked queue, audited unmask, approve → tier', async () => {
    const s = await verifiedUser(t, { idLast: '9', waitForStatus: 'NEEDS_REVIEW' });
    expect(await tierOf(s.userId)).toBe(0);
    const ops = await createAdmin(t, 'OPS');
    const c = await kycCase(s.userId);

    const queue = await t.http
      .get('/admin/v1/kyc/queue')
      .set(...ops.auth)
      .expect(200);
    const item = queue.body.cases.find((x: { id: string }) => x.id === c.id);
    expect(item).toMatchObject({
      status: 'NEEDS_REVIEW',
      fullNameMasked: 'T***** M***',
      birthYear: 1990,
      hasDocuments: false,
    });
    expect(item.idNumberMasked).toMatch(/^\*+\d9$/);
    expect(JSON.stringify(queue.body)).not.toContain('Tendai');

    await t.http
      .post(`/admin/v1/kyc/${c.id}/unmask`)
      .set(...ops.auth)
      .send({ reason: 'short' })
      .expect(400);
    const unmasked = await t.http
      .post(`/admin/v1/kyc/${c.id}/unmask`)
      .set(...ops.auth)
      .send({ reason: 'Comparing selfie with ID for review' })
      .expect(200);
    expect(unmasked.body).toMatchObject({ fullName: 'Tendai Moyo', dob: '1990-04-12' });
    expect(
      await t.prisma.auditLog.findFirst({
        where: { action: 'KYC_UNMASKED', actorId: ops.id, entityId: c.id },
      }),
    ).toMatchObject({
      actorType: 'ADMIN',
      after: { reason: 'Comparing selfie with ID for review' },
    });

    const decided = await t.http
      .post(`/admin/v1/kyc/${c.id}/decision`)
      .set(...ops.auth)
      .send({ decision: 'APPROVED', reason: 'Selfie matches ID on manual check' })
      .expect(200);
    expect(decided.body.status).toBe('APPROVED');
    expect(await tierOf(s.userId)).toBe(1);
    const row = await kycCase(s.userId);
    expect(row).toMatchObject({
      reviewedBy: ops.id,
      resultReason: 'Selfie matches ID on manual check',
    });
    expect(
      await t.prisma.auditLog.findFirst({ where: { action: 'KYC_APPROVED', actorId: ops.id } }),
    ).toMatchObject({
      before: { status: 'NEEDS_REVIEW', kycTier: 0 },
      after: { status: 'APPROVED', kycTier: 1 },
    });

    // Decisions apply only to cases awaiting review.
    const twice = await t.http
      .post(`/admin/v1/kyc/${c.id}/decision`)
      .set(...ops.auth)
      .send({ decision: 'REJECTED', reason: 'changed my mind' })
      .expect(409);
    expect(twice.body.error.code).toBe('KYC_NOT_IN_REVIEW');
  });

  it('compliance can reject a case under review', async () => {
    const s = await verifiedUser(t, { idLast: '9', waitForStatus: 'NEEDS_REVIEW' });
    const comp = await createAdmin(t, 'COMPLIANCE');
    const c = await kycCase(s.userId);
    await t.http
      .post(`/admin/v1/kyc/${c.id}/decision`)
      .set(...comp.auth)
      .send({ decision: 'REJECTED', reason: 'Selfie does not match ID' })
      .expect(200);
    expect(await tierOf(s.userId)).toBe(0);
  });

  it('enforces admin auth and roles', async () => {
    await t.http.get('/admin/v1/kyc/queue').expect(401);
    const user = await signIn(t);
    await t.http
      .get('/admin/v1/kyc/queue')
      .set(...bearer(user))
      .expect(401);
    await t.http
      .get('/admin/v1/kyc/queue')
      .set('Authorization', 'Bearer rua_not-a-real-token')
      .expect(401);

    const ro = await createAdmin(t, 'READ_ONLY');
    await t.http
      .get('/admin/v1/kyc/queue')
      .set(...ro.auth)
      .expect(200);
    const id = randomUUID();
    const res = await t.http
      .post(`/admin/v1/kyc/${id}/decision`)
      .set(...ro.auth)
      .send({ decision: 'APPROVED', reason: 'not allowed' })
      .expect(403);
    expect(res.body.error.code).toBe('ROLE_FORBIDDEN');
    await t.http
      .post(`/admin/v1/kyc/${id}/unmask`)
      .set(...ro.auth)
      .send({ reason: 'curious about this user' })
      .expect(403);

    const admin = await createAdmin(t, 'ADMIN');
    await t.http
      .post(`/admin/v1/kyc/${id}/decision`)
      .set(...admin.auth)
      .send({ decision: 'APPROVED', reason: 'ok ok' })
      .expect(404);

    await t.prisma.adminUser.update({ where: { id: ro.id }, data: { active: false } });
    await t.http
      .get('/admin/v1/kyc/queue')
      .set(...ro.auth)
      .expect(401);
    // Admin routes are not reachable under the user API prefix.
    await t.http
      .get('/v1/admin/v1/kyc/queue')
      .set(...admin.auth)
      .expect(404);
  });
});

describe('payment sources', () => {
  it('M4 acceptance: a user whose KYC was rejected cannot link a source', async () => {
    const s = await verifiedUser(t, { idLast: '0', waitForStatus: 'REJECTED' });
    const res = await link(s);
    expect(res.status).toBe(403);
    expect(res.body.error).toMatchObject({ code: 'KYC_REQUIRED', kycTier: 0, requiredTier: 1 });
    expect(await t.prisma.paymentSource.count({ where: { userId: s.userId } })).toBe(0);
  });

  it('tier rules: tier 0 cannot link; tier 1 can; a higher configured minimum blocks tier 1', async () => {
    const unverified = await signIn(t);
    await acceptConsents(t, unverified);
    expect((await link(unverified)).body.error.code).toBe('KYC_REQUIRED');

    const tier1 = await verifiedUser(t);
    expect((await link(tier1)).status).toBe(201);

    const strict = await createStack({ MIN_INVEST_TIER: '2' });
    try {
      const u = await verifiedUser(strict);
      const r = await strict.http
        .post('/v1/sources')
        .set(...bearer(u))
        .send({ provider: 'mock', type: 'WALLET', account: '0771230000' });
      expect(r.status).toBe(403);
      expect(r.body.error).toMatchObject({ code: 'KYC_REQUIRED', kycTier: 1, requiredTier: 2 });
    } finally {
      await strict.close();
    }
  });

  it('requires the current consents', async () => {
    const s = await signIn(t);
    await t.http
      .post('/v1/kyc')
      .set(...bearer(s))
      .send({ fullName: 'Tendai Moyo', dob: '1990-04-12', idNumber: testIdNumber('1') })
      .expect(202);
    await waitFor(async () => (await tierOf(s.userId)) === 1);
    const res = await link(s);
    expect(res.status).toBe(403);
    expect(res.body.error).toMatchObject({
      code: 'CONSENTS_REQUIRED',
      missing: ['TERMS', 'RISK', 'DATA'],
    });
  });

  it('links with partner-confirmed consent and mandate; stores their refs', async () => {
    const s = await verifiedUser(t);
    const start = await link(s, '077 123 4567');
    expect(start.status).toBe(201);
    expect(start.body).toMatchObject({
      status: 'PENDING_CONSENT',
      maskedAccount: '*********4567',
      provider: 'MOCK',
    });
    expect(start.body.redirectUrl).toContain(start.body.flowId);

    const confirmed = await t.http
      .post(`/v1/sources/${start.body.id}/confirm`)
      .set(...bearer(s))
      .expect(200);
    expect(confirmed.body).toMatchObject({ status: 'ACTIVE', nameCheck: 'MATCHED' });
    // Confirm is idempotent.
    await t.http
      .post(`/v1/sources/${start.body.id}/confirm`)
      .set(...bearer(s))
      .expect(200);

    const row = await t.prisma.paymentSource.findUniqueOrThrow({
      where: { id: start.body.id },
      include: { consent: true, mandate: true },
    });
    expect(row.partnerRef).toMatch(/^src_/);
    expect(row.consent).toMatchObject({
      type: 'TXN_READ',
      partnerRef: expect.stringMatching(/^cns_/),
    });
    expect(row.mandate).toMatchObject({
      type: 'DEBIT_MANDATE',
      partnerRef: expect.stringMatching(/^mdt_/),
    });
    expect(row.accountEnc?.startsWith('enc:v1:')).toBe(true);
    expect(JSON.stringify(row)).not.toContain('771234567');

    const list = await t.http
      .get('/v1/sources')
      .set(...bearer(s))
      .expect(200);
    expect(list.body.sources).toEqual([
      expect.objectContaining({ id: start.body.id, status: 'ACTIVE' }),
    ]);
    expect(JSON.stringify(list.body)).not.toContain('accountEnc');

    const actions = (
      await t.prisma.auditLog.findMany({ where: { actorId: s.userId }, select: { action: true } })
    ).map((a) => a.action);
    expect(actions).toEqual(expect.arrayContaining(['SOURCE_LINK_STARTED', 'SOURCE_LINKED']));
  });

  it('name on the account must match the KYC name; no name from the partner → review', async () => {
    const s = await verifiedUser(t);
    // Mock wallet: 077 000 0098 belongs to someone else.
    const other = await link(s, '0770000098');
    const res = await t.http
      .post(`/v1/sources/${other.body.id}/confirm`)
      .set(...bearer(s))
      .expect(422);
    expect(res.body.error.code).toBe('NAME_MISMATCH');
    expect(
      await t.prisma.paymentSource.findUniqueOrThrow({ where: { id: other.body.id } }),
    ).toMatchObject({ status: 'REVOKED', nameCheck: 'MISMATCHED' });
    expect(await t.prisma.amlAlert.findFirst({ where: { userId: s.userId } })).toMatchObject({
      rule: 'SOURCE_NAME_MISMATCH',
    });
    expect(
      await t.prisma.auditLog.count({
        where: { entityId: other.body.id, action: 'SOURCE_NAME_MISMATCH' },
      }),
    ).toBe(1);

    // 077 000 0097: the wallet shares no holder name → linked, flagged for compliance review.
    const unverified = await linkAndConfirm(s, '0770000097');
    expect(unverified).toMatchObject({ status: 'ACTIVE', nameCheck: 'UNVERIFIED' });
    expect(
      await t.prisma.amlAlert.findFirst({
        where: { userId: s.userId, rule: 'SOURCE_NAME_UNVERIFIED' },
      }),
    ).toMatchObject({ details: { sourceId: unverified.id } });
  });

  it('rejects linking the same account twice', async () => {
    const s = await verifiedUser(t);
    await linkAndConfirm(s, '0779990001');
    const again = await link(s, '+263779990001');
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('SOURCE_EXISTS');
  });

  it('linked sources receive their webhook transactions', async () => {
    const s = await verifiedUser(t);
    const src = await linkAndConfirm(s, '0779990002');
    const row = await t.prisma.paymentSource.findUniqueOrThrow({ where: { id: src.id } });
    await t.mock.inject({
      method: 'POST',
      url: `/mock/wallet/sources/${row.partnerRef}/transactions`,
      payload: {
        transactions: [{ amountCents: 260 }, { amountCents: 1230 }],
        duplicateDeliveryRate: 0,
        duplicateTransactionRate: 0,
      },
    });
    await waitFor(
      async () =>
        (await t.prisma.partnerTransactionEvent.count({ where: { sourceId: src.id } })) === 2,
    );
  });

  it('unlink requires PIN, revokes at the partner, and cancels pending round-ups with ledger reversal', async () => {
    const s = await verifiedUser(t);
    const src = await linkAndConfirm(s, '0779990003');
    const row = await t.prisma.paymentSource.findUniqueOrThrow({ where: { id: src.id } });

    // Simulate two pending round-ups (accrual arrives in M5) with their ledger memo postings.
    const ledger = t.app.get(LedgerService);
    for (const cents of [40n, 70n]) {
      const evt = await t.prisma.partnerTransactionEvent.create({
        data: { partner: 'MOCK', partnerEventId: `txn-${randomUUID()}`, sourceId: src.id, raw: {} },
      });
      await t.prisma.$transaction(async (tx) => {
        const r = await tx.roundUp.create({
          data: {
            userId: s.userId,
            sourceId: src.id,
            txnEventId: evt.id,
            txnAmountCents: 260n,
            roundupCents: cents,
            multiplier: 1,
            weekKey: '2026-W48',
          },
        });
        await ledger.post(
          tx,
          postRoundUpAccrued(
            { journalId: randomUUID(), refType: 'ROUNDUP', refId: r.id },
            s.userId,
            cents,
          ),
        );
      });
    }
    const pending = () =>
      t.prisma.$transaction((tx) => ledger.balance(tx, 'USER', s.userId, 'PENDING_ROUNDUPS'));
    expect(await pending()).toBe(110n);

    await t.http
      .delete(`/v1/sources/${src.id}`)
      .set(...bearer(s))
      .expect(401);
    const pinToken = await setPinAndGetToken(t, s);
    const res = await t.http
      .delete(`/v1/sources/${src.id}`)
      .set(...bearer(s))
      .set('X-PIN-Token', pinToken)
      .expect(200);
    expect(res.body.status).toBe('REVOKED');

    expect(await pending()).toBe(0n);
    expect(await t.prisma.roundUp.count({ where: { sourceId: src.id, status: 'CANCELLED' } })).toBe(
      2,
    );
    const consents = await t.prisma.consent.findMany({
      where: { id: { in: [row.consentId!, row.mandateId!] } },
    });
    expect(consents.every((c) => c.revokedAt !== null)).toBe(true);
    // Partner side is revoked too: a debit on the old mandate is rejected.
    expect(t.mock.state.sources.get(row.partnerRef!)?.active).toBe(false);
    expect(
      await t.prisma.auditLog.findFirst({ where: { action: 'SOURCE_UNLINKED', entityId: src.id } }),
    ).toMatchObject({
      after: { status: 'REVOKED', cancelledRoundUps: 2, cancelledCents: '110' },
    });
  });

  it('consent revoked at the partner revokes the source', async () => {
    const s = await verifiedUser(t);
    const src = await linkAndConfirm(s, '0779990004');
    const row = await t.prisma.paymentSource.findUniqueOrThrow({ where: { id: src.id } });
    await t.mock.inject({
      method: 'POST',
      url: `/mock/wallet/sources/${row.partnerRef}/revoke-consent`,
    });
    await waitFor(
      async () =>
        (await t.prisma.paymentSource.findUniqueOrThrow({ where: { id: src.id } })).status ===
        'REVOKED',
    );
    expect(
      await t.prisma.auditLog.findFirst({
        where: { action: 'SOURCE_REVOKED_BY_PARTNER', entityId: src.id },
      }),
    ).toMatchObject({
      actorType: 'SYSTEM',
    });
  });

  it('raises an AML alert above 3 active sources', async () => {
    const s = await verifiedUser(t);
    for (const n of ['11', '12', '13']) await linkAndConfirm(s, `07799901${n}`);
    expect(await t.prisma.amlAlert.count({ where: { userId: s.userId } })).toBe(0);
    await linkAndConfirm(s, '0779990114');
    expect(await t.prisma.amlAlert.findFirst({ where: { userId: s.userId } })).toMatchObject({
      rule: 'MANY_SOURCES',
      details: { activeSources: 4 },
    });
  });

  it("can't touch someone else's source", async () => {
    const a = await verifiedUser(t);
    const src = await linkAndConfirm(a, '0779990005');
    const b = await signIn(t);
    await t.http
      .post(`/v1/sources/${src.id}/confirm`)
      .set(...bearer(b))
      .expect(404);
    await t.http
      .post('/v1/sources/not-a-uuid/confirm')
      .set(...bearer(b))
      .expect(404);
  });

  it('unknown providers are rejected', async () => {
    const s = await verifiedUser(t);
    const res = await t.http
      .post('/v1/sources')
      .set(...bearer(s))
      .send({ provider: 'ecocash', type: 'WALLET', account: '0771234567' });
    expect(res.status).toBe(400);
  });
});
