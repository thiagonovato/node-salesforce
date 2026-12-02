import { Writable } from 'node:stream';
import type pg from 'pg';
import { describe, expect, it } from 'vitest';
import { buildApp } from '../../src/app.js';
import { loadConfig } from '../../src/config.js';
import { sign } from '../../src/http/hmac.js';
import { loggerOptions } from '../../src/logger.js';
import { validLead } from '../fixtures/lead.js';

describe('unexpected errors', () => {
  it('returns a generic 500 and logs neither the message nor driver fields (no PII)', async () => {
    const lines: string[] = [];
    const stream = new Writable({
      write(chunk, _enc, cb) {
        lines.push(String(chunk));
        cb();
      },
    });
    const pool = {
      query: async () => {
        throw Object.assign(new Error('bad json for 9415551234'), {
          code: '22P05',
          where: 'JSON data ... "phone":"(941) 555-1234"',
          detail: 'Jane Doe jane@example.com',
        });
      },
    } as unknown as pg.Pool;
    const config = loadConfig({ DATABASE_URL: 'postgres://x', WEBHOOK_SECRET_FACEBOOK: 'fb-secret' });
    const app = buildApp({ pool, config, salesforceMode: 'stub', logger: { ...loggerOptions('info'), stream } });
    const raw = JSON.stringify(validLead());
    const res = await app.inject({
      method: 'POST',
      url: '/webhooks/leads',
      headers: { 'content-type': 'application/json', 'x-source': 'facebook', 'x-signature': sign(raw, 'fb-secret') },
      payload: raw,
    });
    expect(res.statusCode).toBe(500);
    expect(res.json()).toEqual({ error: 'INTERNAL' });
    const logs = lines.join('');
    expect(logs).toContain('22P05');
    for (const pii of ['9415551234', '555-1234', 'Jane', 'jane@example.com', 'bad json']) {
      expect(logs).not.toContain(pii);
    }
    await app.close();
  });
});
