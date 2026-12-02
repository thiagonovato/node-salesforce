import type { SalesforceClient } from './client.js';
import {
  SalesforceError,
  type SalesforceGateway,
  type SalesforceLeadInput,
  type SalesforceUpsertResult,
} from './gateway.js';

type Client = Pick<SalesforceClient, 'findLead' | 'createLead' | 'updateLead'>;

const omitNulls = (o: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(Object.entries(o).filter(([, v]) => v !== null));

const consentFields = (l: SalesforceLeadInput) =>
  omitNulls({
    Campaign_Detail__c: l.campaignDetail,
    TCPA_Consent__c: l.tcpaConsent,
    Consent_Timestamp__c: l.consentTimestamp,
    Consent_Text__c: l.consentText,
    Consent_Proof_Url__c: l.consentProofUrl,
  });

/**
 * Spec 6.4: dedupe, route (new Leads only), then create or update.
 * REST upsert is not used (ADR 0006): it returns no Id for existing records and cannot update
 * only some fields when the external id differs. Do_Not_Call__c is never written here.
 */
export class LiveSalesforceGateway implements SalesforceGateway {
  readonly mode = 'live';

  constructor(
    private readonly client: Client,
    private readonly pickOwner: (lead: SalesforceLeadInput) => Promise<string | null>,
    private readonly log: { info(obj: object, msg: string): void },
  ) {}

  async upsertLead(lead: SalesforceLeadInput): Promise<SalesforceUpsertResult> {
    const existing = await this.client.findLead({
      externalId: lead.externalId,
      phone: lead.phone,
      email: lead.email,
    });

    if (!existing) {
      const ownerId = await this.pickOwner(lead);
      if (!ownerId) throw new SalesforceError('no routing rule', false);
      const salesforceId = await this.client.createLead({
        External_Id__c: lead.externalId,
        ...this.contactFields(lead),
        ...consentFields(lead),
        OwnerId: ownerId,
      });
      this.log.info({ salesforceId, case: 'created' }, 'salesforce.live.upsertLead');
      return { salesforceId, created: true, ownerId };
    }

    const sameLead = existing.externalId === lead.externalId;
    // Same external id = a retry of this very lead. Different = another touch of the same person:
    // keep first-touch identity and source, take only the latest campaign and consent proof.
    const fields = sameLead ? { ...this.contactFields(lead), ...consentFields(lead) } : consentFields(lead);
    await this.client.updateLead(existing.id, fields);
    this.log.info(
      { salesforceId: existing.id, case: sameLead ? 'retry' : 'linked' },
      'salesforce.live.upsertLead',
    );
    return {
      salesforceId: existing.id,
      created: false,
      ...(existing.doNotCall ? { needsReview: true } : {}),
    };
  }

  // State and PostalCode are not written: the integration user has no access to Lead address
  // fields and Salesforce rejects field permissions for them (ADR 0006). They stay in Postgres.
  private contactFields(l: SalesforceLeadInput): Record<string, unknown> {
    return omitNulls({
      FirstName: l.firstName,
      LastName: l.lastName,
      Company: 'Unknown',
      Email: l.email,
      Phone: l.phone,
      LeadSource: l.leadSource,
    });
  }
}
