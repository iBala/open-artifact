import { test, expect, type Frame, type Page } from '@playwright/test';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { generateKeyPairSync, randomUUID, sign, type KeyObject } from 'node:crypto';
import { startServer, E2E_USER_EMAIL, type RunningServer } from '../src/server.js';

/**
 * A host app on another origin embeds a dashboard with embed.js
 * (DASHBOARDS_PRD.md §4, §7): the frame says oa:ready, the host answers with a
 * launch token it signed, the frame signs itself in with it and draws the
 * dashboard live. The host sets filters and hears resize, filter and click
 * events. A page on an origin the host did not register can neither frame it
 * nor drive it.
 */

let server: RunningServer;
let host: StaticServer;
let evil: StaticServer;
let hostKey: { privateKey: KeyObject; publicKey: KeyObject };
let workspaceId: string;
let launchTokensServed = 0;
let dashboardId = '';

interface StaticServer {
  origin: string;
  close: () => Promise<void>;
}

/** A tiny HTTP server on its own port: another origin than Open Artifact's. */
async function serveRoutes(routes: Record<string, () => { type: string; body: string }>): Promise<StaticServer> {
  const http: Server = createServer((request, response) => {
    const route = routes[new URL(request.url ?? '/', 'http://x').pathname];
    if (!route) {
      response.writeHead(404).end();
      return;
    }
    const { type, body } = route();
    response.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store' }).end(body);
  });
  await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
  return {
    origin,
    close: () =>
      new Promise<void>((resolve) => {
        http.closeAllConnections();
        http.close(() => resolve());
      }),
  };
}

const b64url = (value: Buffer | string) => Buffer.from(value).toString('base64url');

/** The host's backend signing a launch token for its signed-in person. */
function launchToken(): string {
  const now = Math.floor(Date.now() / 1000);
  const header = b64url(JSON.stringify({ alg: 'ES256', typ: 'JWT' }));
  const claims = b64url(
    JSON.stringify({ iss: 'acme', aud: server.baseUrl, sub: 'host-user-1', wid: workspaceId, email: 'pat@acme.test', name: 'Pat from Acme', roles: ['analyst'], iat: now, exp: now + 50, jti: randomUUID() }),
  );
  const signature = sign('sha256', Buffer.from(`${header}.${claims}`), { key: hostKey.privateKey, dsaEncoding: 'ieee-p1363' });
  return `${header}.${claims}.${b64url(signature)}`;
}

