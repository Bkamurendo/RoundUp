import { Injectable } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { collectDefaultMetrics, Gauge, Histogram, Registry } from 'prom-client';
import { PrismaService } from '../infra/prisma.service.js';
import { ALERT_RULES, type AlertCode, AlertsService } from './alerts.service.js';

/**
 * Prometheus metrics (GET /metrics, docs/MONITORING.md):
 * - process metrics and HTTP request durations by route (route templates, never raw paths);
 * - `roundup_alert_active{code,severity}`: 1 while an alert rule fires (same rules as the
 *   notifier), so Prometheus/Grafana can alert too;
 * - `roundup_queue_messages{queue,status}`: partner calls and webhooks waiting or failed.
 */
@Injectable()
export class MetricsService {
  readonly registry = new Registry();
  private readonly http: Histogram<'method' | 'route' | 'status'>;

  constructor(
    private readonly alerts: AlertsService,
    private readonly prisma: PrismaService,
  ) {
    collectDefaultMetrics({ register: this.registry, prefix: 'roundup_' });
    this.http = new Histogram({
      name: 'roundup_http_request_duration_seconds',
      help: 'API request duration by route and status',
      labelNames: ['method', 'route', 'status'],
      buckets: [0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10],
      registers: [this.registry],
    });
    const alertsService = this.alerts;
    new Gauge({
      name: 'roundup_alert_active',
      help: 'Alert rule firing (1) or not (0)',
      labelNames: ['code', 'severity'],
      registers: [this.registry],
      async collect() {
        const active = new Set((await alertsService.evaluate()).map((a) => a.code));
        for (const [code, rule] of Object.entries(ALERT_RULES)) {
          this.set({ code, severity: rule.severity }, active.has(code as AlertCode) ? 1 : 0);
        }
      },
    });
    const db = this.prisma;
    new Gauge({
      name: 'roundup_queue_messages',
      help: 'Partner calls (outbox) and partner webhooks by status',
      labelNames: ['queue', 'status'],
      registers: [this.registry],
      async collect() {
        const [outbox, webhooks] = await Promise.all([
          db.outboxMessage.groupBy({ by: ['status'], _count: { _all: true } }),
          db.webhookEvent.groupBy({
            by: ['status'],
            where: { status: { in: ['RECEIVED', 'FAILED'] } },
            _count: { _all: true },
          }),
        ]);
        this.reset();
        for (const s of ['PENDING', 'FAILED']) {
          this.set(
            { queue: 'outbox', status: s },
            outbox.find((o) => o.status === s)?._count._all ?? 0,
          );
        }
        for (const s of ['RECEIVED', 'FAILED']) {
          this.set(
            { queue: 'webhooks', status: s },
            webhooks.find((w) => w.status === s)?._count._all ?? 0,
          );
        }
      },
    });
  }

  /** Express middleware timing every request. */
  middleware() {
    return (req: Request, res: Response, next: NextFunction): void => {
      const end = this.http.startTimer();
      res.on('finish', () => {
        const route = (req.route as { path?: string } | undefined)?.path;
        end({
          method: req.method,
          route: route ? `${req.baseUrl}${route}` : 'unmatched',
          status: String(res.statusCode),
        });
      });
      next();
    };
  }
}
