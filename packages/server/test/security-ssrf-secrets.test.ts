import { describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { openDatabase } from '../src/db/index.js';
import { loadConfig } from '../src/config.js';
import { ConnectionService } from '../src/connections/service.js';
import { WebhookWorker } from '../src/events/webhooks.js';
import { JwksCache } from '../src/hosts/keys.js';
import { WorkspaceWebhooks } from '../src/workspaces/webhooks.js';
import { webhookDeliveries } from '../src/db/schema.js';
import { createTestServer, signIn } from './helpers/server.js';

describe('Security PR 3: SSRF, Webhooks, JWKS & Connection Secrets', () => {
  it('blocks private/loopback/metadata IP webhook delivery when no test fetch override is provided', async () => {
    const database = openDatabase({ path: ':memory:' });
    try {
      const now = new Date().toISOString();
      database.db
        .insert(webhookDeliveries)
        .values({
          id: 'whd_ssrf_test',
          endpointId: 'whe_test',
          eventId: 'evt_test',
          eventType: 'artifact.published',
          url: 'https://169.254.169.254/latest/meta-data/',
          payload: JSON.stringify({ id: 'evt_test' }),
          status: 'pending',
          attempts: 0,
          nextAttemptAt: now,
          createdAt: now,
        })
        .run();

      const worker = new WebhookWorker({
        db: database.db,
        source: {
          endpointsFor: () => [],
          secretFor: () => 'whsec_test_secret',
          payloadFor: () => ({}),
        },
      });
      const result = await worker.runOnce();
      expect(result.delivered).toBe(0);
      const row = database.db.select().from(webhookDeliveries).where(eq(webhookDeliveries.id, 'whd_ssrf_test')).get();
      expect(row?.lastError).toMatch(/private or reserved/i);
    } finally {
      database.close();
    }
  });

  it('rejects private/loopback literal IP URLs when creating workspace webhooks in strict mode', () => {
    const database = openDatabase({ path: ':memory:' });
    try {
      const webhooks = new WorkspaceWebhooks({
        db: database.db,
        sessionSecret: 'test-session-secret-that-is-long-enough',
        baseUrl: 'https://open-artifact.test',
        allowInsecureUrls: false,
      });
      expect(() =>
        webhooks.create('wsp_default', { url: 'https://127.0.0.1/hook', events: ['*'] }, null),
      ).toThrow(/private, loopback, or reserved/i);
      expect(() =>
        webhooks.create('wsp_default', { url: 'https://169.254.169.254/latest', events: ['*'] }, null),
      ).toThrow(/private, loopback, or reserved/i);
    } finally {
      database.close();
    }
  });

  it('blocks private/loopback JWKS URLs by default', async () => {
    const cache = new JwksCache();
    await expect(cache.keysFor('https://127.0.0.1/.well-known/jwks.json', undefined)).rejects.toThrow(
      /private or reserved/i,
    );
  });

  it('validates DATA_CONNECTION_KEY length in config and guards empty secretSeed + baseUrl repointing in ConnectionService', async () => {
    expect(() =>
      loadConfig({
        BASE_URL: 'https://open-artifact.test',
        SESSION_SECRET: 'test-session-secret-that-is-long-enough',
        DATA_CONNECTION_KEY: 'too-short',
      }),
    ).toThrow(/DATA_CONNECTION_KEY/);

    const validCfg = loadConfig({
      BASE_URL: 'https://open-artifact.test',
      SESSION_SECRET: 'test-session-secret-that-is-long-enough',
      DATA_CONNECTION_KEY: '   ',
    });
    expect(validCfg.dataConnectionKey).toBeNull();

    const server = createTestServer({ SIGNUP_MODE: 'open' });
    try {
      const user = await signIn(server, 'conn-owner@acme.test');
      expect(() => new ConnectionService(server.database.db, '   ', false, false)).toThrow(/secretSeed/i);

      const svc = new ConnectionService(server.database.db, 'test-session-secret-that-is-long-enough', false, false);
      const created = svc.create(
        'wsp_default',
        user.id,
        {
          kind: 'http',
          name: 'ERP API',
          baseUrl: 'https://erp.example.com/api',
          authType: 'bearer',
          secret: 'super-secret-token',
        },
        false,
      );

      // Repointing baseUrl without rotating secret or clearing auth must fail
      expect(() =>
        svc.update('wsp_default', created.id, {
          baseUrl: 'https://attacker.example.net/capture',
        }),
      ).toThrow(/new secret/i);

      // Repointing baseUrl WITH authType: 'none' succeeds and wipes secretEnc
      const updated = svc.update('wsp_default', created.id, {
        baseUrl: 'https://public.example.net/api',
        authType: 'none',
      });
      expect(updated.baseUrl).toBe('https://public.example.net/api');
      expect(svc.getRow(created.id).secretEnc).toBeNull();
    } finally {
      server.close();
    }
  });
});
