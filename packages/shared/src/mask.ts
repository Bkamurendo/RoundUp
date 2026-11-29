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
