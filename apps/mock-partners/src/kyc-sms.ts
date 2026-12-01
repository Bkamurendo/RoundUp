import type { FastifyInstance } from 'fastify';
import { HttpError, type KycCase, type MockState } from './state.js';

/**
 * KYC outcome by test ID number: ending in 0 → REJECTED, 9 → NEEDS_REVIEW, 8 → APPROVED with a
 * PEP screening hit, 7 → APPROVED with a sanctions hit, else APPROVED with clear screening.
 */
export function kycOutcome(idNumber: string): Pick<KycCase, 'status' | 'reason' | 'screening'> {
  const last = idNumber.replace(/\W/g, '').slice(-1);
  if (last === '8') return { status: 'APPROVED', screening: { sanctions: false, pep: true } };
  if (last === '7') return { status: 'APPROVED', screening: { sanctions: true, pep: false } };
  if (last === '0') return { status: 'REJECTED', reason: 'ID_NOT_VERIFIED' };
  if (last === '9') return { status: 'NEEDS_REVIEW', reason: 'SELFIE_MATCH_LOW_CONFIDENCE' };
  return { status: 'APPROVED' };
}

export function registerKyc(app: FastifyInstance, s: MockState): void {
  app.post<{
    Body: {
      userRef: string;
      fullName: string;
      dob: string;
      idNumber: string;
      idImageRef?: string;
      selfieRef?: string;
    };
  }>('/kyc/cases', async (req) => {
    const b = req.body ?? ({} as never);
    for (const k of ['userRef', 'fullName', 'dob', 'idNumber'] as const) {
      if (!b[k]) throw new HttpError(400, 'INVALID_REQUEST', `${k} is required`);
    }
    if (Boolean(b.idImageRef) !== Boolean(b.selfieRef)) {
      throw new HttpError(400, 'INVALID_REQUEST', 'idImageRef and selfieRef go together');
    }
    // Only the outcome is kept; the ID number itself is never stored or logged by the mock.
    const outcome = kycOutcome(b.idNumber);
    s.holderNames.set(b.userRef, b.fullName);
    const kc: KycCase = { caseRef: s.rng.id('kyc'), status: 'PENDING' };
    s.kycCases.set(kc.caseRef, kc);
    s.webhooks.later(s.opts.delays.kycMs, async () => {
      Object.assign(kc, outcome);
      await s.webhooks.send('kyc', 'kyc.completed', {
        caseRef: kc.caseRef,
        status: kc.status,
        ...(kc.reason ? { reason: kc.reason } : {}),
        screening: kc.screening ?? { sanctions: false, pep: false },
      });
    });
    return { caseRef: kc.caseRef };
  });

  app.get<{ Params: { caseRef: string } }>('/kyc/cases/:caseRef', async (req) => {
    const kc = s.kycCases.get(req.params.caseRef);
    if (!kc) throw new HttpError(404, 'CASE_NOT_FOUND', 'unknown KYC case');
    return { status: kc.status, ...(kc.reason ? { reason: kc.reason } : {}) };
  });
}

export function registerSms(app: FastifyInstance, s: MockState): void {
  app.post<{ Body: { to: string; template: string; vars?: Record<string, string> } }>(
    '/sms',
    async (req, reply) => {
      const b = req.body ?? ({} as never);
      if (!b.to || !b.template)
        throw new HttpError(400, 'INVALID_REQUEST', 'to and template are required');
      s.sms.push({
        to: b.to,
        template: b.template,
        vars: b.vars ?? {},
        at: new Date().toISOString(),
      });
      if (s.sms.length > 1000) s.sms.shift();
      return reply.code(202).send({ accepted: true });
    },
  );

  app.post<{ Body: { token: string; title: string; body: string } }>(
    '/push',
    async (req, reply) => {
      const b = req.body ?? ({} as never);
      if (!b.token || !b.title || !b.body)
        throw new HttpError(400, 'INVALID_REQUEST', 'token, title and body are required');
      s.pushes.push({ token: b.token, title: b.title, body: b.body, at: new Date().toISOString() });
      if (s.pushes.length > 1000) s.pushes.shift();
      return reply.code(202).send({ accepted: true });
    },
  );

  /** Developer inbox for push notifications (mock only). */
  app.get<{ Querystring: { token?: string } }>('/mock/push', async (req) => ({
    pushes: s.pushes.filter((p) => !req.query.token || p.token === req.query.token).reverse(),
  }));

  /** Developer inbox: read OTPs and alerts sent to test phones (mock only). */
  app.get<{ Querystring: { to?: string; template?: string } }>('/mock/sms', async (req) => ({
    messages: s.sms
      .filter(
        (m) =>
          (!req.query.to || m.to === req.query.to) &&
          (!req.query.template || m.template === req.query.template),
      )
      .slice()
      .reverse(),
  }));
}
