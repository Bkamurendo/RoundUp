import { type CountryCode, parsePhoneNumberFromString } from 'libphonenumber-js';
import { Errors } from '../common/api-error.js';

/** Normalise to E.164 (e.g. "077 123 4567" → "+263771234567"); rejects invalid numbers. */
export function normalisePhone(input: string, defaultRegion: string): string {
  const parsed = parsePhoneNumberFromString(input, defaultRegion as CountryCode);
  if (!parsed?.isValid()) {
    throw Errors.validation('Phone number is invalid', {
      fields: [{ path: 'phone', message: 'invalid phone number' }],
    });
  }
  return parsed.number;
}
