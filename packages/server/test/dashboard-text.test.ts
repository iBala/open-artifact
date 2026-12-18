import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { contextOf } from '../src/http/app.js';
import { createTestServer, jsonBody, signIn, type TestServer, type SignedInUser } from './helpers/server.js';

/**
 * GET /api/v1/dashboards/:id/text: text and callout widgets rendered to HTML
 * on the server with the doc package's pipeline and sanitiser, so the web
 * viewer never loads that package. Access-checked like every dashboard read.
 */

let server: TestServer;
let owner: SignedInUser;

beforeEach(async () => {
  server = createTestServer({ SIGNUP_MODE: 'open' });
  owner = await signIn(server, 'owner@example.com');
});

afterEach(async () => {
  await contextOf(server.app).realtime.close();
  server.close();
});

async function makeDashboard() {
  const response = await owner.as(
    '/api/v1/dashboards',
    jsonBody({
      title: 'Notes',
      ops: [
        { op: 'add_widget', id: 'w:intro', type: 'text', layout: { x: 0, y: 0, w: 6, h: 2 }, props: { markdown: '**Hello** [site](https://example.com) <script>alert(1)</script>' } },
        { op: 'add_widget', id: 'w:note', type: 'callout', layout: { x: 6, y: 0, w: 6, h: 2 }, props: { tone: 'warning', text: 'Watch _this_ <img src=x onerror=alert(1)>' } },
        { op: 'add_widget', id: 'w:head', type: 'heading', layout: { x: 0, y: 2, w: 12, h: 1 }, props: { text: 'Plain heading' } },
      ],
    }),
  );
  const text = await response.text();
  expect(response.status, text).toBe(201);
  return JSON.parse(text) as { id: string; url: string };
}

describe('dashboard text HTML', () => {
  it('renders text and callout widgets with the doc pipeline, sanitised', async () => {
    const { id } = await makeDashboard();
    const response = await owner.as(`/api/v1/dashboards/${id}/text`);
    expect(response.status).toBe(200);
    const body = (await response.json()) as { revision: string; widgets: Record<string, { source: string; html: string }> };
    expect(Object.keys(body.widgets).sort()).toEqual(['w:intro', 'w:note']);
    expect(body.widgets['w:intro']!.html).toContain('<strong>Hello</strong>');
    expect(body.widgets['w:intro']!.html).toContain('href="https://example.com"');
    expect(body.widgets['w:intro']!.html).not.toContain('<script');
    expect(body.widgets['w:note']!.html).toContain('<em>this</em>');
    // Raw HTML is never passed through: it shows as text.
    expect(body.widgets['w:note']!.html).not.toContain('<img');
    expect(body.widgets['w:note']!.html).toContain('&lt;img');
    expect(body.widgets['w:intro']!.source).toMatch(/^\*\*Hello\*\*/);
    expect(body.revision).toMatch(/^[0-9a-z]+$/);
  });

  it('is refused to somebody the dashboard is not shared with, the same way as a missing one', async () => {
    const { id } = await makeDashboard();
    const stranger = await signIn(server, 'stranger@example.com');
    const response = await stranger.as(`/api/v1/dashboards/${id}/text`);
    expect(response.status).toBe(404);
  });
});
