import { randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { weekKey } from '@roundup/domain';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { AlertNotifierService } from '../src/monitoring/alert-notifier.service.js';
import { AlertsService } from '../src/monitoring/alerts.service.js';
import { ClientErrorsService } from '../src/client-errors/client-errors.service.js';
import { createAdmin, createTestApp, type TestApp } from './helpers.js';

/**
 * Alert rules read global state (all batches, all queues), so this file has its own database.
 * Workers are off: nothing moves except what the tests write.
 */
let t: TestApp;
let alerts: AlertsService;
let notifier: AlertNotifierService;
let hook: Server;
const received: { text: string; alerts: { code: string; state: string }[] }[] = [];
let hookStatus = 200;

const HOUR = 3_600_000;
// Friday 5 March 2027, 09:00 Harare (SWEEP_CRON default) = 07:00 UTC.
const SWEEP_AT = new Date('2027-03-05T07:00:00Z');
const at = (hoursAfterSweep: number) => new Date(SWEEP_AT.getTime() + hoursAfterSweep * HOUR);
const WEEK = weekKey(SWEEP_AT, 'Africa/Harare');

beforeAll(async () => {
  hook = createServer((req, res) => {
    let body = '';
    req.on('data', (c: Buffer) => (body += c.toString()));
    req.on('end', () => {
      if (hookStatus === 200) received.push(JSON.parse(body));
      res.writeHead(hookStatus).end();
    });
  });
  await new Promise<void>((r) => hook.listen(0, '127.0.0.1', r));
  const { port } = hook.address() as AddressInfo;
  t = await createTestApp({
    DATABASE_URL: inject('monitoringDatabaseUrl'),
    WORKERS_ENABLED: 'false',
    METRICS_TOKEN: 'metrics-test-token',
    ALERT_CRASHES_PER_HOUR: '2',
    ALERT_WEBHOOK_URL: `http://127.0.0.1:${port}/hook`,
  });
  alerts = t.app.get(AlertsService);
  notifier = t.app.get(AlertNotifierService);
});
afterAll(async () => {
  await t.close();
  await new Promise((r) => hook.close(r));
});
beforeEach(async () => {
  received.length = 0;
  hookStatus = 200;
  await t.prisma.debitInstruction.deleteMany();
  await t.prisma.sweepBatch.deleteMany();
  await t.prisma.paymentSource.deleteMany();
  await t.prisma.user.deleteMany();
  await t.prisma.outboxMessage.deleteMany();
  await t.prisma.webhookEvent.deleteMany();
  await t.prisma.opsAlert.deleteMany();
  await t.prisma.clientError.deleteMany();
});

const codes = async (now: Date) => (await alerts.evaluate(now)).map((a) => a.code).sort();

async function linkedUser(linkedAt: Date) {
  const user = await t.prisma.user.create({
    data: { phoneEnc: 'enc:test', phoneHash: randomUUID(), kycTier: 1 },
  });
  const source = await t.prisma.paymentSource.create({
    data: {
      userId: user.id,
      type: 'WALLET',
      provider: 'MOCK',
      maskedAccount: '******1234',
      status: 'ACTIVE',
      linkedAt,
    },
  });
  return { user, source };
}

describe('alert rules', () => {
  it('a fresh install raises nothing', async () => {
    expect(await codes(at(2))).toEqual([]);
  });

  it('the weekly sweep: missing, stuck past its deadline, normal while waiting for retries', async () => {
    const { user, source } = await linkedUser(new Date('2027-02-01T00:00:00Z'));
    expect(await codes(at(0.5))).toEqual([]); // the job has an hour to start
    expect(await codes(at(2))).toEqual(['SWEEP_MISSING']);

    const batch = await t.prisma.sweepBatch.create({
      data: { weekKey: WEEK, scheduledFor: SWEEP_AT, status: 'DEBITING' },
    });
    const debit = await t.prisma.debitInstruction.create({
      data: {
        batchId: batch.id,
        userId: user.id,
        sourceId: source.id,
        amountCents: 150n,
        roundupPortionCents: 150n,
        idempotencyKey: `sweep:${batch.id}:${user.id}`,
        status: 'SENT',
        updatedAt: at(0),
      },
    });
    expect(await codes(at(2))).toEqual([]); // in progress, before the deadline
    const stuck = (await alerts.evaluate(at(7))).find((a) => a.code === 'SWEEP_STUCK');
    expect(stuck).toMatchObject({
      severity: 'critical',
      details: { weekKey: WEEK, status: 'DEBITING', debitsInFlight: 1 },
    });

    // Only a scheduled 24 h retry outstanding: expected, no alert.
    await t.prisma.debitInstruction.update({
      where: { id: debit.id },
      data: { status: 'RETRY_SCHEDULED', updatedAt: at(1) },
    });
    expect(await codes(at(7))).toEqual([]);
    await t.prisma.sweepBatch.update({ where: { id: batch.id }, data: { status: 'CLOSED' } });
    expect(await codes(at(30))).toEqual([]);
  });

  it('partner queues: dead letters, backlogs and stale requests', async () => {
    const now = new Date();
    await t.prisma.outboxMessage.create({
      data: { kind: 'WALLET_DEBIT', refId: randomUUID(), status: 'FAILED', attempts: 10 },
    });
    await t.prisma.outboxMessage.create({
      data: {
        kind: 'WALLET_DEBIT',
        refId: randomUUID(),
        nextAttemptAt: new Date(now.getTime() - HOUR),
      },
    });
    // Not yet due (a scheduled retry): never a backlog.
    await t.prisma.outboxMessage.create({
      data: {
        kind: 'WALLET_DEBIT',
        refId: randomUUID(),
        nextAttemptAt: new Date(now.getTime() + 20 * HOUR),
      },
    });
    await t.prisma.webhookEvent.create({
      data: {
        source: 'WALLET',
        provider: 'mock',
        eventId: randomUUID(),
        type: 'DEBIT_RESULT',
        payload: {},
        event: {},
        status: 'FAILED',
      },
    });
    const found = await alerts.evaluate(now);
    expect(found.map((a) => a.code).sort()).toEqual([
      'OUTBOX_BACKLOG',
      'OUTBOX_DEAD_LETTERS',
      'WEBHOOK_DEAD_LETTERS',
    ]);
    expect(found.find((a) => a.code === 'OUTBOX_BACKLOG')?.details).toEqual({ overdue: 1 });
  });
});

describe('alert notifications', () => {
  async function deadLetter() {
    return t.prisma.outboxMessage.create({
      data: { kind: 'FUND_SUBSCRIPTION', refId: randomUUID(), status: 'FAILED', attempts: 10 },
    });
  }

  it('fires once, reminds after ALERT_REPEAT_HOURS, and resolves', async () => {
    const msg = await deadLetter();
    const now = new Date();
    expect((await notifier.check(now)).map((n) => [n.code, n.state])).toEqual([
      ['OUTBOX_DEAD_LETTERS', 'FIRING'],
    ]);
    expect(received).toHaveLength(1);
    expect(received[0]!.text).toContain('[FIRING] CRITICAL OUTBOX_DEAD_LETTERS');
    expect(received[0]!.text).toContain('runbook: 2. Partner outage');

    expect(await notifier.check(new Date(now.getTime() + 5 * 60_000))).toEqual([]); // no spam
    expect((await notifier.check(new Date(now.getTime() + 4 * HOUR))).map((n) => n.state)).toEqual([
      'STILL_FIRING',
    ]);

    await t.prisma.outboxMessage.delete({ where: { id: msg.id } });
    expect((await notifier.check(new Date(now.getTime() + 5 * HOUR))).map((n) => n.state)).toEqual([
      'RESOLVED',
    ]);
    expect(received).toHaveLength(3);
    expect(
      await t.prisma.opsAlert.findUniqueOrThrow({ where: { code: 'OUTBOX_DEAD_LETTERS' } }),
    ).toMatchObject({ active: false });

    // Firing again later is a new incident.
    await deadLetter();
    expect((await notifier.check(new Date(now.getTime() + 6 * HOUR))).map((n) => n.state)).toEqual([
      'FIRING',
    ]);
  });

  it('a failed delivery is retried on the next run', async () => {
    await deadLetter();
    hookStatus = 500;
    const now = new Date();
    await notifier.check(now);
    expect(received).toHaveLength(0);
    hookStatus = 200;
    const retry = await notifier.check(new Date(now.getTime() + 5 * 60_000));
    expect(retry.map((n) => n.state)).toEqual(['FIRING']);
    expect(received).toHaveLength(1);
  });
});

describe('metrics and the console', () => {
  it('serves Prometheus metrics only with the token', async () => {
    await t.prisma.outboxMessage.create({
      data: { kind: 'WALLET_DEBIT', refId: randomUUID(), status: 'FAILED' },
    });
    await t.http.get('/v1/health').expect(200);
    await t.http.get('/metrics').expect(401);
    await t.http.get('/metrics').set('Authorization', 'Bearer wrong').expect(401);
    const res = await t.http
      .get('/metrics')
      .set('Authorization', 'Bearer metrics-test-token')
      .expect(200);
    expect(res.headers['content-type']).toContain('text/plain');
    expect(res.text).toContain(
      'roundup_alert_active{code="OUTBOX_DEAD_LETTERS",severity="critical"} 1',
    );
    expect(res.text).toContain('roundup_alert_active{code="SWEEP_STUCK",severity="critical"} 0');
    expect(res.text).toContain('roundup_queue_messages{queue="outbox",status="FAILED"} 1');
    expect(res.text).toMatch(
      /roundup_http_request_duration_seconds_count\{method="GET",route="\/v1\/health",status="200"\} \d+/,
    );
  });

  it('is disabled when no token is configured', async () => {
    const other = await createTestApp({
      DATABASE_URL: inject('monitoringDatabaseUrl'),
      WORKERS_ENABLED: 'false',
    });
    try {
      await other.http.get('/metrics').expect(404);
    } finally {
      await other.close();
    }
  });

  it('ops see active alerts with their runbook', async () => {
    await t.prisma.outboxMessage.create({
      data: { kind: 'WALLET_DEBIT', refId: randomUUID(), status: 'FAILED' },
    });
    await notifier.check();
    const viewer = await createAdmin(t, 'READ_ONLY');
    const res = await t.http
      .get('/admin/v1/ops/alerts')
      .set(...viewer.auth)
      .expect(200);
    expect(res.body.alerts).toEqual([
      expect.objectContaining({
        code: 'OUTBOX_DEAD_LETTERS',
        severity: 'critical',
        runbook: '2. Partner outage',
        since: expect.any(String),
      }),
    ]);
    await t.http.get('/admin/v1/ops/alerts').expect(401);
  });
});

describe('app crash reports', () => {
  const crash = (over: Record<string, unknown> = {}) =>
    t.http.post('/v1/client-errors').send({
      message: 'TypeError: undefined is not an object (evaluating me.limits)',
      stack:
        'TypeError: undefined is not an object\n    at HomeScreen (src/app/(tabs)/home.tsx:42:13)\n    at render (react.js:1:1)',
      fatal: true,
      appVersion: '1.0.0',
      platform: 'android',
      osVersion: '13',
      route: '/(tabs)/home',
      installId: 'rn-0123',
      ...over,
    });

  it('stores reports scrubbed of personal data, grouped by cause, for ops', async () => {
    await crash().expect(202);
    await crash({ message: 'TypeError: undefined is not an object (evaluating me.limits)' }).expect(
      202,
    );
    await crash({
      message: 'Network request failed for +263771234567 tendai@example.com',
      stack: undefined,
      fatal: false,
      installId: 'rn-other',
    }).expect(202);
    await crash({ platform: 'symbian' }).expect(400);

    const stored = await t.prisma.clientError.findMany();
    expect(JSON.stringify(stored)).not.toMatch(/771234567|tendai@|rn-0123/);

    const viewer = await createAdmin(t, 'READ_ONLY');
    const res = await t.http
      .get('/admin/v1/app-errors')
      .set(...viewer.auth)
      .expect(200);
    expect(res.body.groups).toHaveLength(2);
    expect(res.body.groups[0]).toMatchObject({
      count: 2,
      fatal: 2,
      installs: 1,
      versions: ['1.0.0'],
    });
    const detail = await t.http
      .get(`/admin/v1/app-errors/${res.body.groups[0].fingerprint}`)
      .set(...viewer.auth)
      .expect(200);
    expect(detail.body.stack).toContain('home.tsx:42:13');
    await t.http.get('/admin/v1/app-errors').expect(401);
  });

  it('a crash spike raises APP_CRASHES; old reports are pruned after 90 days', async () => {
    for (let i = 0; i < 3; i++) await crash().expect(202);
    expect((await alerts.evaluate()).map((a) => a.code)).toContain('APP_CRASHES');
    await t.prisma.clientError.updateMany({
      data: { receivedAt: new Date(Date.now() - 91 * 86_400_000) },
    });
    expect(await t.app.get(ClientErrorsService).prune()).toBe(3);
  });

  it('rate-limits reports per IP', async () => {
    let limited = false;
    for (let i = 0; i < 40 && !limited; i++) limited = (await crash()).status === 429;
    expect(limited).toBe(true);
  });
});
