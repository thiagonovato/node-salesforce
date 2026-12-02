import type { ClaimedLead } from '../leads/repository.js';
import type { LeadSource } from '../leads/schema.js';
import { toSalesforceExternalId } from '../leads/schema.js';

export class SalesforceError extends Error {
  constructor(
    message: string,
    readonly retryable: boolean,
  ) {
    super(message);
    this.name = 'SalesforceError';
  }
}

export interface SalesforceLeadInput {
  externalId: string;
  firstName: string;
  lastName: string;
  email: string | null;
  phone: string;
  state: string | null;
  postalCode: string | null;
  leadSource: LeadSource;
  campaignDetail: string | null;
  tcpaConsent: true;
  consentTimestamp: string;
  consentText: string;
  consentProofUrl: string | null;
}

export interface SalesforceUpsertResult {
  salesforceId: string;
  created: boolean;
  /** Owner assigned to a newly created Lead. */
  ownerId?: string;
  /** A human must look at this lead (e.g. it matched a Lead flagged Do Not Call). */
  needsReview?: boolean;
}

/** Port: the worker depends on this; the real jsforce gateway plugs in later. */
export interface SalesforceGateway {
  readonly mode: string;
  upsertLead(lead: SalesforceLeadInput): Promise<SalesforceUpsertResult>;
}

export function toSalesforceLeadInput(lead: ClaimedLead): SalesforceLeadInput {
  const c = lead.consent;
  if (!c?.timestamp || !c.text) throw new SalesforceError('consent missing on accepted lead', false);
  return {
    externalId: toSalesforceExternalId(lead.source, lead.externalLeadId),
    firstName: lead.firstName,
    lastName: lead.lastName,
    email: lead.email,
    phone: lead.phoneE164,
    state: lead.state,
    postalCode: lead.postalCode,
    leadSource: lead.source,
    campaignDetail: lead.campaign,
    tcpaConsent: true,
    consentTimestamp: c.timestamp,
    consentText: c.text,
    consentProofUrl: c.certificateUrl ?? c.pageUrl ?? null,
  };
}
