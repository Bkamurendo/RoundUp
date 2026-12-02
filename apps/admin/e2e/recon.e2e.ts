/**
 * M8 acceptance, end to end in a real browser:
 * "an injected mismatch in mock statements appears as a break in admin".
 *
 * Starts mock partners, the API and the built admin console on their own ports against a fresh
 * database (`<DATABASE_URL>_e2e`), drives a user from sign-up to an invested sweep, injects a
 * statement mismatch at the mock fund, then signs in to the console (token + authenticator code),
 * runs reconciliation from the page and checks the break is shown.
 *
 * Run: pnpm build && pnpm --filter @roundup/admin e2e   (needs local Postgres + Redis)
 */
import { type ChildProcess, execFileSync, spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { totpCode, totpStep } from '../../api/src/admin/totp';

const ROOT = resolve(__dirname, '../../..');
const API = 'http://127.0.0.1:4400';
const MOCK = 'http://127.0.0.1:4500';
const CONSOLE = 'http://127.0.0.1:3300';
const SHOT = process.env.E2E_SCREENSHOT ?? resolve(ROOT, 'apps/admin/e2e/recon-break.png');

const baseDb = process.env.DATABASE_URL ?? 'postgresql://roundup:roundup@localhost:5432/roundup';
const dbUrl = new URL(baseDb);
dbUrl.pathname = `${dbUrl.pathname}_e2e`;

const env: NodeJS.ProcessEnv = {
  ...process.env,
  APP_NAME: 'RoundUp',
  NODE_ENV: 'development',
  DATABASE_URL: dbUrl.toString(),
  REDIS_URL: process.env.REDIS_URL ?? 'redis://localhost:6379',
  JWT_ACCESS_SECRET: 'e2e-access-secret',
  JWT_REFRESH_SECRET: 'e2e-refresh-secret',
  DATA_ENCRYPTION_KEY: 'e2e-encryption-key',
  WEBHOOK_SHARED_SECRET: 'e2e-webhook-secret',
  API_PORT: '4400',
  MOCK_PARTNERS_PORT: '4500',
  MOCK_PARTNERS_URL: MOCK,
  API_WEBHOOK_URL: `${API}/v1/webhooks`,
  ADMIN_API_URL: API,
  NOTIFICATION_ADAPTER: 'mock',
  QUEUE_PREFIX: `roundup-e2e-${Date.now()}`,
  MOCK_DEBIT_DELAY_MS: '200',
  MOCK_ORDER_DELAY_MS: '200',
  MOCK_PAYOUT_DELAY_MS: '200',
  MOCK_KYC_DELAY_MS: '200',
};

const procs: ChildProcess[] = [];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const log = (m: string) => console.warn(`[e2e] ${m}`);

async function until<T>(
  what: string,
  fn: () => Promise<T | undefined | false>,
  ms = 30_000,
): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    try {
      const v = await fn();
      if (v) return v;
    } catch {
      /* not ready yet */
    }
    if (Date.now() > end) throw new Error(`timed out: ${what}`);
    await sleep(250);
  }
}

async function json<T = Record<string, unknown>>(
  url: string,
  init: RequestInit = {},
  expect = 200,
): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: { 'content-type': 'application/json', ...(init.headers ?? {}) },
  });
  const body = (await res.json().catch(() => ({}))) as T;
  if (res.status !== expect)
    throw new Error(`${init.method ?? 'GET'} ${url} → ${res.status} ${JSON.stringify(body)}`);
  return body;
}

