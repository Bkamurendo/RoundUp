/** NotificationAdapter — docs/INTEGRATIONS.md. */
export interface NotificationAdapter {
  readonly provider: string;
  sendSms(to: string, template: string, vars: Record<string, string>): Promise<void>;
  sendPush?(deviceToken: string, title: string, body: string): Promise<void>;
}

export interface SentSms {
  readonly to: string;
  readonly template: string;
  readonly vars: Readonly<Record<string, string>>;
  readonly at: Date;
}

/**
 * In-memory SMS adapter for development and tests. It never logs message contents (OTPs).
 * Tests read `outbox` to retrieve OTPs; mock-partners exposes an SMS inbox from M3.
 */
export class MockNotificationAdapter implements NotificationAdapter {
  readonly provider = 'MOCK';
  private readonly sent: SentSms[] = [];

  constructor(private readonly maxKept = 1000) {}

  async sendSms(to: string, template: string, vars: Record<string, string>): Promise<void> {
    this.sent.push({ to, template, vars: { ...vars }, at: new Date() });
    if (this.sent.length > this.maxKept) this.sent.shift();
  }

  get outbox(): readonly SentSms[] {
    return this.sent;
  }

  /** Most recent SMS to `to` (optionally of a given template). */
  lastTo(to: string, template?: string): SentSms | undefined {
    for (let i = this.sent.length - 1; i >= 0; i--) {
      const m = this.sent[i] as SentSms;
      if (m.to === to && (template === undefined || m.template === template)) return m;
    }
    return undefined;
  }

  clear(): void {
    this.sent.length = 0;
  }
}

/**
 * SMS adapter that delivers to the mock-partners SMS inbox (`GET /mock/sms`), so developers can
 * read OTPs locally. Never use outside development/staging.
 */
export class MockPartnersNotificationAdapter implements NotificationAdapter {
  readonly provider = 'MOCK';

  constructor(
    private readonly baseUrl: string,
    private readonly timeoutMs = 5000,
  ) {}

  async sendSms(to: string, template: string, vars: Record<string, string>): Promise<void> {
    const res = await fetch(new URL('/sms', this.baseUrl), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ to, template, vars }),
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (!res.ok) throw new Error(`mock SMS gateway returned ${res.status}`);
  }
}
