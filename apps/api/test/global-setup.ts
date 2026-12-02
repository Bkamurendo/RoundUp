/**
 * Provides an isolated Postgres + Redis for API tests, in this order:
 * 1. TEST_DATABASE_URL / TEST_REDIS_URL if set (CI uses service containers).
 * 2. Testcontainers, if Docker is available and TESTCONTAINERS != "off".
 * 3. Local services (scripts/dev-services.sh): database `roundup_test`, Redis db 15.
 * The database schema is reset and migrated on every run.
 */
import { execFileSync, execSync } from 'node:child_process';
import { resolve } from 'node:path';
import { Client } from 'pg';
import Redis from 'ioredis';
import type { TestProject } from 'vitest/node';

declare module 'vitest' {
  export interface ProvidedContext {
    databaseUrl: string;
    redisUrl: string;
    /** A second, separate database for tests that act on *all* users (e.g. the weekly sweep). */
    isolatedDatabaseUrl: string;
    /** A third database for monitoring tests, whose alerts read global state. */
    monitoringDatabaseUrl: string;
    /** A fourth database for pilot metrics tests (they count every user). */
    analyticsDatabaseUrl: string;
  }
}

const LOCAL_DB = 'postgresql://roundup:roundup@localhost:5432/roundup_test';
const LOCAL_REDIS = 'redis://localhost:6379/15';

function dockerAvailable(): boolean {
  try {
    execSync('docker info', { stdio: 'ignore', timeout: 5000 });
    return true;
  } catch {
    return false;
  }
}

async function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`timed out after ${ms}ms`)), ms);
  });
  try {
    return await Promise.race([p, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

async function startContainers(): Promise<{
  db: string;
  redis: string;
  stop: () => Promise<void>;
}> {
  const { PostgreSqlContainer } = await import('@testcontainers/postgresql');
  const { RedisContainer } = await import('@testcontainers/redis');
  const [pg, rd] = await withTimeout(
    Promise.all([
      new PostgreSqlContainer('postgres:16-alpine').start(),
      new RedisContainer('redis:7-alpine').start(),
    ]),
    90_000,
  );
  return {
    db: pg.getConnectionUri(),
    redis: rd.getConnectionUrl(),
    stop: async () => {
      await Promise.all([pg.stop(), rd.stop()]);
    },
  };
}

async function ensureDatabase(url: string): Promise<void> {
  const target = new URL(url);
  const dbName = target.pathname.slice(1);
  const admin = new URL(url);
  admin.pathname = '/postgres';
  const client = new Client({ connectionString: admin.toString() });
  await client.connect();
  try {
    const exists = await client.query('SELECT 1 FROM pg_database WHERE datname = $1', [dbName]);
    if (exists.rowCount === 0) await client.query(`CREATE DATABASE "${dbName.replace(/"/g, '')}"`);
  } finally {
    await client.end();
  }
  const db = new Client({ connectionString: url });
  await db.connect();
  try {
    await db.query('DROP SCHEMA IF EXISTS public CASCADE; CREATE SCHEMA public;');
  } finally {
    await db.end();
  }
}

export default async function setup(project: TestProject): Promise<() => Promise<void>> {
  let databaseUrl = process.env.TEST_DATABASE_URL;
  let redisUrl = process.env.TEST_REDIS_URL;
  let stop = async (): Promise<void> => {};

  if (!databaseUrl || !redisUrl) {
    if (process.env.TESTCONTAINERS !== 'off' && dockerAvailable()) {
      try {
        const c = await startContainers();
        databaseUrl = c.db;
        redisUrl = c.redis;
        stop = c.stop;
      } catch (err) {
        console.warn(
          `Testcontainers unavailable (${(err as Error).message}); using local services`,
        );
      }
    }
    databaseUrl ??= LOCAL_DB;
    redisUrl ??= LOCAL_REDIS;
  }

  const isolated = new URL(databaseUrl);
  isolated.pathname = `${isolated.pathname}_isolated`;
  const isolatedDatabaseUrl = isolated.toString();
  const monitoring = new URL(databaseUrl);
  monitoring.pathname = `${monitoring.pathname}_monitoring`;
  const monitoringDatabaseUrl = monitoring.toString();
  const analytics = new URL(databaseUrl);
  analytics.pathname = `${analytics.pathname}_analytics`;
  const analyticsDatabaseUrl = analytics.toString();
  for (const url of [
    databaseUrl,
    isolatedDatabaseUrl,
    monitoringDatabaseUrl,
    analyticsDatabaseUrl,
  ]) {
    await ensureDatabase(url);
    execFileSync('pnpm', ['exec', 'prisma', 'migrate', 'deploy'], {
      cwd: resolve(__dirname, '..'),
      env: { ...process.env, DATABASE_URL: url },
      stdio: 'ignore',
    });
  }
  const redis = new Redis(redisUrl);
  await redis.flushdb();
  await redis.quit();

  project.provide('databaseUrl', databaseUrl);
  project.provide('redisUrl', redisUrl);
  project.provide('isolatedDatabaseUrl', isolatedDatabaseUrl);
  project.provide('monitoringDatabaseUrl', monitoringDatabaseUrl);
  project.provide('analyticsDatabaseUrl', analyticsDatabaseUrl);
  return stop;
}
