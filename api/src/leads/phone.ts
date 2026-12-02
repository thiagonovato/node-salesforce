import { parsePhoneNumberFromString } from 'libphonenumber-js';

/** Returns E.164 for a valid US number, otherwise null. */
export function normalizeUsPhone(raw: string): string | null {
  const parsed = parsePhoneNumberFromString(raw, 'US');
  if (!parsed || parsed.country !== 'US' || !parsed.isValid()) return null;
  return parsed.number;
}
