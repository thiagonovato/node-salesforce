import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';

describe('loadConfig', () => {
  it('parses defaults', () => {
    const c = loadConfig({ DATABASE_URL: 'postgres://x', WEBHOOK_SECRET_FACEBOOK: 'a,b' });
    expect(c.port).toBe(3000);
    expect(c.syncPollIntervalMs).toBe(2000);
    expect(c.syncMaxAttempts).toBe(12);
    expect(c.webhookSecrets.facebook).toEqual(['a', 'b']);
    expect(c.webhookSecrets.google).toEqual([]);
  });
  it('throws without DATABASE_URL', () => {
    expect(() => loadConfig({})).toThrow(/DATABASE_URL/);
  });
  it('rejects unknown SALESFORCE_MODE', () => {
    expect(() => loadConfig({ DATABASE_URL: 'postgres://x', SALESFORCE_MODE: 'bogus' })).toThrow(
      /SALESFORCE_MODE/,
    );
  });
  it('migrationsDir defaults to cwd/migrations', () => {
    const c = loadConfig({ DATABASE_URL: 'postgres://x' });
    expect(c.migrationsDir).toBe(path.resolve(process.cwd(), 'migrations'));
  });

  describe('live Salesforce mode', () => {
    const live = {
      DATABASE_URL: 'postgres://x',
      SALESFORCE_MODE: 'live',
      SF_CLIENT_ID: 'cid',
      SF_USERNAME: 'integration@example.test',
      SF_PRIVATE_KEY_PATH: '~/.terramark/server.key',
    };
    it('stub mode ignores missing SF_* variables', () => {
      const c = loadConfig({ DATABASE_URL: 'postgres://x' });
      expect(c.salesforceMode).toBe('stub');
      expect(c.salesforce).toBeNull();
    });
    it('live mode builds the salesforce settings and expands ~ in the key path', () => {
      const c = loadConfig(live);
      expect(c.salesforceMode).toBe('live');
      expect(c.salesforce).toEqual({
        loginUrl: 'https://login.salesforce.com',
        clientId: 'cid',
        username: 'integration@example.test',
        privateKeyPath: path.join(os.homedir(), '.terramark/server.key'),
      });
    });
    it('live mode without SF_CLIENT_ID names the variable, never a value', () => {
      const { SF_CLIENT_ID: _omit, ...rest } = live;
      expect(() => loadConfig(rest)).toThrow('Invalid configuration: SF_CLIENT_ID');
    });
  });
});
