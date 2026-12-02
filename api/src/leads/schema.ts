import { z } from 'zod';

export const LEAD_SOURCES = ['facebook', 'google', 'landing_page'] as const;
export type LeadSource = (typeof LEAD_SOURCES)[number];

// Postgres text/jsonb cannot hold NUL; reject it at the edge instead of failing in the DB with a 500.
const noNul = (s: string) => !s.includes('\u0000');
const str = () => z.string().refine(noNul, 'must not contain NUL');

// Keeps the value inside timestamptz range and rules out nonsense years.
const consentTimestamp = z.iso
  .datetime()
  .refine((v) => {
    const year = new Date(v).getUTCFullYear();
    return year >= 2000 && year <= 2100;
  }, 'timestamp out of range');

const consentSchema = z.object({
  given: z.boolean().optional(),
  text: str().max(5000).optional(),
  timestamp: consentTimestamp.optional(),
  ip: z.union([z.ipv4(), z.ipv6()]).optional(),
  userAgent: str().max(1000).optional(),
  pageUrl: z.url().refine(noNul).optional(),
  certificateUrl: z.url().refine(noNul).optional(),
});

// Phone is validated by the TCPA gate, not here, so a bad phone becomes a stored 422.
// Consent is optional for the same reason: missing consent must reach the gate.
export const leadPayloadSchema = z.object({
  source: z.enum(LEAD_SOURCES),
  // Salesforce External_Id__c is Text(100) and stores "<source>:<id>"; longest source prefix is 13 chars.
  externalLeadId: str().min(1).max(87),
  // Lead.FirstName holds 40 characters, Lead.LastName 80, Lead.PostalCode 20.
  firstName: str().min(1).max(40),
  lastName: str().min(1).max(80),
  email: z.email().optional(),
  phone: str().min(1).max(40),
  state: z.string().regex(/^[A-Z]{2}$/).optional(),
  postalCode: str().max(20).optional(),
  campaign: str().max(100).optional(),
  adId: str().max(100).optional(),
  consent: consentSchema.optional(),
});

export type LeadPayload = z.infer<typeof leadPayloadSchema>;

export function toSalesforceExternalId(source: LeadSource, externalLeadId: string): string {
  return `${source}:${externalLeadId}`;
}
