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
