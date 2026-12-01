/**
 * Shape of an app error report (POST /v1/client-errors). Pure and unit-tested. The server
 * scrubs personal data again; here we already keep reports small and free of user input.
 */
export interface CrashReport {
  message: string;
  stack?: string;
  fatal: boolean;
  appVersion: string;
  platform: 'android' | 'ios' | 'web';
  osVersion?: string;
  route?: string;
  installId?: string;
  occurredAt: string;
}

export function buildReport(
  error: unknown,
  ctx: {
    fatal: boolean;
    appVersion: string;
    platform: string;
    osVersion?: string | number;
    route?: string;
    installId?: string;
    now?: Date;
  },
): CrashReport {
  const e = error instanceof Error ? error : new Error(String(error));
  const platform = (['android', 'ios', 'web'] as const).find((p) => p === ctx.platform) ?? 'web';
  return {
    message: `${e.name}: ${e.message}`.slice(0, 1000),
    ...(e.stack ? { stack: e.stack.slice(0, 8000) } : {}),
    fatal: ctx.fatal,
    appVersion: ctx.appVersion.slice(0, 40),
    platform,
    ...(ctx.osVersion !== undefined ? { osVersion: String(ctx.osVersion).slice(0, 40) } : {}),
    ...(ctx.route ? { route: ctx.route.slice(0, 200) } : {}),
    ...(ctx.installId ? { installId: ctx.installId } : {}),
    occurredAt: (ctx.now ?? new Date()).toISOString(),
  };
}
