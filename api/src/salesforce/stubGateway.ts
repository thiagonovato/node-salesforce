import { createHash } from 'node:crypto';
import type { SalesforceGateway, SalesforceLeadInput } from './gateway.js';

export class StubSalesforceGateway implements SalesforceGateway {
  readonly mode = 'stub';

  constructor(private readonly log: { info(obj: object, msg: string): void }) {}

  async upsertLead(lead: SalesforceLeadInput): Promise<{ salesforceId: string; created: boolean }> {
    // Only the external id is logged: no PII.
    this.log.info({ externalId: lead.externalId }, 'salesforce.stub.upsertLead');
    const hash = createHash('sha1').update(lead.externalId).digest('hex');
    return { salesforceId: '00Q' + hash.slice(0, 15).toUpperCase(), created: true };
  }
}
