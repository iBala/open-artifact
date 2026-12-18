/**
 * Serving under OA_BASE_PATH (DASHBOARDS_PRD.md §7): every route under the
 * prefix, nothing outside it, and everything the server hands a browser
 * (redirects, cookie paths, OAuth metadata, links, the app's document, the
 * realtime socket) under it too. Without a base path nothing changes.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { existsSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import type { AddressInfo, Socket } from 'node:net';
import type { Server as HttpServer } from 'node:http';
import { serve } from '@hono/node-server';
import WebSocket from 'ws';
import { loadConfig } from '../src/config.js';
import { realtimeOf } from '../src/http/app.js';
import { appPathOf, prefixRootRelative, publicPath } from '../src/http/base-path.js';
import { shellUnder } from '../src/http/routes/web-app.js';
import { createTestServer, jsonBody, signIn, signInCodeFor, TEST_BASE_URL, type TestServer } from './helpers/server.js';

const BASE = '/artifacts';
const ENV = { BASE_URL: 'https://artifacts.test', SESSION_SECRET: 'test-session-secret-that-is-long-enough', NODE_ENV: 'test' };

describe('OA_BASE_PATH in the config', () => {
  it('is empty by default and leaves BASE_URL and the cookie path as they were', () => {
    const config = loadConfig(ENV);
    expect(config.basePath).toBe('');
    expect(config.baseUrl).toBe('https://artifacts.test');
    expect(config.hosts.cookiePath).toBe('/');
  });

  it('appends the base path to BASE_URL and scopes cookies to it', () => {
    const config = loadConfig({ ...ENV, OA_BASE_PATH: '/artifacts/' });
    expect(config.basePath).toBe('/artifacts');
    expect(config.baseUrl).toBe('https://artifacts.test/artifacts');
    expect(config.hosts.cookiePath).toBe('/artifacts');
  });

  it('accepts a BASE_URL that already ends in the base path', () => {
    const config = loadConfig({ ...ENV, BASE_URL: 'https://artifacts.test/artifacts', OA_BASE_PATH: '/artifacts' });
    expect(config.baseUrl).toBe('https://artifacts.test/artifacts');
  });

  it('lets OA_COOKIE_PATH still say otherwise', () => {
    expect(loadConfig({ ...ENV, OA_BASE_PATH: '/artifacts', OA_COOKIE_PATH: '/' }).hosts.cookiePath).toBe('/');
  });

  it('refuses a malformed base path, and a BASE_URL path that contradicts it', () => {
    expect(() => loadConfig({ ...ENV, OA_BASE_PATH: 'artifacts' })).toThrow(/OA_BASE_PATH/);
    expect(() => loadConfig({ ...ENV, OA_BASE_PATH: '/a b' })).toThrow(/OA_BASE_PATH/);
    expect(() => loadConfig({ ...ENV, OA_BASE_PATH: '/x/../y' })).toThrow(/OA_BASE_PATH/);
    expect(() => loadConfig({ ...ENV, BASE_URL: 'https://artifacts.test/other', OA_BASE_PATH: '/artifacts' })).toThrow(/OA_BASE_PATH/);
  });
});

describe('the path helpers', () => {
  it('maps public paths to app paths, and nothing outside the base', () => {
    expect(appPathOf(BASE, '/artifacts')).toBe('/');
    expect(appPathOf(BASE, '/artifacts/')).toBe('/');
    expect(appPathOf(BASE, '/artifacts/api/x')).toBe('/api/x');
    expect(appPathOf(BASE, '/artifactsx/api')).toBeNull();
    expect(appPathOf(BASE, '/api/x')).toBeNull();
    // RFC 8414 / 9728 path insertion at the origin's root.
    expect(appPathOf(BASE, '/.well-known/oauth-authorization-server/artifacts')).toBe('/.well-known/oauth-authorization-server');
    expect(appPathOf(BASE, '/.well-known/oauth-protected-resource/artifacts/mcp')).toBe('/.well-known/oauth-protected-resource/mcp');
    expect(appPathOf(BASE, '/.well-known/oauth-protected-resource/other/mcp')).toBeNull();
  });

  it('builds public paths and rewrites root-relative addresses in server HTML', () => {
    expect(publicPath('', '/login')).toBe('/login');
    expect(publicPath(BASE, '/login')).toBe('/artifacts/login');
    expect(publicPath(BASE, '/')).toBe('/artifacts/');
    const html = '<a href="/a/x">x</a><img src="/api/assets/1"><a href="//evil.test/">e</a><a href="https://x.test/">o</a><a href="#h">h</a>';
    expect(prefixRootRelative(html, '')).toBe(html);
    expect(prefixRootRelative(html, BASE)).toBe(
      '<a href="/artifacts/a/x">x</a><img src="/artifacts/api/assets/1"><a href="//evil.test/">e</a><a href="https://x.test/">o</a><a href="#h">h</a>',
    );
  });

  it('serves the relative build at the root exactly as a root build, and under a path with the path', () => {
    const built = '<html><head><link rel="icon" href="./favicon.svg"><script type="module" crossorigin src="./assets/index-1.js"></script></head></html>';
    expect(shellUnder(built, '')).toBe('<html><head><link rel="icon" href="/favicon.svg"><script type="module" crossorigin src="/assets/index-1.js"></script></head></html>');
    const under = shellUnder(built, BASE);
    expect(under).toContain('<meta name="oa-base-path" content="/artifacts" />');
    expect(under).toContain('src="/artifacts/assets/index-1.js"');
    expect(under).toContain('href="/artifacts/favicon.svg"');
    // An already-absolute document (an older build) is left alone at the root.
    const absolute = '<html><head><script src="/assets/a.js"></script></head></html>';
    expect(shellUnder(absolute, '')).toBe(absolute);
  });
});

describe('an instance under /artifacts', () => {
  let server: TestServer;
  /** A request at a public path, as the browser sends it. */
  const at = (path: string, init?: RequestInit) => server.app.request(new Request(`${TEST_BASE_URL}${path}`, init));
  /** The same server, seen from inside the base path, for the shared helpers. */
  const inside = (): TestServer => ({ ...server, request: (path, init) => at(`${BASE}${path}`, init) });

  beforeEach(() => {
    server = createTestServer({ SIGNUP_MODE: 'open', OA_BASE_PATH: BASE });
  });
  afterEach(() => server.close());

  it('answers the API under the base path and not at the root', async () => {
    expect((await at('/artifacts/healthz')).status).toBe(200);
    const me = await at('/artifacts/api/auth/me');
    expect(me.status).toBe(401);
    expect(((await me.json()) as { error: { code: string } }).error.code).toBe('unauthenticated');
    const root = await at('/api/auth/me');
    expect(root.status).toBe(404);
    expect(((await root.json()) as { error: { code: string } }).error.code).toBe('not_found');
    expect((await at('/artifactsfoo/api/auth/me')).status).toBe(404);
  });

  it('still answers the container health check at the root, and sends the bare origin to the base', async () => {
    expect((await at('/healthz')).status).toBe(200);
    const root = await at('/');
    expect(root.status).toBe(302);
    expect(root.headers.get('location')).toBe('/artifacts/');
  });

  it('signs in with a session cookie scoped to the base path', async () => {
    await at('/artifacts/api/auth/code', jsonBody({ email: 'pat@example.com' }));
    const verified = await at('/artifacts/api/auth/verify-code', jsonBody({ email: 'pat@example.com', code: signInCodeFor(server, 'pat@example.com') }));
    expect(verified.status).toBe(200);
    const cookie = verified.headers.get('set-cookie') ?? '';
    expect(cookie).toMatch(/^oa_session=/);
    expect(cookie).toContain('Path=/artifacts');
    const me = await at('/artifacts/api/auth/me', { headers: { Cookie: cookie.split(';')[0]! } });
    expect(me.status).toBe(200);

    const out = await at('/artifacts/api/auth/sign-out', { method: 'POST', headers: { Cookie: cookie.split(';')[0]! } });
    expect(out.headers.get('set-cookie') ?? '').toContain('Path=/artifacts');
  });

  it('builds artifact links from BASE_URL plus the base path', async () => {
    const owner = await signIn(inside(), 'owner@example.com');
    const published = await owner.publish({ type: 'markdown', content: '# Hi' });
    expect(published.url).toBe(`${TEST_BASE_URL}/artifacts/a/${published.slug}`);
  });

  it('publishes OAuth metadata with an issuer and endpoints under the base path', async () => {
    const metadata = (await (await at('/artifacts/.well-known/oauth-authorization-server')).json()) as Record<string, string>;
    expect(metadata.issuer).toBe(`${TEST_BASE_URL}/artifacts`);
    expect(metadata.authorization_endpoint).toBe(`${TEST_BASE_URL}/artifacts/oauth/authorize`);
    expect(metadata.token_endpoint).toBe(`${TEST_BASE_URL}/artifacts/oauth/token`);
    expect(metadata.registration_endpoint).toBe(`${TEST_BASE_URL}/artifacts/oauth/register`);

    // The path-inserted form a client derives from that issuer (RFC 8414 §3.1).
    const inserted = (await (await at('/.well-known/oauth-authorization-server/artifacts')).json()) as Record<string, string>;
    expect(inserted.issuer).toBe(`${TEST_BASE_URL}/artifacts`);

    const resource = (await (await at('/.well-known/oauth-protected-resource/artifacts/mcp')).json()) as { resource: string; authorization_servers: string[] };
    expect(resource.resource).toBe(`${TEST_BASE_URL}/artifacts/mcp`);
    expect(resource.authorization_servers).toEqual([`${TEST_BASE_URL}/artifacts`]);

    const challenge = await at('/artifacts/mcp', jsonBody({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }));
    expect(challenge.status).toBe(401);
    expect(challenge.headers.get('www-authenticate') ?? '').toContain(`${TEST_BASE_URL}/artifacts/.well-known/oauth-protected-resource/mcp`);
  });

  it('redirects to sign-in under the base path', async () => {
    const response = await at('/artifacts/auth/device?code=ABCD-EFGH');
    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toBe(`/artifacts/login?redirectTo=${encodeURIComponent('/auth/device?code=ABCD-EFGH')}`);
  });

  it('points a public doc’s links and stored images under the base path', async () => {
    const owner = await signIn(inside(), 'owner@example.com');
    const doc = await owner.publish({ type: 'doc', content: '# Plan\n\n![chart](/api/assets/abc123)\n\n[site](https://example.org/x)' });
    const made = await owner.as(`/api/artifacts/${doc.id}/sharing/public`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ isPublic: true }) });
    expect(made.status).toBe(200);
    // Read as a stranger: the public rendering, with off-site links through /leaving.
    const html = await (await at(`/artifacts/a/${doc.slug}/content`)).text();
    expect(html).not.toMatch(/(src|href)="\/(?!artifacts\/)[a-z]/);
    expect(html).toContain('src="/artifacts/api/assets/abc123"');
    expect(html).toContain(`href="/artifacts/leaving?to=${encodeURIComponent('https://example.org/x')}"`);
  });
});

