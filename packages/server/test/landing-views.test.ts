import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createTestServer, signIn, type TestServer } from './helpers/server.js';

const built = existsSync(resolve(__dirname, '../public/index.html'));

describe.runIf(built)('privacy-preserving landing page view counter', () => {
  let server: TestServer;

  beforeEach(() => {
    server = createTestServer({ SIGNUP_MODE: 'open' }, { serveWebApp: true });
  });

  afterEach(() => {
    server.close();
  });

  function totalViews(): number {
    const row = server.database.raw
      .prepare('SELECT COALESCE(SUM(views), 0) AS total FROM landing_views')
      .get() as { total: number };
    return row.total;
  }

  it('counts signed-out visits to / and ignores signed-in visits and artifact links', async () => {
    expect(totalViews()).toBe(0);

    const first = await server.request('/');
    expect(first.status).toBe(200);
    expect(totalViews()).toBe(1);

    await server.request('/');
    expect(totalViews()).toBe(2);

    // Artifact links and other paths do not count as landing page views.
    await server.request('/a/nonexistent-slug');
    expect(totalViews()).toBe(2);

    // Signed-in users hitting / see their dashboard, not the landing page.
    const user = await signIn(server, 'reader@example.com');
    await user.as('/');
    expect(totalViews()).toBe(2);
  });
});