async function rest(path: string, body?: unknown, method = body === undefined ? 'GET' : 'POST') {
  const response = await server.as(path, {
    method,
    ...(body !== undefined ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
  });
  const text = await response.text();
  return { status: response.status, json: text ? JSON.parse(text) : null };
}

const ROWS = [
  { region: 'North', value: 120 },
  { region: 'North', value: 80 },
  { region: 'South', value: 200 },
  { region: 'East', value: 40 },
];

async function makeDashboard(): Promise<string> {
  const made = await rest('/api/v1/dashboards', {
    title: 'Acme sales',
    datasets: [{ dataset: 'd:sales', name: 'Sales', rows: ROWS }],
    ops: [
      { op: 'add_filter', id: 'f:region', type: 'select', label: 'Region', column: 'region' },
      {
        op: 'add_widget',
        id: 'w:by_region',
        type: 'bar',
        title: 'Value by region',
        layout: { x: 0, y: 0, w: 12, h: 4 },
        query: { dataset: 'd:sales', groupBy: ['region'], measures: [{ key: 'value', agg: 'sum', as: 'value' }] },
        props: { x_key: 'region', y_keys: ['value'] },
      },
    ],
  });
  expect(made.status, JSON.stringify(made.json)).toBe(201);
  const id = made.json.id as string;
  // Shared with the workspace the host acts for, so its person may read it.
  const shared = await rest(`/api/artifacts/${id}/sharing/workspace`, { role: 'viewer' }, 'PUT');
  expect(shared.status, JSON.stringify(shared.json)).toBe(200);
  return id;
}

function hostPage(dashboardId: string): string {
  return `<!doctype html><html><head><meta charset="utf-8"><title>Acme ERP</title></head><body>
<h1>Acme ERP</h1>
<div id="report"></div>
<script src="${server.baseUrl}/embed.js"></script>
<script>
  window.events = [];
  window.embed = OpenArtifact.embed({
    container: '#report',
    url: '${server.baseUrl}/embed/${dashboardId}?host=acme&chrome=none',
    getLaunchToken: function () { return fetch('/launch-token').then(function (r) { return r.text(); }); },
    onEvent: function (event) { window.events.push(event); },
  });
</script>
<iframe id="sibling" src="${evil.origin}/sibling" title="sibling"></iframe>
</body></html>`;
}

test.beforeEach(async () => {
  server = await startServer({ adminEmails: [E2E_USER_EMAIL] });
  hostKey = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  launchTokensServed = 0;
  dashboardId = '';
  evil = await serveRoutes({
    '/sibling': () => ({ type: 'text/html', body: '<!doctype html><title>sibling</title><p>another origin</p>' }),
    '/frame': () => ({ type: 'text/html', body: `<!doctype html><title>evil</title><iframe id="stolen" src="${server.baseUrl}/embed/${dashboardId}?host=acme"></iframe>` }),
  });
  host = await serveRoutes({
    '/': () => ({ type: 'text/html', body: hostPage(dashboardId) }),
    '/launch-token': () => {
      launchTokensServed += 1;
      return { type: 'text/plain', body: launchToken() };
    },
  });

  const listing = await rest('/api/workspaces');
  workspaceId = listing.json.current as string;
  const registered = await rest('/api/admin/hosts', {
    hostId: 'acme',
    name: 'Acme ERP',
    publicKey: hostKey.publicKey.export({ type: 'spki', format: 'pem' }).toString(),
    allowedWorkspaces: [workspaceId],
    allowedOrigins: [host.origin],
    scopes: ['dashboards:read', 'comments:read'],
    roleMap: { analyst: 'member' },
  });
  expect(registered.status, JSON.stringify(registered.json)).toBe(201);
  dashboardId = await makeDashboard();
});

test.afterEach(async ({ context }) => {
  await context.close();
  await server.stop();
  await host.close();
  await evil.close();
});

const embedFrame = (page: Page): Frame => {
  const frame = page.frames().find((candidate) => candidate.url().includes('/embed/'));
  if (!frame) throw new Error('the embed frame is not on the page');
  return frame;
};

const eventsOf = (page: Page) => page.evaluate(() => (window as unknown as { events: Array<Record<string, unknown>> }).events);

test('a host on another origin embeds a dashboard with embed.js and drives it', async ({ page }) => {
  await page.goto(host.origin);

  // The handshake: oa:ready (not signed in), the launch token, signed in.
  await expect.poll(async () => (await eventsOf(page)).map((event) => event.type)).toEqual(expect.arrayContaining(['oa:ready', 'oa:signed-in']));
  const ready = (await eventsOf(page)).find((event) => event.type === 'oa:ready')!;
  expect(ready.signedIn).toBe(false);
  expect(launchTokensServed).toBe(1);

  // Drawn, live, as the host's person.
  await expect.poll(() => page.frames().some((frame) => frame.url().includes('/embed/'))).toBe(true);
  const frame = embedFrame(page);
  const chart = frame.locator('[data-oa-widget-id="w:by_region"]');
  await expect(chart.locator('[data-oa-datum-key="South"]')).toBeVisible();

  // The session token lives only in the frame's memory: not in its address, not in storage.
  expect(frame.url()).not.toContain('oas_');
  const stored = await frame.evaluate(() => JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage }) + document.cookie);
  expect(stored).not.toContain('oas_');

  // Resize events size the frame.
  await expect.poll(async () => (await eventsOf(page)).some((event) => event.type === 'oa:resize' && Number(event.height) > 100)).toBe(true);
  const reported = (await eventsOf(page)).filter((event) => event.type === 'oa:resize').pop()!;
  await expect.poll(() => page.locator('#report iframe').evaluate((el) => (el as HTMLIFrameElement).style.height)).toBe(`${Math.ceil(Number(reported.height))}px`);

  // A change from an agent arrives live, over the frame's own bearer-signed socket.
  const read = await rest(`/api/v1/dashboards/${dashboardId}`);
  const edited = await rest(`/api/v1/dashboards/${dashboardId}/ops`, {
    mode: 'direct',
    base_revision: read.json.revision,
    ops: [{ op: 'add_widget', id: 'w:note', type: 'heading', layout: { x: 0, y: 5, w: 12, h: 1 }, props: { text: 'Written by an agent' } }],
  });
  expect(edited.status, JSON.stringify(edited.json)).toBe(200);
  await expect(frame.getByText('Written by an agent')).toBeVisible();

  // Filters set from the host.
  await page.evaluate(() => (window as unknown as { embed: { setFilters: (f: unknown) => void } }).embed.setFilters({ 'f:region': 'North' }));
  await expect(chart.locator('[data-oa-datum-key="South"]')).toHaveCount(0);
  await expect(chart.locator('[data-oa-datum-key="North"]')).toBeVisible();
  await expect
    .poll(async () => (await eventsOf(page)).filter((event) => event.type === 'oa:filters-changed').pop()?.filters)
    .toEqual({ 'f:region': 'North' });

  // A click on a widget is reported.
  await chart.locator('[data-oa-datum-key="North"]').click();
  await expect
    .poll(async () => (await eventsOf(page)).find((event) => event.type === 'oa:widget-click'))
    .toEqual(expect.objectContaining({ type: 'oa:widget-click', widgetId: 'w:by_region', datumKey: 'North' }));

  // A sibling frame from an origin the host never registered cannot drive it.
  const sibling = page.frames().find((candidate) => candidate.url().startsWith(evil.origin))!;
  await sibling.evaluate(() => {
    const target = window.parent.frames[0]!;
    target.postMessage({ type: 'oa:set-filters', filters: { 'f:region': 'South' } }, '*');
    target.postMessage({ type: 'oa:launch', launch_token: 'forged' }, '*');
  });
  await page.waitForTimeout(500);
  await expect(chart.locator('[data-oa-datum-key="North"]')).toBeVisible();
  await expect(chart.locator('[data-oa-datum-key="South"]')).toHaveCount(0);
  expect((await eventsOf(page)).filter((event) => event.type === 'oa:filters-changed')).toHaveLength(1);
  expect((await eventsOf(page)).some((event) => event.type === 'oa:error')).toBe(false);
});

test('a page on an origin the host did not register cannot frame the embed', async ({ page }) => {
  const refusals: string[] = [];
  page.on('console', (message) => {
    if (message.text().includes('frame-ancestors')) refusals.push(message.text());
  });
  await page.goto(`${evil.origin}/frame`);
  await expect.poll(() => refusals.length, { timeout: 10_000 }).toBeGreaterThan(0);
  const framed = page.frames().find((candidate) => candidate.url().includes('/embed/'));
  if (framed) await expect(framed.locator('[data-oa-embed]')).toHaveCount(0);
  expect(launchTokensServed).toBe(0);
});
