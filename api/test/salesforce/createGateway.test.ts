import type pg from 'pg';
import { describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../../src/config.js';
import type { SalesforceClient } from '../../src/salesforce/client.js';
import { createGateway } from '../../src/salesforce/createGateway.js';

const log = { info: vi.fn() };
const pool = {} as pg.Pool;
const client = {} as SalesforceClient;
const liveEnv = {
  DATABASE_URL: 'postgres://x',
  SALESFORCE_MODE: 'live',
  SF_CLIENT_ID: 'cid',
  SF_USERNAME: 'integration@example.test',
  SF_PRIVATE_KEY_PATH: '/tmp/k',
};

describe('createGateway', () => {
  it('stub mode yields the stub gateway', () => {
    const g = createGateway(loadConfig({ DATABASE_URL: 'postgres://x' }), { client: null, pool, log });
    expect(g.mode).toBe('stub');
  });

  it('live mode with a client yields the live gateway', () => {
    expect(createGateway(loadConfig(liveEnv), { client, pool, log }).mode).toBe('live');
  });

  it('live mode without a client is a programming error', () => {
    expect(() => createGateway(loadConfig(liveEnv), { client: null, pool, log })).toThrow(/client/i);
  });
});
