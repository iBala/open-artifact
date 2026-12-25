import { describe, it, expect, afterEach } from 'vitest';
import { createTestServer, signIn, jsonBody, type TestServer } from './helpers/server.js';
import { contextOf } from '../src/http/app.js';
import { isScheduleDue } from '../src/dashboards/scheduler.js';

describe('Data connections, on-demand refresh, and scheduled dashboard sync', () => {
  let server: TestServer | null = null;

  afterEach(async () => {
    if (server) {
      await server.close();
      server = null;
    }
  });

  it('evaluates daily, hourly, and interval schedules accurately', () => {
    const daily = { cadence: 'daily' as const, hour_utc: 2 };
    expect(isScheduleDue(daily, null, new Date('2026-12-25T01:30:00Z'))).toBe(false);
    expect(isScheduleDue(daily, null, new Date('2026-12-25T02:05:00Z'))).toBe(true);
    expect(isScheduleDue(daily, '2026-12-25T02:01:00Z', new Date('2026-12-25T14:00:00Z'))).toBe(false);
    expect(isScheduleDue(daily, '2026-12-24T02:01:00Z', new Date('2026-12-25T02:05:00Z'))).toBe(true);

    const hourly = { cadence: 'hourly' as const };
    expect(isScheduleDue(hourly, '2026-12-25T05:10:00Z', new Date('2026-12-25T05:55:00Z'))).toBe(false);
    expect(isScheduleDue(hourly, '2026-12-25T05:10:00Z', new Date('2026-12-25T06:01:00Z'))).toBe(true);

    const interval = { cadence: 'interval' as const, interval_minutes: 30 };
    expect(isScheduleDue(interval, '2026-12-25T05:00:00Z', new Date('2026-12-25T05:20:00Z'))).toBe(false);
    expect(isScheduleDue(interval, '2026-12-25T05:00:00Z', new Date('2026-12-25T05:35:00Z'))).toBe(true);
  });

  it('creates connections, pulls live internal_metrics on demand, enforces viewer_refresh, and runs scheduler', async () => {
    server = createTestServer({
      SIGNUP_MODE: 'open',
      ADMIN_EMAILS: 'admin@appliedai.club',
    });
    const admin = await signIn(server, 'admin@appliedai.club');
    const viewer = await signIn(server, 'viewer@appliedai.club');

    // Non-admin cannot create connections
    const denied = await viewer.as('/api/connections', jsonBody({ kind: 'internal_metrics', name: 'Metrics' }));
    expect(denied.status).toBe(403);

    // Instance admin creates internal_metrics connection + HTTP connection with secret
    const metricsConnRes = await admin.as(
      '/api/connections',
      jsonBody({ kind: 'internal_metrics', name: 'Platform Metrics' }),
    );
    expect(metricsConnRes.status).toBe(201);
    const metricsConn = (await metricsConnRes.json()) as { id: string; kind: string; hasSecret: boolean };
    expect(metricsConn.kind).toBe('internal_metrics');
    expect(metricsConn.hasSecret).toBe(false);

    const httpConnRes = await admin.as(
      '/api/connections',
      jsonBody({
        kind: 'http',
        name: 'ERP API',
        baseUrl: 'https://erp.example.com/api',
        authType: 'header',
        authHeader: 'X-API-Key',
        secret: 'super-secret-value',
      }),
    );
    expect(httpConnRes.status).toBe(201);
    const listed = (await (await admin.as('/api/connections')).json()) as {
      connections: { id: string; hasSecret: boolean; secret?: string }[];
    };
    expect(listed.connections).toHaveLength(2);
    expect(listed.connections.some((c) => c.hasSecret && c.secret === undefined)).toBe(true);

    // Forbidden header names are rejected
    const badHeader = await admin.as(
      '/api/connections',
      jsonBody({
        kind: 'http',
        name: 'Bad',
        baseUrl: 'https://erp.example.com',
        authType: 'header',
        authHeader: 'Cookie',
        secret: 'abc',
      }),
    );
    expect(badHeader.status).toBe(400);

    // Create a dashboard and attach d:users to internal_metrics with a daily schedule
    const dashRes = await admin.as(
      '/api/v1/dashboards',
      jsonBody({ title: 'Live Platform Metrics' }),
    );
    expect(dashRes.status).toBe(201);
    const dash = (await dashRes.json()) as { id: string };

    // Share with viewer (view-only)
    await admin.as(`/api/artifacts/${dash.id}/sharing/people`, jsonBody({ email: 'viewer@appliedai.club', role: 'viewer' }));

    // Create dataset + set connection source with daily schedule
    const editRes = await admin.as(
      `/api/v1/dashboards/${dash.id}/ops`,
      jsonBody({
        mode: 'direct',
        ops: [
          {
            op: 'put_dataset',
            dataset: 'd:users',
            name: 'Users',
            schema: [
              { key: 'user_id', type: 'string' },
              { key: 'email', type: 'string' },
            ],
            rows: [],
          },
          {
            op: 'set_data_source',
            dataset: 'd:users',
            source: {
              connection_id: metricsConn.id,
              resource: 'users',
              schedule: { cadence: 'daily', hour_utc: 1 },
            },
          },
        ],
      }),
    );
    expect(editRes.status, await editRes.clone().text()).toBe(200);

    // Viewer cannot refresh while viewer_refresh is false
    const viewerBlocked = await viewer.as(`/api/v1/dashboards/${dash.id}/datasets/d:users/pull`, jsonBody({}));
    expect(viewerBlocked.status).toBe(403);

    // Enable viewer_refresh
    const enableViewer = await admin.as(
      `/api/v1/dashboards/${dash.id}/ops`,
      jsonBody({
        mode: 'direct',
        ops: [
          {
            op: 'set_settings',
            refresh_policy: { mode: 'pull', viewer_refresh: true },
          },
        ],
      }),
    );
    expect(enableViewer.status).toBe(200);

    // Viewer can now pull fresh live rows on demand!
    const pullRes = await viewer.as(`/api/v1/dashboards/${dash.id}/datasets/d:users/pull`, jsonBody({}));
    expect(pullRes.status).toBe(200);
    const pulled = (await pullRes.json()) as { row_count: number; version: number; stored: boolean };
    expect(pulled.stored).toBe(true);
    expect(pulled.row_count).toBe(2); // admin + viewer

    // Sync runs history recorded the manual run
    const runsRes = await admin.as(`/api/v1/dashboards/${dash.id}/sync-runs`);
    expect(runsRes.status).toBe(200);
    const runsBody = (await runsRes.json()) as { runs: { trigger: string; status: string; rowCount: number }[] };
    expect(runsBody.runs).toHaveLength(1);
    expect(runsBody.runs[0]).toMatchObject({ trigger: 'manual', status: 'ok', rowCount: 2 });

    // Scheduler tick on the same day skips it (already ran today)
    const scheduler = contextOf(server.app).dashboardScheduler;
    const sameDay = await scheduler.tick(new Date());
    expect(sameDay.attempted).toBe(0);

    // Scheduler tick tomorrow at 02:00 UTC runs it automatically!
    const tomorrow = new Date(Date.now() + 26 * 3600_000);
    tomorrow.setUTCHours(2, 0, 0, 0);
    const nextDay = await scheduler.tick(tomorrow);
    expect(nextDay).toEqual({ attempted: 1, succeeded: 1, failed: 0 });

    const runsAfter = (await (await admin.as(`/api/v1/dashboards/${dash.id}/sync-runs`)).json()) as {
      runs: { trigger: string; status: string }[];
    };
    expect(runsAfter.runs[0]).toMatchObject({ trigger: 'scheduled', status: 'ok' });
  });
});
