import { readFile } from 'node:fs/promises';
import jsforce from 'jsforce';
import jwt from 'jsonwebtoken';
import type { Config } from '../config.js';
import { SalesforceError } from './gateway.js';

const API_VERSION = '68.0';
const ASSERTION_TTL_SECONDS = 180;

export interface SalesforceClient {
  getLimits(): Promise<{ dailyApiRequestsRemaining: number | null }>;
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

  async function readLimits(s: Session): Promise<Record<string, { Remaining?: number }>> {
    const conn = new jsforce.Connection({
      instanceUrl: s.instanceUrl,
      accessToken: s.accessToken,
      version: API_VERSION,
    });
    return conn.request<Record<string, { Remaining?: number }>>(`/services/data/v${API_VERSION}/limits`);
  }

  const toError = (err: unknown): SalesforceError =>
    err instanceof SalesforceError
      ? err
      : new SalesforceError(
          `salesforce request failed: ${(err as { errorCode?: string }).errorCode ?? 'network'}`,
          (err as { errorCode?: string }).errorCode !== 'INVALID_SESSION_ID',
        );

  return {
    async getLimits() {
      try {
        let s = session ?? (await authenticate());
        let limits;
        try {
          limits = await readLimits(s);
        } catch (err) {
          if ((err as { errorCode?: string }).errorCode !== 'INVALID_SESSION_ID') throw err;
          s = await authenticate(); // expired session: re-authenticate once, no loop
          limits = await readLimits(s);
        }
        return { dailyApiRequestsRemaining: limits.DailyApiRequests?.Remaining ?? null };
      } catch (err) {
        throw toError(err);
      }
    },
  };
}
