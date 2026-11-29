import { verifyStorageSignature } from '@roundup/adapters';
import type { FastifyInstance } from 'fastify';
import { HttpError, type MockState } from './state.js';

const MAX_BYTES = 5 * 1024 * 1024;

/** Mock object store for presigned KYC document uploads (`PUT /storage/:key?expires&sig`). */
export function registerStorage(app: FastifyInstance, s: MockState): void {
  app.addContentTypeParser(
    /^(image|application)\/(jpeg|png|webp|pdf|octet-stream)$/,
    { parseAs: 'buffer', bodyLimit: MAX_BYTES },
    (_req, body, done) => done(null, body),
  );

  app.put<{ Params: { key: string }; Querystring: { expires?: string; sig?: string } }>(
    '/storage/:key',
    async (req, reply) => {
      const contentType = String(req.headers['content-type'] ?? '');
      const ok = verifyStorageSignature(
        s.opts.webhookSecret,
        req.params.key,
        Number(req.query.expires),
        contentType,
        String(req.query.sig ?? ''),
      );
      if (!ok) throw new HttpError(403, 'SIGNATURE_INVALID', 'upload URL is invalid or expired');
      const body = req.body as Buffer;
      if (!Buffer.isBuffer(body) || body.length === 0)
        throw new HttpError(400, 'EMPTY_UPLOAD', 'empty upload');
      s.objects.set(req.params.key, {
        contentType,
        size: body.length,
        at: new Date().toISOString(),
      });
      return reply.code(200).send({ stored: true, size: body.length });
    },
  );

  /** Metadata only (the mock keeps bytes out of memory dumps and logs). */
  app.get<{ Params: { key: string } }>('/mock/storage/:key', async (req) => {
    const o = s.objects.get(req.params.key);
    if (!o) throw new HttpError(404, 'NOT_FOUND', 'no such object');
    return o;
  });
}
