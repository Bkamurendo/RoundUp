import { JsonClient } from './http.js';
import { type MockPartnersOptions, rawBodyOf } from './wallet.js';
import { parseEnvelope, verifyWebhook } from './webhook-signing.js';

export type KycResultStatus = 'APPROVED' | 'REJECTED' | 'NEEDS_REVIEW';

export type KycEvent =
  | {
      eventId: string;
      type: 'RESULT';
      occurredAt: string;
      caseRef: string;
      status: KycResultStatus;
      reason?: string;
      /** Sanctions/PEP screening, where the provider offers it. */
      screening?: { sanctions: boolean; pep: boolean };
    }
  | { eventId: string; type: 'UNKNOWN'; occurredAt: string; rawType: string };

export interface KycAdapter {
  submit(input: {
    userRef: string;
    fullName: string;
    dob: string;
    idNumber: string;
    /** Tier 2 only: ID image and selfie references. Omitted for a tier 1 (ID number) check. */
    idImageRef?: string;
    selfieRef?: string;
  }): Promise<{ caseRef: string }>;
  getResult(caseRef: string): Promise<{ status: KycResultStatus | 'PENDING'; reason?: string }>;
  parseWebhook(headers: Record<string, string | string[] | undefined>, body: unknown): KycEvent;
}

/** KycAdapter backed by the `apps/mock-partners` HTTP service. */
export class MockPartnersKycAdapter implements KycAdapter {
  private readonly http: JsonClient;

  constructor(private readonly opts: MockPartnersOptions) {
    this.http = new JsonClient({ baseUrl: opts.baseUrl, timeoutMs: opts.timeoutMs ?? 10_000 });
  }

  submit(input: Parameters<KycAdapter['submit']>[0]) {
    return this.http.post<{ caseRef: string }>('/kyc/cases', input);
  }

  getResult(caseRef: string) {
    return this.http.get<{ status: KycResultStatus | 'PENDING'; reason?: string }>(
      `/kyc/cases/${encodeURIComponent(caseRef)}`,
    );
  }

  parseWebhook(headers: Record<string, string | string[] | undefined>, body: unknown): KycEvent {
    const raw = rawBodyOf(body);
    const { eventId } = verifyWebhook({ secret: this.opts.webhookSecret, headers, rawBody: raw });
    const env = parseEnvelope(raw);
    const d = env.data;
    if (env.type === 'kyc.completed') {
      return {
        eventId,
        type: 'RESULT',
        occurredAt: env.occurredAt,
        caseRef: String(d.caseRef),
        status: d.status as KycResultStatus,
        ...(d.reason ? { reason: String(d.reason) } : {}),
        ...(d.screening && typeof d.screening === 'object'
          ? {
              screening: {
                sanctions: Boolean((d.screening as Record<string, unknown>).sanctions),
                pep: Boolean((d.screening as Record<string, unknown>).pep),
              },
            }
          : {}),
      };
    }
    return { eventId, type: 'UNKNOWN', occurredAt: env.occurredAt, rawType: env.type };
  }
}
