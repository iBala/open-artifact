/**
 * The embed view's server side (DASHBOARDS_PRD.md §7): who may frame
 * /embed/:id (CSP frame-ancestors from the named host's registered origins),
 * which origins may call the API cross-origin (CORS, bearer only), the frame's
 * session token working for REST, a launch under a base path, and the
 * realtime announcement an embed turns into oa:comment-created.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { generateKeyPairSync, type KeyObject } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { Server as HttpServer } from 'node:http';
import { serve } from '@hono/node-server';
import WebSocket from 'ws';
import * as Y from 'yjs';
import { HocuspocusProvider, HocuspocusProviderWebsocket } from '@hocuspocus/provider';
import { createTestServer, signIn, jsonBody, TEST_BASE_URL, type TestServer, type SignedInUser } from './helpers/server.js';
import { signJwt } from '../src/hosts/jwt.js';
import { realtimeOf } from '../src/http/app.js';

const ADMIN = 'admin@example.com';
const JWKS_URL = 'https://host.example.com/.well-known/jwks.json';
const HOST_ORIGIN = 'https://erp.acme.test';

let hostKey: { privateKey: KeyObject; publicKey: KeyObject };
const hostFetch = (async (url: string | URL | Request) => {
  if (String(url) !== JWKS_URL) return new Response('no', { status: 404 });
  const jwk = { ...hostKey.publicKey.export({ format: 'jwk' }), kid: 'k1', alg: 'ES256', use: 'sig' };
  return new Response(JSON.stringify({ keys: [jwk] }), { status: 200, headers: { 'content-type': 'application/json' } });
}) as typeof fetch;

const now = () => Math.floor(Date.now() / 1000);
let counter = 0;

/** Registers host "acme" for a new workspace; returns that workspace's id. */
async function registerHost(admin: SignedInUser): Promise<string> {
  const created = await admin.as('/api/admin/workspaces', jsonBody({ name: 'Acme' }));
  const workspaceId = ((await created.json()) as { id: string }).id;
  const registered = await admin.as(
    '/api/admin/hosts',
    jsonBody({
      hostId: 'acme',
      name: 'Acme ERP',
      jwksUrl: JWKS_URL,
      allowedWorkspaces: [workspaceId],
      allowedOrigins: [HOST_ORIGIN, 'http://localhost:5500'],
      scopes: ['dashboards:*', 'docs:read', 'comments:*'],
      roleMap: { analyst: 'member' },
    }),
  );
  expect(registered.status, await registered.clone().text()).toBe(201);
  return workspaceId;
}

function launchToken(aud: string, workspaceId: string, extra: Record<string, unknown> = {}): string {
  counter += 1;
  return signJwt(
    { iss: 'acme', aud, iat: now(), exp: now() + 50, jti: `jti-${counter}-${Math.random()}`, sub: 'u-1', wid: workspaceId, email: 'pat@acme.test', name: 'Pat', roles: ['analyst'], ...extra },
    'ES256',
    hostKey.privateKey,
    { kid: 'k1' },
  );
}

beforeEach(() => {
  hostKey = generateKeyPairSync('ec', { namedCurve: 'P-256' });
});

const shellPath = resolve(__dirname, '../public/index.html');
const built = existsSync(shellPath);

