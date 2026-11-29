import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Document storage for KYC uploads (ID image, selfie). Clients upload directly with a short-lived
 * presigned URL; the platform only keeps the object key (encrypted at rest).
 * OPEN-QUESTION: Q8 — hosting region decides the real provider (e.g. S3-compatible).
 */
export interface DocumentStorage {
  createUploadUrl(input: { key: string; contentType: string; expiresInSeconds: number }): Promise<{
    url: string;
    method: 'PUT';
    headers: Record<string, string>;
    expiresAt: string;
  }>;
}

export function storageSignature(
  secret: string,
  key: string,
  expires: number,
  contentType: string,
): string {
  return createHmac('sha256', secret).update(`${key}.${expires}.${contentType}`).digest('hex');
}

export function verifyStorageSignature(
  secret: string,
  key: string,
  expires: number,
  contentType: string,
  sig: string,
  now: Date = new Date(),
): boolean {
  if (!Number.isFinite(expires) || expires * 1000 < now.getTime()) return false;
  const expected = Buffer.from(storageSignature(secret, key, expires, contentType), 'hex');
  const actual = Buffer.from(sig, 'hex');
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

/** Presigned PUT URLs to the mock-partners object store (`PUT /storage/:key`). */
export class MockPartnersDocumentStorage implements DocumentStorage {
  constructor(
    private readonly baseUrl: string,
    private readonly secret: string,
  ) {}

  async createUploadUrl(input: { key: string; contentType: string; expiresInSeconds: number }) {
    const expires = Math.floor(Date.now() / 1000) + input.expiresInSeconds;
    const url = new URL(`/storage/${encodeURIComponent(input.key)}`, this.baseUrl);
    url.searchParams.set('expires', String(expires));
    url.searchParams.set(
      'sig',
      storageSignature(this.secret, input.key, expires, input.contentType),
    );
    return {
      url: url.toString(),
      method: 'PUT' as const,
      headers: { 'content-type': input.contentType },
      expiresAt: new Date(expires * 1000).toISOString(),
    };
  }
}