function start(name: string, cmd: string, args: string[], cwd: string) {
  const p = spawn(cmd, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
  p.stderr?.on(
    'data',
    (d: Buffer) => process.env.E2E_VERBOSE && process.stderr.write(`[${name}] ${d}`),
  );
  p.stdout?.on(
    'data',
    (d: Buffer) => process.env.E2E_VERBOSE && process.stdout.write(`[${name}] ${d}`),
  );
  procs.push(p);
}

function prepareDatabase() {
  const admin = new URL(baseDb);
  const name = dbUrl.pathname.slice(1);
  execFileSync(
    'psql',
    [admin.toString(), '-qc', `DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`],
    { stdio: 'ignore' },
  );
  execFileSync('psql', [admin.toString(), '-qc', `CREATE DATABASE "${name}"`], { stdio: 'ignore' });
  const api = resolve(ROOT, 'apps/api');
  execFileSync('pnpm', ['exec', 'prisma', 'migrate', 'deploy'], { cwd: api, env, stdio: 'ignore' });
  execFileSync('pnpm', ['exec', 'tsx', 'prisma/seed.ts'], { cwd: api, env, stdio: 'ignore' });
}

function createAdmin(): { email: string; token: string; secret: string } {
  const email = `ops-e2e-${Date.now()}@example.invalid`;
  const res = spawnSync(
    'pnpm',
    [
      'exec',
      'tsx',
      'src/admin/create-admin.ts',
      '--email',
      email,
      '--name',
      'E2E Ops',
      '--role',
      'OPS',
    ],
    {
      cwd: resolve(ROOT, 'apps/api'),
      env,
      encoding: 'utf8',
    },
  );
  // The script prints the one-time credentials to stderr.
  const all = `${res.stdout ?? ''}\n${res.stderr ?? ''}`;
  const token = /token:\s+(rua_[A-Za-z0-9_-]+)/.exec(all)?.[1];
  const secret = /secret=([A-Z2-7]+)/.exec(all)?.[1];
  if (!token || !secret) throw new Error('could not parse admin credentials');
  return { email, token, secret };
}

async function main() {
  log(`database ${dbUrl.pathname.slice(1)}`);
  prepareDatabase();
  start('mock', 'node', ['dist/main.js'], resolve(ROOT, 'apps/mock-partners'));
  start('api', 'node', ['dist/main.js'], resolve(ROOT, 'apps/api'));
  start(
    'admin',
    'pnpm',
    ['exec', 'next', 'start', '-p', '3300', '-H', '127.0.0.1'],
    resolve(ROOT, 'apps/admin'),
  );
  await until('mock up', () => fetch(`${MOCK}/health`).then((r) => r.ok));
  await until('api up', () => fetch(`${API}/v1/health`).then((r) => r.ok));
  await until('console up', () => fetch(`${CONSOLE}/login`).then((r) => r.ok), 60_000);
  log('stack up');

  // ---- An ops admin, signed in via the API too (to trigger the sweep) ----
  const ops = createAdmin();
  const apiSession = await json<{ session: string }>(`${API}/admin/v1/auth/session`, {
    method: 'POST',
    body: JSON.stringify({
      email: ops.email,
      token: ops.token,
      code: totpCode(ops.secret, totpStep()),
    }),
  });
  const adminAuth = { authorization: `Bearer ${apiSession.session}` };

  // ---- A user: sign up, consents, KYC, link wallet, spend, top-up ----
  const local = `0775${String(Math.floor(Math.random() * 1e6)).padStart(6, '0')}`;
  const e164 = `+26377${local.slice(3)}`;
  await json(
    `${API}/v1/auth/otp/request`,
    { method: 'POST', body: JSON.stringify({ phone: local }) },
    202,
  );
  const sms = await until('otp', () =>
    json<{ messages: { vars: { code: string } }[] }>(
      `${MOCK}/mock/sms?to=${encodeURIComponent(e164)}&template=OTP`,
    ).then((m) => m.messages[0]),
  );
  const login = await json<{ accessToken: string }>(`${API}/v1/auth/otp/verify`, {
    method: 'POST',
    body: JSON.stringify({ phone: local, code: sms.vars.code, deviceId: 'e2e-device-0001' }),
  });
  const user = { authorization: `Bearer ${login.accessToken}` };
  await json(`${API}/v1/me/consents`, {
    method: 'POST',
    headers: user,
    body: JSON.stringify({
      consents: ['TERMS', 'RISK', 'DATA'].map((type) => ({ type, version: '2026-11-v1' })),
    }),
  });
  await json(
    `${API}/v1/kyc`,
    {
      method: 'POST',
      headers: user,
      body: JSON.stringify({
        fullName: 'Tendai Moyo',
        dob: '1990-04-12',
        idNumber: `63-${local.slice(4)}K21`,
      }),
    },
    202,
  );
  await until('kyc approved', () =>
    json<{ kycTier: number }>(`${API}/v1/kyc`, { headers: user }).then((k) => k.kycTier === 1),
  );
  const src = await json<{ id: string }>(
    `${API}/v1/sources`,
    {
      method: 'POST',
      headers: user,
      body: JSON.stringify({ provider: 'mock', type: 'WALLET', account: local }),
    },
    201,
  );
  await json(`${API}/v1/sources/${src.id}/confirm`, { method: 'POST', headers: user });
  await json(`${API}/v1/settings/roundup`, {
    method: 'PUT',
    headers: user,
    body: JSON.stringify({ multiplier: 1, weeklyCapCents: 2000, topupCents: 300, paused: false }),
  });
  const sourceRef = execFileSync(
    'psql',
    [env.DATABASE_URL!, '-tAc', `SELECT partner_ref FROM payment_sources WHERE id = '${src.id}'`],
    { encoding: 'utf8' },
  ).trim();
  await json(`${MOCK}/mock/wallet/sources/${sourceRef}/transactions`, {
    method: 'POST',
    body: JSON.stringify({ transactions: [{ amountCents: 260 }, { amountCents: 1230 }] }),
  });
  await until('round-ups accrued', () =>
    json<{ thisWeekPendingCents: number }>(`${API}/v1/roundups/summary`, { headers: user }).then(
      (s) => s.thisWeekPendingCents === 110,
    ),
  );
  log('user ready with US$1.10 pending + US$3.00 top-up');

  // ---- Weekly sweep → fund subscription confirmed at the mock fund ----
  const run = await json<{ id: string }>(`${API}/admin/v1/sweeps/run`, {
    method: 'POST',
    headers: adminAuth,
    body: '{}',
  });
  const order = await until('order confirmed', () =>
    json<{ orders: { status: string; partnerRef: string; amountCents: string }[] }>(
      `${API}/admin/v1/sweeps/${run.id}`,
      { headers: adminAuth },
    ).then((b) => b.orders.find((o) => o.status === 'CONFIRMED')),
  );
  log(`subscription ${order.partnerRef} confirmed for ${order.amountCents}c`);

  // ---- Inject a mismatch in the fund's statement ----
  await json(`${MOCK}/mock/scenarios/statement-mismatch`, {
    method: 'POST',
    body: JSON.stringify({ partnerRef: order.partnerRef, deltaCents: 9 }),
  });

  // ---- The ops console, in a real browser ----
  const require = createRequire(import.meta.url ?? __filename);
  // Playwright is pre-installed globally (not a project dependency), so declare the bit we use.
  interface Locator {
    waitFor(): Promise<void>;
    innerText(): Promise<string>;
  }
  interface Page {
    goto(url: string): Promise<unknown>;
    fill(sel: string, v: string): Promise<void>;
    click(sel: string): Promise<void>;
    waitForURL(url: string): Promise<void>;
    waitForSelector(sel: string): Promise<unknown>;
    locator(sel: string, opts?: { hasText?: string }): Locator;
    screenshot(opts: { path: string; fullPage: boolean }): Promise<unknown>;
  }
  interface Browser {
    newPage(opts: object): Promise<Page>;
    close(): Promise<void>;
  }
  const { chromium } = require('playwright') as { chromium: { launch: () => Promise<Browser> } };
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    await page.goto(`${CONSOLE}/login`);
    await page.fill('input[name=email]', ops.email);
    await page.fill('input[name=token]', ops.token);
    // The API sign-in above used this time step; the next step's code is valid and not a replay.
    await page.fill('input[name=code]', totpCode(ops.secret, totpStep() + 1n));
    await page.click('button[type=submit]');
    await page.waitForURL(`${CONSOLE}/`);
    log('signed in to the console');

    await page.goto(`${CONSOLE}/reconciliation`);
    await page.click('text=Run reconciliation');
    await page.waitForSelector('text=Reconciliation finished');
    const row = page.locator('table.breaks tr[data-break-kind="AMOUNT_MISMATCH"]', {
      hasText: order.partnerRef,
    });
    await row.waitFor();
    const text = await row.innerText();
    if (!text.includes(order.partnerRef) || !text.includes('amountCents'))
      throw new Error(`unexpected row: ${text}`);
    await page.screenshot({ path: SHOT, fullPage: true });
    log(`PASS — break shown in the console: ${text.replace(/\s+/g, ' ').slice(0, 160)}`);
    log(`screenshot: ${SHOT}`);

    await page.goto(`${CONSOLE}/`);
    const tile = (await page
      .locator('.tile', { hasText: 'Open reconciliation breaks' })
      .innerText()) as string;
    if (!/^\s*[1-9]/.test(tile)) throw new Error(`overview tile shows no open break: ${tile}`);

    // Pilot metrics: the investor above shows up in the funnel and the sweep.
    await page.goto(`${CONSOLE}/pilot`);
    const funnel = await page.locator('[data-testid=pilot-funnel]').innerText();
    if (!/First round-ups collected\s+[1-9]/.test(funnel))
      throw new Error(`pilot funnel shows no investor: ${funnel}`);
    const pilotShot = SHOT.replace(/[^/]+$/, 'pilot-metrics.png');
    await page.screenshot({ path: pilotShot, fullPage: true });
    log(`PASS — pilot metrics page; screenshot: ${pilotShot}`);
  } finally {
    await browser.close();
  }
}

main()
  .then(() => {
    procs.forEach((p) => p.kill());
    process.exit(0);
  })
  .catch((err: unknown) => {
    console.error(`[e2e] FAIL: ${err instanceof Error ? err.message : String(err)}`);
    procs.forEach((p) => p.kill());
    process.exit(1);
  });
