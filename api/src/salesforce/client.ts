import { readFile } from 'node:fs/promises';
import jsforce from 'jsforce';
import jwt from 'jsonwebtoken';
import type { Config } from '../config.js';
import { SalesforceError } from './gateway.js';

const API_VERSION = '68.0';
const ASSERTION_TTL_SECONDS = 180;

export interface SalesforceLeadRecord {
  id: string;
  ownerId: string;
  externalId: string | null;
  doNotCall: boolean;
}

export interface SalesforceClient {
  /** Remaining daily API calls, from the Sforce-Limit-Info header (null if absent). */
  getApiUsage(): Promise<{ dailyApiRequestsRemaining: number | null }>;
  /** Lead with this external id, else the oldest unconverted Lead sharing the phone or email. */
  findLead(q: { externalId: string; phone: string; email: string | null }): Promise<SalesforceLeadRecord | null>;
  /** Returns the new Lead Id. */
  createLead(fields: Record<string, unknown>): Promise<string>;
  updateLead(id: string, fields: Record<string, unknown>): Promise<void>;
}

type SalesforceSettings = NonNullable<Config['salesforce']>;
interface Session {
  accessToken: string;
  instanceUrl: string;
}

/**
 * JWT Bearer auth against Salesforce (ADR 0003). The only module that imports jsforce.
 * Auth is lazy: building the client reads no file and opens no connection.
 * Messages never contain the key, the assertion, the token or the username.
 */
export function createSalesforceClient(cfg: SalesforceSettings): SalesforceClient {
  let session: Session | null = null;

  async function authenticate(): Promise<Session> {
    let key: string;
    try {
      key = await readFile(cfg.privateKeyPath, 'utf8');
    } catch {
      throw new SalesforceError('cannot read the private key: check SF_PRIVATE_KEY_PATH', false);
    }
    const assertion = jwt.sign({}, key, {
      algorithm: 'RS256',
      issuer: cfg.clientId,
      subject: cfg.username,
      audience: cfg.loginUrl,
      expiresIn: ASSERTION_TTL_SECONDS,
    });
    let res: Response;
    try {
      res = await fetch(`${cfg.loginUrl}/services/oauth2/token`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
          assertion,
        }),
      });
    } catch {
      throw new SalesforceError('salesforce token endpoint unreachable', true);
    }
    const body = (await res.json().catch(() => ({}))) as {
      access_token?: string;
      instance_url?: string;
      error?: string;
    };
    if (!res.ok || !body.access_token || !body.instance_url) {
      throw new SalesforceError(`salesforce auth failed: ${body.error ?? res.status}`, res.status >= 500);
    }
    session = { accessToken: body.access_token, instanceUrl: body.instance_url };
    return session;
  }

  // Salesforce error codes worth retrying (spec 6.4); everything else is a permanent failure.
  const RETRYABLE_CODES = new Set(['REQUEST_LIMIT_EXCEEDED', 'UNABLE_TO_LOCK_ROW', 'DUPLICATE_VALUE']);

  /** Messages carry the error code only: Salesforce messages can echo field values (PII). */
  const toError = (err: unknown): SalesforceError => {
    if (err instanceof SalesforceError) return err;
    const code = (err as { errorCode?: string }).errorCode;
    const retryable = !code || RETRYABLE_CODES.has(code) || code.startsWith('ERROR_HTTP_5');
    return new SalesforceError(`salesforce request failed: ${code ?? 'network'}`, retryable);
  };

  /** Runs fn on an authenticated connection; one re-authentication on an expired session, no loop. */
  async function withConnection<T>(fn: (conn: jsforce.Connection) => Promise<T>): Promise<T> {
    const connect = (s: Session) =>
      new jsforce.Connection({ instanceUrl: s.instanceUrl, accessToken: s.accessToken, version: API_VERSION });
    try {
      const s = session ?? (await authenticate());
      try {
        return await fn(connect(s));
      } catch (err) {
        if ((err as { errorCode?: string }).errorCode !== 'INVALID_SESSION_ID') throw err;
        return await fn(connect(await authenticate()));
      }
    } catch (err) {
      throw toError(err);
    }
  }

  // jsforce SOQL has no bind variables: escape backslash first, then the quote.
  const lit = (v: string): string => `'${v.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;

  interface LeadRow {
    Id: string;
    OwnerId: string;
    External_Id__c: string | null;
    Do_Not_Call__c: boolean;
  }

  return {
    // The integration license cannot read /limits (API_DISABLED_FOR_ORG), but every REST response
    // carries Sforce-Limit-Info, which jsforce parses into conn.limitInfo. The versions-resource
    // listing is the cheapest call any API user can make.
    getApiUsage() {
      return withConnection(async (conn) => {
        await conn.request(`/services/data/v${API_VERSION}/`);
        const usage = conn.limitInfo?.apiUsage;
        return { dailyApiRequestsRemaining: usage ? usage.limit - usage.used : null };
      });
    },

    findLead({ externalId, phone, email }) {
      const contact = [`Phone = ${lit(phone)}`, ...(email ? [`Email = ${lit(email)}`] : [])].join(' OR ');
      const soql =
        'SELECT Id, OwnerId, External_Id__c, Do_Not_Call__c FROM Lead ' +
        `WHERE External_Id__c = ${lit(externalId)} OR (IsConverted = false AND (${contact})) ` +
        'ORDER BY CreatedDate ASC LIMIT 5';
      return withConnection(async (conn) => {
        const rows = (await conn.query<LeadRow>(soql)).records;
        const row = rows.find((r) => r.External_Id__c === externalId) ?? rows[0];
        return row
          ? { id: row.Id, ownerId: row.OwnerId, externalId: row.External_Id__c, doNotCall: row.Do_Not_Call__c }
          : null;
      });
    },

    createLead(fields) {
      return withConnection(async (conn) => {
        // Our own dedupe (external id, phone, email) is the authority; the org's fuzzy duplicate rule must not drop a lead.
        const res = await conn.sobject('Lead').create(fields, { headers: { 'Sforce-Duplicate-Rule-Header': 'allowSave=true' } });
        if (!res.success || !res.id) throw new SalesforceError('salesforce request failed: CREATE_FAILED', false);
        return res.id;
      });
    },

    updateLead(id, fields) {
      return withConnection(async (conn) => {
        await conn.sobject('Lead').update({ Id: id, ...fields });
      });
    },
  };
}
