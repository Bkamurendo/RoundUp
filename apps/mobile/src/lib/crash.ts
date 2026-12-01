import AsyncStorage from '@react-native-async-storage/async-storage';
import Constants from 'expo-constants';
import { Platform } from 'react-native';
import type { ApiClient } from './api-client';
import { buildReport, type CrashReport } from './crash-report';

/**
 * App crash reporting to our own API (DECISIONS #110). Reports that can't be sent (offline, or
 * the app is going down) are kept, at most five, and sent on the next start.
 */
const QUEUE = 'rup.crash.queue';
let client: ApiClient | null = null;
let route: string | undefined;

export const setCrashRoute = (r: string) => {
  route = r;
};

async function send(report: CrashReport): Promise<boolean> {
  if (!client) return false;
  try {
    await client.post('/v1/client-errors', report);
    return true;
  } catch {
    return false;
  }
}

async function queue(report: CrashReport): Promise<void> {
  try {
    const q = JSON.parse((await AsyncStorage.getItem(QUEUE)) ?? '[]') as CrashReport[];
    await AsyncStorage.setItem(QUEUE, JSON.stringify([...q, report].slice(-5)));
  } catch {
    /* best effort */
  }
}

export async function reportError(error: unknown, fatal = false): Promise<void> {
  const report = buildReport(error, {
    fatal,
    appVersion: Constants.expoConfig?.version ?? '0.0.0',
    platform: Platform.OS,
    osVersion: Platform.Version,
    ...(route ? { route } : {}),
    ...(client ? { installId: await client.deviceId().catch(() => '') } : {}),
  });
  if (!(await send(report))) await queue(report);
}

/** Install once at start-up: global handler for unhandled errors, then send queued reports. */
export function installCrashReporter(api: ApiClient): void {
  if (client) return;
  client = api;
  const g = globalThis as {
    ErrorUtils?: {
      getGlobalHandler(): (error: unknown, isFatal?: boolean) => void;
      setGlobalHandler(handler: (error: unknown, isFatal?: boolean) => void): void;
    };
  };
  const previous = g.ErrorUtils?.getGlobalHandler();
  g.ErrorUtils?.setGlobalHandler((error, isFatal) => {
    // Queue first (synchronous-ish) in case the app is about to close, then try to send.
    void reportError(error, Boolean(isFatal));
    previous?.(error, isFatal);
  });
  void (async () => {
    try {
      const q = JSON.parse((await AsyncStorage.getItem(QUEUE)) ?? '[]') as CrashReport[];
      if (!q.length) return;
      await AsyncStorage.removeItem(QUEUE);
      for (const r of q) if (!(await send(r))) await queue(r);
    } catch {
      /* best effort */
    }
  })();
}
