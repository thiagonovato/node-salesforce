import { normalizeUsPhone } from './phone.js';
import type { LeadPayload } from './schema.js';

export type RejectionReason = 'CONSENT_MISSING' | 'CONSENT_INCOMPLETE' | 'INVALID_PHONE' | 'ON_DNC';

export type GateResult =
  | { accepted: true; phoneE164: string }
  | { accepted: false; reason: RejectionReason; phoneE164: string | null };

/** Rules run in order; the first failure wins (spec §6.3). */
export async function evaluateTcpa(
  lead: LeadPayload,
  isOnDnc: (phoneE164: string) => Promise<boolean>,
): Promise<GateResult> {
  const c = lead.consent;
  if (!c || c.given !== true) return { accepted: false, reason: 'CONSENT_MISSING', phoneE164: null };
  if (!c.text || !c.timestamp || !c.ip || !c.pageUrl) {
    return { accepted: false, reason: 'CONSENT_INCOMPLETE', phoneE164: null };
  }
  const phoneE164 = normalizeUsPhone(lead.phone);
  if (!phoneE164) return { accepted: false, reason: 'INVALID_PHONE', phoneE164: null };
  if (await isOnDnc(phoneE164)) return { accepted: false, reason: 'ON_DNC', phoneE164 };
  return { accepted: true, phoneE164 };
}