describe.runIf(built)('frame-ancestors on the embed view', () => {
  let server: TestServer;
  beforeEach(async () => {
    server = createTestServer({ SIGNUP_MODE: 'open', ADMIN_EMAILS: ADMIN }, { serveWebApp: true, hostFetch });
    await registerHost(await signIn(server, ADMIN));
  });
  afterEach(() => server.close());

  const policyOf = async (path: string) => (await server.request(path)).headers.get('content-security-policy') ?? '';

  it('lets the named host’s registered origins frame it, and nobody else', async () => {
    const policy = await policyOf('/embed/some-id?host=acme');
    expect(policy).toContain(`frame-ancestors 'self' ${HOST_ORIGIN} http://localhost:5500`);
    // Everything else about the app's policy still holds.
    expect(policy).toContain("frame-src 'self'");
    expect(policy).toContain("connect-src 'self'");
  });

  it('tells the app the origins it may talk to', async () => {
    const html = await (await server.request('/embed/some-id?host=acme')).text();
    expect(html).toContain(`<meta name="oa-embed-origins" content="${HOST_ORIGIN} http://localhost:5500" />`);
  });

  it('is same-origin only without a host, or with a host nobody registered', async () => {
    for (const path of ['/embed/some-id', '/embed/some-id?host=nobody', '/embed/some-id?host=']) {
      expect(await policyOf(path)).toContain("frame-ancestors 'self'");
      expect(await policyOf(path)).not.toContain('erp.acme.test');
      expect(await (await server.request(path)).text()).toContain('<meta name="oa-embed-origins" content="" />');
    }
  });

  it('stops framing as soon as the host is disabled', async () => {
    const admin = await signIn(server, ADMIN);
    await admin.as('/api/admin/hosts/acme', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ disabled: true }) });
    expect(await policyOf('/embed/some-id?host=acme')).not.toContain(HOST_ORIGIN);
  });

  it('lets nobody else frame any other screen', async () => {
    for (const path of ['/', '/a/some-slug', '/embedx/1', '/embed/a/b']) {
      const policy = await policyOf(path);
      expect(policy).toContain("frame-ancestors 'self'");
      expect(policy).not.toContain(HOST_ORIGIN);
    }
  });
});

describe('the frame’s bearer session, and CORS for host origins', () => {
  let server: TestServer;
  let workspaceId: string;
  beforeEach(async () => {
    server = createTestServer({ SIGNUP_MODE: 'open', ADMIN_EMAILS: ADMIN }, { hostFetch });
    workspaceId = await registerHost(await signIn(server, ADMIN));
  });
  afterEach(() => server.close());

  async function launch(): Promise<string> {
    const response = await server.request('/auth/host/launch', jsonBody({ launch_token: launchToken(TEST_BASE_URL, workspaceId), delivery: 'token' }));
    expect(response.status, await response.clone().text()).toBe(200);
    expect(response.headers.get('set-cookie')).toBeNull();
    return ((await response.json()) as { sessionToken: string }).sessionToken;
  }

  it('signs the frame in with the session token as a bearer, and never a cookie', async () => {
    const token = await launch();
    const me = await server.request('/api/auth/me', { headers: { Authorization: `Bearer ${token}` } });
    expect(me.status).toBe(200);
  });

  it('answers a preflight from a registered origin, without credentials', async () => {
    const preflight = await server.request('/api/auth/me', {
      method: 'OPTIONS',
      headers: { Origin: HOST_ORIGIN, 'Access-Control-Request-Method': 'GET', 'Access-Control-Request-Headers': 'authorization' },
    });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get('access-control-allow-origin')).toBe(HOST_ORIGIN);
    expect(preflight.headers.get('access-control-allow-headers')).toContain('Authorization');
    expect(preflight.headers.get('access-control-allow-credentials')).toBeNull();

    const token = await launch();
    const call = await server.request('/api/auth/me', { headers: { Origin: HOST_ORIGIN, Authorization: `Bearer ${token}` } });
    expect(call.status).toBe(200);
    expect(call.headers.get('access-control-allow-origin')).toBe(HOST_ORIGIN);
    expect(call.headers.get('access-control-allow-credentials')).toBeNull();

    const exchange = await server.request('/auth/host/launch', {
      method: 'OPTIONS',
      headers: { Origin: HOST_ORIGIN, 'Access-Control-Request-Method': 'POST' },
    });
    expect(exchange.headers.get('access-control-allow-origin')).toBe(HOST_ORIGIN);
  });

  it('gives any other origin nothing', async () => {
    const preflight = await server.request('/api/auth/me', {
      method: 'OPTIONS',
      headers: { Origin: 'https://evil.test', 'Access-Control-Request-Method': 'GET' },
    });
    expect(preflight.headers.get('access-control-allow-origin')).toBeNull();
    const call = await server.request('/api/auth/me', { headers: { Origin: 'https://evil.test' } });
    expect(call.headers.get('access-control-allow-origin')).toBeNull();
  });

  it('keeps pages and artifact bytes same-origin even for a registered origin', async () => {
    const call = await server.request('/a/whatever/content', { headers: { Origin: HOST_ORIGIN } });
    expect(call.headers.get('access-control-allow-origin')).toBeNull();
  });
});

