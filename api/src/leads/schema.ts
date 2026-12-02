import { z } from 'zod';

export const LEAD_SOURCES = ['facebook', 'google', 'landing_page'] as const;
export type LeadSource = (typeof LEAD_SOURCES)[number];

const consentSchema = z.object({
  given: z.boolean().optional(),
  text: z.string().max(5000).optional(),
  timestamp: z.iso.datetime().optional(),
  ip: z.union([z.ipv4(), z.ipv6()]).optional(),
  userAgent: z.string().max(1000).optional(),
  pageUrl: z.url().optional(),
  certificateUrl: z.url().optional(),
});

// Phone is validated by the TCPA gate, not here, so a bad phone becomes a stored 422.
// Consent is optional for the same reason: missing consent must reach the gate.
export const leadPayloadSchema = z.object({
  source: z.enum(LEAD_SOURCES),
  externalLeadId: z.string().min(1).max(100),
  firstName: z.string().min(1).max(80),
  lastName: z.string().min(1).max(80),
  email: z.email().optional(),
  phone: z.string().min(1).max(40),
  state: z.string().regex(/^[A-Z]{2}$/).optional(),
  postalCode: z.string().max(100).optional(),
  campaign: z.string().max(100).optional(),
  adId: z.string().max(100).optional(),
  consent: consentSchema.optional(),
});

export type LeadPayload = z.infer<typeof leadPayloadSchema>;

export function toSalesforceExternalId(source: LeadSource, externalLeadId: string): string {
  return `${source}:${externalLeadId}`;
}