const shellPath = resolve(__dirname, '../public/index.html');
const built = existsSync(shellPath);

describe.runIf(built)('the web app under /artifacts', () => {
  let server: TestServer;
  const at = (path: string) => server.app.request(new Request(`${TEST_BASE_URL}${path}`));
  beforeEach(() => {
    server = createTestServer({ SIGNUP_MODE: 'open', OA_BASE_PATH: BASE }, { serveWebApp: true });
  });
  afterEach(() => server.close());

  it('falls back to the app document for its screens, with its assets under the base path', async () => {
    const response = await at('/artifacts/a/some-slug');
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain('<meta name="oa-base-path" content="/artifacts" />');
    expect(html).not.toMatch(/(src|href)="\.?\/assets\//);
    expect(html).toMatch(/src="\/artifacts\/assets\/[^"]+\.js"/);
    expect((await at('/artifacts/settings/sessions')).status).toBe(200);
  });

  it('serves the built assets under the base path, and keeps unknown API calls JSON', async () => {
    const asset = readdirSync(resolve(__dirname, '../public/assets')).find((name) => name.endsWith('.js'))!;
    const response = await at(`/artifacts/assets/${asset}`);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('javascript');
    expect((await at(`/assets/${asset}`)).status).toBe(404);
    const unknown = await at('/artifacts/api/no-such-thing');
    expect(unknown.status).toBe(404);
    expect(unknown.headers.get('content-type')).toContain('application/json');
  });
});

describe('the realtime socket under /artifacts', () => {
  let server: TestServer;
  let http: HttpServer;
  let port: number;
  const sockets = new Set<Socket>();

  beforeEach(async () => {
    server = createTestServer({ SIGNUP_MODE: 'open', OA_BASE_PATH: BASE });
    http = await new Promise<HttpServer>((done) => {
      const started = serve({ fetch: server.app.fetch, port: 0, hostname: '127.0.0.1' }, () => done(started as HttpServer)) as HttpServer;
    });
    port = (http.address() as AddressInfo).port;
    http.on('connection', (socket) => sockets.add(socket));
    realtimeOf(server.app).attach(http);
  });
  afterEach(async () => {
    await realtimeOf(server.app).close();
    // An upgrade nobody took is a bare socket closeAllConnections cannot see.
    for (const socket of sockets) socket.destroy();
    sockets.clear();
    http.closeAllConnections();
    await new Promise<void>((done) => http.close(() => done()));
    server.close();
  });

  /** Whether a websocket upgrade at this path is taken. */
  function upgrades(path: string): Promise<boolean> {
    return new Promise((done) => {
      const socket = new WebSocket(`ws://127.0.0.1:${port}${path}`);
      const timer = setTimeout(() => {
        socket.terminate();
        done(false);
      }, 400);
      socket.on('open', () => {
        clearTimeout(timer);
        socket.close();
        done(true);
      });
      socket.on('error', () => {
        clearTimeout(timer);
        done(false);
      });
    });
  }

  it('upgrades at {base}/realtime only', async () => {
    expect(await upgrades('/artifacts/realtime')).toBe(true);
    expect(await upgrades('/realtime')).toBe(false);
  });
});
