import type pg from 'pg';
import type { Config } from '../config.js';
import { pickOwner } from '../routing/router.js';
import type { SalesforceClient } from './client.js';
import type { SalesforceGateway } from './gateway.js';
import { LiveSalesforceGateway } from './liveGateway.js';
import { StubSalesforceGateway } from './stubGateway.js';

export interface GatewayDeps {
  client: SalesforceClient | null;
  pool: pg.Pool;
  log: { info(obj: object, msg: string): void };
}

/** The sync worker gets the real gateway only in live mode; stub mode never touches the network. */
export function createGateway(config: Config, { client, pool, log }: GatewayDeps): SalesforceGateway {
  if (config.salesforceMode !== 'live') return new StubSalesforceGateway(log);
  if (!client) throw new Error('live mode needs a Salesforce client');
  return new LiveSalesforceGateway(
    client,
    (lead) => pickOwner(pool, { state: lead.state, source: lead.leadSource }),
    log,
  );
}
