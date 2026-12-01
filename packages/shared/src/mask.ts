/** Mask a phone number for logs/admin views: keep country prefix hint and last 3 digits. */
export function maskPhone(phone: string): string {
  const digits = phone.replace(/\D/g, '');
  if (digits.length <= 3) return '***';
  return `${'*'.repeat(digits.length - 3)}${digits.slice(-3)}`;
}

/** Mask an ID number, keeping only the last 2 characters. */
export function maskIdNumber(id: string): string {
  const clean = id.replace(/\s/g, '');
  if (clean.length <= 2) return '**';
  return `${'*'.repeat(clean.length - 2)}${clean.slice(-2)}`;
}

/** Mask a person's name to initials, e.g. "Tendai Moyo" → "T***** M***". */
export function maskName(name: string | null | undefined): string | null {
  if (!name) return null;
  return name
    .trim()
    .split(/\s+/)
    .map((part) => `${part[0] ?? ''}${'*'.repeat(Math.max(part.length - 1, 1))}`)
    .join(' ');
}

/** Mask an account number, keeping the last 4 characters. */
export function maskAccount(account: string): string {
  const clean = account.replace(/\s/g, '');
  return clean.length <= 4 ? '****' : `${'*'.repeat(clean.length - 4)}${clean.slice(-4)}`;
}

/**
 * Remove personal data and secrets from free text we did not write (e.g. app crash messages
 * and stack traces): emails, long digit runs (phone, ID, account numbers), Zimbabwe-style ID
 * numbers, bearer/JWT tokens and long opaque strings. Errs on the side of removing.
 */
export function scrubText(text: string): string {
  return text
    .replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, '[email]')
    .replace(/\beyJ[\w-]+\.[\w-]+\.[\w-]+/g, '[token]')
    .replace(/\b(Bearer|Token)\s+\S+/gi, '$1 [token]')
    .replace(/\b\d{2}-?\d{6,7}[A-Z]\d{2}\b/gi, '[id]')
    .replace(/\+?\d[\d\s-]{6,}\d/g, '[number]')
    .replace(/\b[A-Za-z0-9_-]{32,}\b/g, '[redacted]');
}