describe('a launch under OA_BASE_PATH', () => {
  let server: TestServer;
  let workspaceId: string;
  const at = (path: string, init?: RequestInit) => server.app.request(new Request(`${TEST_BASE_URL}/artifacts${path}`, init));
  beforeEach(async () => {
    server = createTestServer({ SIGNUP_MODE: 'open', ADMIN_EMAILS: ADMIN, OA_BASE_PATH: '/artifacts' }, { hostFetch });
    const admin = await signIn({ ...server, request: at }, ADMIN);
    workspaceId = await registerHost(admin);
  });
  afterEach(() => server.close());

  it('wants the base URL with its path as the audience, scopes the cookie to it, and returns under it', async () => {
    const aud = `${TEST_BASE_URL}/artifacts`;
    const wrongAud = await at('/auth/host/launch', jsonBody({ launch_token: launchToken(TEST_BASE_URL, workspaceId) }));
    expect(wrongAud.status).toBe(401);

    const response = await at('/auth/host/launch', jsonBody({ launch_token: launchToken(aud, workspaceId, { return_to: '/a/x' }) }));
    expect(response.status, await response.clone().text()).toBe(200);
    expect(response.headers.get('set-cookie') ?? '').toContain('Path=/artifacts');
    expect(((await response.json()) as { redirectTo: string }).redirectTo).toBe('/artifacts/a/x');

    const home = await at('/auth/host/launch', jsonBody({ launch_token: launchToken(aud, workspaceId) }));
    expect(((await home.json()) as { redirectTo: string }).redirectTo).toBe('/artifacts/');

    const full = await at('/auth/host/launch', jsonBody({ launch_token: launchToken(aud, workspaceId, { return_to: `${TEST_BASE_URL}/artifacts/a/y` }) }));
    expect(((await full.json()) as { redirectTo: string }).redirectTo).toBe('/artifacts/a/y');
  });
});

describe('comments announced to everybody with the artifact open', () => {
  let server: TestServer;
  let http: HttpServer;
  let port: number;
  let owner: SignedInUser;

  beforeEach(async () => {
    server = createTestServer({ SIGNUP_MODE: 'open' });
    http = await new Promise<HttpServer>((done) => {
      const started = serve({ fetch: server.app.fetch, port: 0, hostname: '127.0.0.1' }, () => done(started as HttpServer)) as HttpServer;
    });
    port = (http.address() as AddressInfo).port;
    realtimeOf(server.app).attach(http);
    owner = await signIn(server, 'owner@example.com');
  });
  afterEach(async () => {
    await realtimeOf(server.app).close();
    http.closeAllConnections();
    await new Promise<void>((done) => http.close(() => done()));
    server.close();
  });

  it('sends ids only, as a stateless message, when a comment is written', async () => {
    const doc = await owner.publish({ type: 'doc', content: '# Plan\n\nFirst draft.' });
    const cookie = owner.sessionCookie;
    class CookieSocket extends WebSocket {
      constructor(url: string, protocols?: string | string[]) {
        super(url, protocols, { headers: { Cookie: cookie } });
      }
    }
    const websocketProvider = new HocuspocusProviderWebsocket({ url: `ws://127.0.0.1:${port}/realtime`, WebSocketPolyfill: CookieSocket, maxAttempts: 1 });
    const heard: string[] = [];
    const provider = new HocuspocusProvider({ websocketProvider, name: doc.id, document: new Y.Doc(), token: 'cookie', onStateless: ({ payload }) => heard.push(payload) });
    provider.attach();
    await new Promise<void>((done) => (provider.isSynced ? done() : provider.on('synced', () => done())));

    const response = await owner.as(`/api/artifacts/${doc.id}/comments`, jsonBody({ body: 'Looks right' }));
    expect(response.status, await response.clone().text()).toBe(201);
    const deadline = Date.now() + 3000;
    while (heard.length === 0 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 20));
    provider.destroy();

    const message = JSON.parse(heard[0] ?? '{}') as Record<string, unknown>;
    expect(message.type).toBe('comment.created');
    expect(typeof message.threadId).toBe('string');
    expect(typeof message.commentId).toBe('string');
    expect(message.isReply).toBe(false);
    expect(JSON.stringify(message)).not.toContain('Looks right');
  });
});
