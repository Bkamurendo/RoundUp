import { Inject, Injectable, Logger } from '@nestjs/common';
import type { AppConfig } from '@roundup/shared';
import { APP_CONFIG } from '../config.module.js';
import type { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../infra/prisma.service.js';
import { type Alert, ALERT_RULES, type AlertCode, AlertsService } from './alerts.service.js';

export type AlertState = 'FIRING' | 'STILL_FIRING' | 'RESOLVED';

export interface AlertNotice {
  code: AlertCode;
  state: AlertState;
  severity: string;
  summary: string;
  details: Alert['details'];
  runbook: string;
  since: string;
}

const HOUR = 3_600_000;

/**
 * Runs the alert rules on ALERT_CRON and tells ops when something starts firing, is still
 * firing after ALERT_REPEAT_HOURS, or resolves. State lives in `ops_alerts`, so a restart does
 * not re-page. Delivery is a JSON POST to ALERT_WEBHOOK_URL with a `text` field (works with
 * Slack and Teams incoming webhooks, and most paging tools); a failed delivery is retried on
 * the next run.
 */
@Injectable()
export class AlertNotifierService {
  private readonly logger = new Logger('Alerts');

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly prisma: PrismaService,
    private readonly alerts: AlertsService,
  ) {}

  async check(now: Date = new Date()): Promise<AlertNotice[]> {
    const active = await this.alerts.evaluate(now);
    const rows = await this.prisma.opsAlert.findMany();
    const byCode = new Map(rows.map((r) => [r.code, r]));
    const notices: AlertNotice[] = [];
    const repeatBefore = now.getTime() - this.config.ALERT_REPEAT_HOURS * HOUR;

    for (const a of active) {
      const row = byCode.get(a.code);
      const fresh = !row || !row.active;
      const since = fresh ? now : row.firstSeenAt;
      const due = fresh || !row.lastNotifiedAt || row.lastNotifiedAt.getTime() <= repeatBefore;
      await this.prisma.opsAlert.upsert({
        where: { code: a.code },
        create: {
          code: a.code,
          severity: a.severity,
          summary: a.summary,
          details: a.details as Prisma.InputJsonValue,
          firstSeenAt: now,
          lastSeenAt: now,
        },
        update: {
          severity: a.severity,
          summary: a.summary,
          details: a.details as Prisma.InputJsonValue,
          active: true,
          lastSeenAt: now,
          resolvedAt: null,
          ...(fresh ? { firstSeenAt: now, lastNotifiedAt: null } : {}),
        },
      });
      // Never announced (new, or the last delivery failed) → FIRING; otherwise a reminder.
      const announced = !fresh && row.lastNotifiedAt !== null;
      if (due) notices.push(this.notice(a, announced ? 'STILL_FIRING' : 'FIRING', since));
    }
    const activeCodes = new Set(active.map((a) => a.code));
    for (const row of rows) {
      if (!row.active || activeCodes.has(row.code as AlertCode)) continue;
      await this.prisma.opsAlert.update({
        where: { code: row.code },
        data: { active: false, resolvedAt: now },
      });
      notices.push(
        this.notice(
          {
            code: row.code as AlertCode,
            severity: row.severity as Alert['severity'],
            summary: row.summary,
            details: {},
          },
          'RESOLVED',
          row.firstSeenAt,
        ),
      );
    }

    if (notices.length && (await this.deliver(notices))) {
      const notified = notices.filter((n) => n.state !== 'RESOLVED').map((n) => n.code);
      if (notified.length) {
        await this.prisma.opsAlert.updateMany({
          where: { code: { in: notified } },
          data: { lastNotifiedAt: now },
        });
      }
    }
    return notices;
  }

  private notice(a: Alert, state: AlertState, since: Date): AlertNotice {
    return {
      code: a.code,
      state,
      severity: a.severity,
      summary: a.summary,
      details: a.details,
      runbook: ALERT_RULES[a.code]?.runbook ?? '',
      since: since.toISOString(),
    };
  }

  /** Returns true when ops were told (or there is nowhere to send and it was logged). */
  private async deliver(notices: AlertNotice[]): Promise<boolean> {
    const lines = notices.map(
      (n) =>
        `[${n.state}] ${n.severity.toUpperCase()} ${n.code}: ${n.summary}` +
        (n.state === 'RESOLVED' ? '' : ` (runbook: ${n.runbook})`),
    );
    for (const l of lines) this.logger.warn(l);
    if (!this.config.ALERT_WEBHOOK_URL) return true;
    const text = `${this.config.APP_NAME} (${this.config.NODE_ENV})\n${lines.join('\n')}`;
    try {
      const res = await fetch(this.config.ALERT_WEBHOOK_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          text,
          app: this.config.APP_NAME,
          environment: this.config.NODE_ENV,
          alerts: notices,
        }),
        signal: AbortSignal.timeout(5000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return true;
    } catch (err) {
      this.logger.error(`alert delivery failed (will retry): ${(err as Error).message}`);
      return false;
    }
  }
}
