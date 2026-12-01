/** NotificationAdapter — docs/INTEGRATIONS.md. */
export interface NotificationAdapter {
  readonly provider: string;
  sendSms(to: string, template: string, vars: Record<string, string>): Promise<void>;
  sendPush?(deviceToken: string, title: string, body: string): Promise<void>;
}

/** Push delivery on its own (e.g. Expo), when SMS goes through a different provider. */
export interface PushAdapter {
  readonly provider: string;
  sendPush(deviceToken: string, title: string, body: string): Promise<void>;
}

/** The device token is no longer valid (app uninstalled, token rotated): stop using it. */
export class PushTokenInvalidError extends Error {
  constructor() {
    super('push token is no longer registered');
    this.name = 'PushTokenInvalidError';
  }
}

/** Token the mock adapters treat as unregistered (tests of token clean-up). */
export const MOCK_UNREGISTERED_PUSH_TOKEN = 'ExponentPushToken[unregistered]';

export interface SentPush {
  readonly token: string;
  readonly title: string;
  readonly body: string;
  readonly at: Date;
}

/**
 * Expo push service (https://docs.expo.dev/push-notifications/sending-notifications/). The app
 * registers an Expo push token; Expo delivers through FCM on Android. `accessToken` enables
 * Expo's "enhanced security" (only our server may send). Needs outbound access to exp.host.
 */
export class ExpoPushAdapter implements PushAdapter {
  readonly provider = 'EXPO';

  constructor(
    private readonly opts: {
      accessToken?: string;
      timeoutMs?: number;
      fetchFn?: typeof fetch;
      url?: string;
    } = {},
  ) {}

  async sendPush(deviceToken: string, title: string, body: string): Promise<void> {
    const res = await (this.opts.fetchFn ?? fetch)(
      this.opts.url ?? 'https://exp.host/--/api/v2/push/send',
      {
        method: 'POST',
        headers: {
          accept: 'application/json',
          'content-type': 'application/json',
          ...(this.opts.accessToken ? { authorization: `Bearer ${this.opts.accessToken}` } : {}),
        },
        body: JSON.stringify({ to: deviceToken, title, body, sound: 'default', priority: 'high' }),
        signal: AbortSignal.timeout(this.opts.timeoutMs ?? 10_000),
      },
    );
    if (!res.ok) throw new Error(`Expo push returned HTTP ${res.status}`);
    const json = (await res.json()) as {
      data?: { status: 'ok' | 'error'; message?: string; details?: { error?: string } };
    };
    const ticket = json.data;
    if (ticket?.status === 'error') {
      if (ticket.details?.error === 'DeviceNotRegistered') throw new PushTokenInvalidError();
      throw new Error(`Expo push error: ${ticket.details?.error ?? 'unknown'}`);
    }
  }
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
  readonly pushes: SentPush[] = [];

  async sendPush(token: string, title: string, body: string): Promise<void> {
    if (token === MOCK_UNREGISTERED_PUSH_TOKEN) throw new PushTokenInvalidError();
    this.pushes.push({ token, title, body, at: new Date() });
    if (this.pushes.length > this.maxKept) this.pushes.shift();
  }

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
    this.pushes.length = 0;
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

  /** Delivers to the mock-partners push inbox (`GET /mock/push`). */
  async sendPush(token: string, title: string, body: string): Promise<void> {
    if (token === MOCK_UNREGISTERED_PUSH_TOKEN) throw new PushTokenInvalidError();
    const res = await fetch(new URL('/push', this.baseUrl), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token, title, body }),
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (!res.ok) throw new Error(`mock push gateway returned ${res.status}`);
  }
}
