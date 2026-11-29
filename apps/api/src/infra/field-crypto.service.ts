import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  hkdfSync,
  randomBytes,
} from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { AppConfig } from '@roundup/shared';
import { APP_CONFIG } from '../config.module.js';

const PREFIX = 'enc:v1:';

/**
 * Derive the 32-byte master key. Production requires a base64 32-byte key (validated in config);
 * in other environments a placeholder string is stretched with SHA-256 so local setup just works.
 */
export function masterKeyFrom(value: string): Buffer {
  const decoded = Buffer.from(value, 'base64');
  if (decoded.length === 32) return decoded;
  return createHash('sha256').update(value).digest();
}

/**
 * Field-level encryption (AES-256-GCM) for personal data at rest, plus keyed hashing (HMAC-SHA256)
 * for lookups such as "find user by phone" without decrypting. Separate sub-keys via HKDF.
 */
export class FieldCrypto {
  private readonly encKey: Buffer;
  private readonly macKey: Buffer;

  constructor(masterKey: Buffer) {
    this.encKey = Buffer.from(hkdfSync('sha256', masterKey, Buffer.alloc(0), 'roundup:enc:v1', 32));
    this.macKey = Buffer.from(hkdfSync('sha256', masterKey, Buffer.alloc(0), 'roundup:mac:v1', 32));
  }

  encrypt(plaintext: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.encKey, iv);
    const ct = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return PREFIX + Buffer.concat([iv, tag, ct]).toString('base64url');
  }

  decrypt(value: string): string {
    if (!value.startsWith(PREFIX)) throw new Error('not an encrypted value');
    const raw = Buffer.from(value.slice(PREFIX.length), 'base64url');
    const decipher = createDecipheriv('aes-256-gcm', this.encKey, raw.subarray(0, 12));
    decipher.setAuthTag(raw.subarray(12, 28));
    return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8');
  }

  /** Deterministic keyed hash for equality lookups (hex). */
  hash(value: string, purpose: string): string {
    return createHmac('sha256', this.macKey).update(`${purpose}:${value}`).digest('hex');
  }
}

@Injectable()
export class FieldCryptoService extends FieldCrypto {
  constructor(@Inject(APP_CONFIG) config: AppConfig) {
    super(masterKeyFrom(config.DATA_ENCRYPTION_KEY));
  }
}
