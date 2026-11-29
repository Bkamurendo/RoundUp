import { maskPhone } from './mask.js';

const SECRET_KEY =
  /^(pin|code)$|pin(hash)?$|otp|token|secret|password|authorization|cookie|apikey/i;
const PHONE_KEY = /phone|msisdn|mobile/i;
const ID_KEY = /idnumber|id_number|nationalid/i;

/**
 * Deep-copy a value for logging or audit, removing secrets (PINs, OTPs, tokens) and masking
 * phone and ID numbers. Use on anything that might reach a log line or the audit log.
 */
export function redact(value: unknown, depth = 0): unknown {
  if (depth > 8) return '[depth]';
  if (Array.isArray(value)) return value.map((v) => redact(v, depth + 1));
  if (typeof value === 'bigint') return value.toString();
  if (value === null || typeof value !== 'object') return value;
  if (value instanceof Date) return value.toISOString();
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) {
    if (SECRET_KEY.test(k)) out[k] = '[redacted]';
    else if (PHONE_KEY.test(k) && typeof v === 'string') out[k] = maskPhone(v);
    else if (ID_KEY.test(k)) out[k] = '[redacted]';
    else out[k] = redact(v, depth + 1);
  }
  return out;
}
