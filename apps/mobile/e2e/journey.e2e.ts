/**
 * M9 acceptance: "full journey works against local stack with mock partners".
 *
 * Builds the app for web (react-native-web, same code as Android) pointing at a fresh local stack
 * (mock partners + API on their own ports and database), then drives a phone-sized browser
 * through the whole journey: sign up with OTP → PIN → consents → KYC → link wallet → round-ups
 * → weekly sweep invests them → withdraw everything → activity shows it paid.
 *
 * Run: pnpm build && pnpm --filter @roundup/mobile e2e   (needs local Postgres + Redis)
 */
import { type ChildProcess, execFileSync, spawn, spawnSync } from 'node:child_process';
import { createReadStream, existsSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { extname, join, resolve } from 'node:path';
import { totpCode, totpStep } from '../../api/src/admin/totp';

const ROOT = resolve(__dirname, '../../..');
const APP = resolve(ROOT, 'apps/mobile');
const API = 'http://127.0.0.1:4410';
const MOCK = 'http://127.0.0.1:4510';
const WEB_PORT = 8090;
const WEB = `http://127.0.0.1:${WEB_PORT}`;
const SHOTS = process.env.E2E_SHOTS ?? resolve(APP, 'e2e');

const baseDb = process.env.DATABASE_URL ?? 'postgresql://roundup:roundup@localhost:5432/roundup';
const dbUrl = new URL(baseDb);
dbUrl.pathname = `${dbUrl.pathname}_e2e_mobile`;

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
  API_PORT: '4410',
  MOCK_PARTNERS_PORT: '4510',
  MOCK_PARTNERS_URL: MOCK,
  API_WEBHOOK_URL: `${API}/v1/webhooks`,
  CORS_ORIGINS: WEB,
  NOTIFICATION_ADAPTER: 'mock',
  QUEUE_PREFIX: `roundup-e2e-mobile-${Date.now()}`,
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
      /* not ready */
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

const sql = (q: string) =>
  execFileSync('psql', [env.DATABASE_URL!, '-tAc', q], { encoding: 'utf8' }).trim();

function start(name: string, cmd: string, args: string[], cwd: string) {
  const p = spawn(cmd, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
  p.stderr?.on(
    'data',
    (d: Buffer) => process.env.E2E_VERBOSE && process.stderr.write(`[${name}] ${d}`),
  );
  procs.push(p);
}

/** Static server for the exported web app (single-page: unknown paths serve index.html). */
function serve(dir: string) {
  const types: Record<string, string> = {
    '.html': 'text/html',
    '.js': 'text/javascript',
    '.css': 'text/css',
    '.json': 'application/json',
    '.png': 'image/png',
    '.ico': 'image/x-icon',
    '.ttf': 'font/ttf',
  };
  const server = createServer((req, res) => {
    const path = decodeURIComponent((req.url ?? '/').split('?')[0] ?? '/');
    let file = join(dir, path);
    if (!file.startsWith(dir) || !existsSync(file) || statSync(file).isDirectory())
      file = join(dir, 'index.html');
    res.setHeader('content-type', types[extname(file)] ?? 'application/octet-stream');
    createReadStream(file).pipe(res);
  });
  server.listen(WEB_PORT, '127.0.0.1');
  return server;
}

async function main() {
  // ---- Fresh database, services, and the web build of the app ----
  const name = dbUrl.pathname.slice(1);
  execFileSync('psql', [baseDb, '-qc', `DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`], {
    stdio: 'ignore',
  });
  execFileSync('psql', [baseDb, '-qc', `CREATE DATABASE "${name}"`], { stdio: 'ignore' });
  execFileSync('pnpm', ['exec', 'prisma', 'migrate', 'deploy'], {
    cwd: resolve(ROOT, 'apps/api'),
    env,
    stdio: 'ignore',
  });
  execFileSync('pnpm', ['exec', 'tsx', 'prisma/seed.ts'], {
    cwd: resolve(ROOT, 'apps/api'),
    env,
    stdio: 'ignore',
  });
  log(`database ${name}`);
  execFileSync('npx', ['expo', 'export', '--platform', 'web', '--output-dir', 'dist-e2e'], {
    cwd: APP,
    env: { ...env, EXPO_PUBLIC_API_URL: API, CI: '1' },
    stdio: 'ignore',
  });
  log('app built for web');
  const web = serve(resolve(APP, 'dist-e2e'));
  start('mock', 'node', ['dist/main.js'], resolve(ROOT, 'apps/mock-partners'));
  start('api', 'node', ['dist/main.js'], resolve(ROOT, 'apps/api'));
  await until('mock up', () => fetch(`${MOCK}/health`).then((r) => r.ok));
  await until('api up', () => fetch(`${API}/v1/health`).then((r) => r.ok));

  // Ops admin (to run the weekly sweep, as the Friday scheduler would).
  const email = `ops-mobile-e2e-${Date.now()}@example.invalid`;
  const out = spawnSync(
    'pnpm',
    [
      'exec',
      'tsx',
      'src/admin/create-admin.ts',
      '--email',
      email,
      '--name',
      'E2E',
      '--role',
      'OPS',
    ],
    { cwd: resolve(ROOT, 'apps/api'), env, encoding: 'utf8' },
  );
  const all = `${out.stdout}\n${out.stderr}`;
  const token = /token:\s+(rua_[A-Za-z0-9_-]+)/.exec(all)?.[1];
  const secret = /secret=([A-Z2-7]+)/.exec(all)?.[1];
  if (!token || !secret) throw new Error('could not create admin');
  const admin = await json<{ session: string }>(`${API}/admin/v1/auth/session`, {
    method: 'POST',
    body: JSON.stringify({ email, token, code: totpCode(secret, totpStep()) }),
  });
  const adminAuth = { authorization: `Bearer ${admin.session}` };

  // ---- The journey, in a phone-sized browser ----
  const require = createRequire(__filename);
  interface Locator {
    click(): Promise<void>;
    fill(v: string): Promise<void>;
    waitFor(o?: { timeout?: number }): Promise<void>;
    innerText(): Promise<string>;
  }
  interface Page {
    goto(u: string): Promise<unknown>;
    reload(): Promise<unknown>;
    getByTestId(id: string): Locator;
    getByText(t: string | RegExp): Locator & { first(): Locator };
    screenshot(o: { path: string; fullPage?: boolean }): Promise<unknown>;
  }
  interface Browser {
    newPage(o: object): Promise<Page>;
    close(): Promise<void>;
  }
  const { chromium } = require('playwright') as { chromium: { launch: () => Promise<Browser> } };
  const browser = await chromium.launch();
  const local = `0775${String(Math.floor(Math.random() * 1e6)).padStart(6, '0')}`;
  const e164 = `+26377${local.slice(3)}`;
  try {
    const page = await browser.newPage({
      viewport: { width: 393, height: 851 },
      deviceScaleFactor: 2,
      isMobile: true,
      hasTouch: true,
    });
    const id = (t: string) => page.getByTestId(t);
    const shot = (n: string) => page.screenshot({ path: join(SHOTS, `${n}.png`) });
    /**
     * Wait for a value on screen. Screens first show the cached (offline) copy and then the fresh
     * one, so poll the same page for a few seconds before reloading it.
     */
    const waitForText = async (testId: string, ok: (text: string) => boolean, what: string) => {
      await until(
        what,
        async () => {
          const end = Date.now() + 5000;
          while (Date.now() < end) {
            const text = await id(testId)
              .innerText()
              .catch(() => '');
            if (ok(text)) return true;
            await sleep(300);
          }
          await page.reload();
          return false;
        },
        45_000,
      );
    };

    await page.goto(WEB);
    await id('phone').fill(local);
    await id('send-code').click();
    const sms = await until('otp sms', () =>
      json<{ messages: { vars: { code: string } }[] }>(
        `${MOCK}/mock/sms?to=${encodeURIComponent(e164)}&template=OTP`,
      ).then((m) => m.messages[0]),
    );
    await id('otp').fill(sms.vars.code);
    await id('verify-code').click();
    log('signed up with OTP');

    await id('pin').fill('4821');
    await id('pin-confirm').fill('4821');
    await id('save-pin').click();
    for (const c of ['TERMS', 'RISK', 'DATA']) await id(`consent-${c}`).click();
    await shot('1-consents');
    await id('accept-consents').click();
    log('PIN set, consents accepted');

    await id('kyc-name').fill('Tendai Moyo');
    await id('kyc-dob').fill('1990-04-12');
    await id('kyc-id').fill(`63-${local.slice(4)}K21`);
    await id('kyc-submit').click();
    await id('link-account').waitFor({ timeout: 30_000 });
    log('KYC approved (tier 1)');

    await id('link-account').fill(local);
    await id('link-start').click();
    await id('link-confirm').click();
    await id('portfolio').waitFor({ timeout: 20_000 });
    log('wallet linked; home screen shown');

    // Set a weekly top-up in Settings.
    await id('tab-settings').click();
    await id('topup').fill('3.00');
    await id('save-settings').click();
    await id('settings-saved').waitFor();

    // The user pays with their wallet; the mock partner sends the transactions.
    const sourceRef = sql(
      `SELECT partner_ref FROM payment_sources WHERE status = 'ACTIVE' ORDER BY created_at DESC LIMIT 1`,
    );
    await json(`${MOCK}/mock/wallet/sources/${sourceRef}/transactions`, {
      method: 'POST',
      body: JSON.stringify({ transactions: [{ amountCents: 260 }, { amountCents: 1230 }] }),
    });
    await id('tab-home').click();
    await waitForText('week-pending', (t) => t === 'US$1.10', 'round-ups shown');
    await shot('2-home-roundups');
    log('home shows US$1.10 of round-ups this week');

    // Friday: the weekly sweep debits round-ups + top-up and invests them.
    const batch = await json<{ id: string }>(`${API}/admin/v1/sweeps/run`, {
      method: 'POST',
      headers: adminAuth,
      body: '{}',
    });
    await until('sweep closed', () =>
      json<{ status: string }>(`${API}/admin/v1/sweeps/${batch.id}`, { headers: adminAuth }).then(
        (b) => b.status === 'CLOSED',
      ),
    );
    await page.reload();
    await waitForText(
      'portfolio-units',
      (t) => /^\d+\.\d{6}$/.test(t) && t !== '0.000000',
      'units shown',
    );
    const units = await id('portfolio-units').innerText();
    await shot('3-home-invested');
    const valueBefore = await id('portfolio-value').innerText();
    log(`invested: ${units} units worth ${valueBefore}`);

    // Withdraw everything, confirmed with the PIN.
    await id('go-withdraw').click();
    await id('withdraw-all').click();
    await id('action-pin').fill('4821');
    await id('withdraw-submit').click();
    await until(
      'withdrawal paid',
      async () => (await id('withdrawal-status').innerText()) === 'Paid',
      30_000,
    );
    const paid = await id('withdrawal-payout').innerText();
    await shot('4-withdrawal-paid');
    log(`withdrawal paid: ${paid}`);
    const shown = valueBefore;
    if (shown !== paid)
      throw new Error(`home valued the holding at ${shown} but the fund paid ${paid}`);

    await page.goto(`${WEB}/activity`);
    await id('activity-WITHDRAWAL').waitFor();
    await shot('5-activity');
    const heldAfter = sql(
      `SELECT coalesce(sum(je.amount), 0) FROM journal_entries je JOIN ledger_accounts la ON la.id = je.account_id WHERE la.code = 'FUND_UNITS_HELD' AND la.owner_id = (SELECT id FROM users ORDER BY created_at DESC LIMIT 1)`,
    );
    if (heldAfter !== '0') throw new Error(`units left after withdraw-all: ${heldAfter}`);
    log('holding back to 0 units');

    // Close the account (PIN): signs out, unlinks the wallet, and blocks the account.
    await id('tab-settings').click();
    await id('fees').waitFor();
    await id('close-account').click();
    await id('action-pin').fill('4821');
    await id('close-confirm').click();
    await id('send-code').waitFor();
    const status = sql(`SELECT status FROM users ORDER BY created_at DESC LIMIT 1`);
    if (status !== 'CLOSED') throw new Error(`account status after closing: ${status}`);
    log(`PASS — full journey through account closure; screenshots in ${SHOTS}`);
  } finally {
    await browser.close();
    web.close();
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
