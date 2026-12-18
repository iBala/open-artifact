/**
 * Pull refresh (DASHBOARDS_PRD.md §5) against a fake host data endpoint: a
 * real HTTP server on 127.0.0.1, which the SSRF guard allows only because
 * tests allow private addresses explicitly.
 *
 * Covers the signed request (verifiable with OA's JWKS, bound to the body,
 * never carrying the viewer's token), the scope rules, per-viewer rows that
 * are never stored and never seen by anybody else, the cache, singleflight,
 * rate limits, timeouts, size and redirect guards, the host's catalogue,
 * plain OA users, and the dashboard permission fixes (type grants, workspace
 * stamping, sensitive dashboards).
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createHash, generateKeyPairSync, type KeyObject } from 'node:crypto';
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { eq } from 'drizzle-orm';
import { createTestServer, signIn, jsonBody, TEST_BASE_URL, type TestServer, type SignedInUser } from './helpers/server.js';
import { signJwt, decodeJwt, verifySignature, publicKeyFromJwk } from '../src/hosts/jwt.js';
import { contextOf } from '../src/http/app.js';
import { pullOf } from '../src/dashboards/index.js';
import { artifacts, artifactVersions, blobRefs, blobs, datasetVersions } from '../src/db/schema.js';
import { isBlockedAddress, postToHost } from '../src/hosts/data-call.js';
import { DATA_REQUEST_TYP } from '../src/dashboards/pull.js';

const ADMIN = 'admin@example.com';
const JWKS_URL = 'https://host.example.com/.well-known/jwks.json';
const SECRET_PRICE = 987654.32;

// ---------------------------------------------------------------------------
// The fake host
// ---------------------------------------------------------------------------

interface Seen {
  headers: IncomingHttpHeaders;
  raw: string;
  body: {
    viewer: { sub: string; wid: string; kind: string; email?: string };
    artifact: string;
    dataset: string;
    dataset_id: string;
    access: string;
    params: Record<string, unknown>;
    filters: Record<string, unknown>;
    request_id: string;
  };
}

interface Reply {
  status?: number;
  body?: unknown;
  raw?: string;
  headers?: Record<string, string>;
  delayMs?: number;
}

let hostServer: Server;
let hostUrl: string;
let seen: Seen[];
let redirectTargetHits: number;
let reply: (request: Seen) => Reply;

/** What a host that masks prices answers: the per-viewer price differs by sub. */
function defaultReply(request: Seen): Reply {
  if (request.body.access === 'per_viewer') {
    const price = request.body.viewer.sub === 'u-1' ? SECRET_PRICE : 0;
    return { body: { schema: [{ key: 'sku', type: 'string' }, { key: 'price', type: 'number' }], rows: [{ sku: 'A', price }], as_of: '2026-12-01T00:00:00Z', scope: 'viewer', max_age: 300 } };
  }
  return {
    body: {
      schema: [{ key: 'po', type: 'string' }, { key: 'value', type: 'number' }],
      rows: [{ po: 'PO-1', value: 10 }, { po: 'PO-2', value: 32 }],
      as_of: '2026-12-02T00:00:00Z',
      scope: 'workspace',
      max_age: 60,
    },
  };
}

async function startHost(): Promise<void> {
  seen = [];
  redirectTargetHits = 0;
  reply = defaultReply;
  hostServer = createServer((req, res) => {
    if (req.url === '/elsewhere') {
      redirectTargetHits += 1;
      res.writeHead(200, { 'Content-Type': 'application/json' }).end('{}');
      return;
    }
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      const request: Seen = { headers: req.headers, raw, body: JSON.parse(raw) as Seen['body'] };
      seen.push(request);
      const answer = reply(request);
      const send = () => {
        if (res.destroyed) return;
        res.writeHead(answer.status ?? 200, { 'Content-Type': 'application/json', ...(answer.headers ?? {}) });
        res.end(answer.raw ?? JSON.stringify(answer.body ?? {}));
      };
      if (answer.delayMs) setTimeout(send, answer.delayMs);
      else send();
    });
  });
  await new Promise<void>((resolve) => hostServer.listen(0, '127.0.0.1', resolve));
  hostUrl = `http://127.0.0.1:${(hostServer.address() as AddressInfo).port}`;
}

// ---------------------------------------------------------------------------
// OA, a host app, and its people
// ---------------------------------------------------------------------------

let server: TestServer;
let admin: SignedInUser;
let hostKey: { privateKey: KeyObject; publicKey: KeyObject };
let workspaceId: string;
let jti = 0;

const hostFetch = (async (url: string | URL | Request) => {
  if (String(url) !== JWKS_URL) return new Response('no', { status: 404 });
  return new Response(JSON.stringify({ keys: [{ ...hostKey.publicKey.export({ format: 'jwk' }), kid: 'k1', alg: 'ES256', use: 'sig' }] }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}) as typeof fetch;

const now = () => Math.floor(Date.now() / 1000);

function hostJwt(claims: Record<string, unknown>): string {
  jti += 1;
  return signJwt({ iss: 'acme', iat: now(), exp: now() + 50, jti: `pull-${jti}-${Math.random()}`, ...claims }, 'ES256', hostKey.privateKey, { kid: 'k1' });
}

interface HostPerson {
  token: string;
  userId: string;
  as: (path: string, init?: RequestInit) => Promise<Response>;
}

/** A person arriving from the host: a launch, and the in-memory session token a frame keeps. */
async function launch(sub: string): Promise<HostPerson> {
  const response = await server.request(
    '/auth/host/launch',
    jsonBody({ launch_token: hostJwt({ aud: TEST_BASE_URL, sub, wid: workspaceId, email: `${sub}@acme.test`, name: sub, roles: ['analyst'] }), delivery: 'token' }),
  );
  expect(response.status, await response.clone().text()).toBe(200);
  const launched = (await response.json()) as { sessionToken: string; user: { id: string } };
  const token = launched.sessionToken;
  return {
    token,
    userId: launched.user.id,
    as: (path, init = {}) => server.request(path, { ...init, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...(init.headers ?? {}) } }),
  };
}

/** A host access token (client credentials), narrowed to some scopes. */
async function hostAccessToken(sub: string, scope?: string): Promise<string> {
  const response = await server.request('/oauth/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'client_credentials',
      client_assertion_type: 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer',
      client_assertion: hostJwt({ aud: `${TEST_BASE_URL}/oauth/token`, sub, wid: workspaceId, email: `${sub}@acme.test`, name: sub, roles: ['analyst'] }),
      ...(scope ? { scope } : {}),
    }).toString(),
  });
  expect(response.status, await response.clone().text()).toBe(200);
  return ((await response.json()) as { access_token: string }).access_token;
}

const CATALOGUE = {
  purchase_orders: {
    description: 'Open purchase orders',
    params: { type: 'object', properties: { status: { type: 'string', enum: ['open', 'closed'] } }, required: ['status'] },
  },
  prices: { params: { type: 'object', properties: {} } },
};

async function registerHost(extra: Record<string, unknown> = {}): Promise<void> {
  const registered = await admin.as(
    '/api/admin/hosts',
    jsonBody({
      hostId: 'acme',
      name: 'Acme ERP',
      jwksUrl: JWKS_URL,
      allowedWorkspaces: [workspaceId],
      dataEndpoint: `${hostUrl}/oa/data`,
      scopes: ['dashboards:*', 'share:workspace'],
      roleMap: { '*': 'member' },
      datasets: CATALOGUE,
      ...extra,
    }),
  );
  expect(registered.status, await registered.clone().text()).toBe(201);
}

async function patchHost(body: Record<string, unknown>): Promise<Response> {
  return admin.as('/api/admin/hosts/acme', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
}

const PER_VIEWER = { dataset: 'd:pv', name: 'Prices', access: 'per_viewer', source: { host_id: 'acme', dataset: 'prices' }, schema: [{ key: 'sku', type: 'string' }, { key: 'price', type: 'number' }] };
const SHARED = {
  dataset: 'd:po',
  name: 'Purchase orders',
  source: { host_id: 'acme', dataset: 'purchase_orders', params: { status: 'open' } },
  rows: [{ po: 'PO-0', value: 1 }],
};
const KPI = { op: 'add_widget', id: 'w:p', type: 'kpi', title: 'Price', query: { dataset: 'd:pv', measures: [{ key: 'price', agg: 'sum' }] }, props: { value_key: 'price' } };
const KPI_PO = { op: 'add_widget', id: 'w:v', type: 'kpi', title: 'Value', query: { dataset: 'd:po', measures: [{ key: 'value', agg: 'sum' }] }, props: { value_key: 'value' } };

let creator: HostPerson;
let masked: HostPerson;

/** A dashboard by host person u-1, shared with the workspace so u-2 can view it. */
async function createDashboard(): Promise<string> {
  const created = await creator.as('/api/v1/dashboards', { method: 'POST', body: JSON.stringify({ title: 'Prices', datasets: [PER_VIEWER, SHARED], ops: [KPI, KPI_PO] }) });
  expect(created.status, await created.clone().text()).toBe(201);
  const id = ((await created.json()) as { id: string }).id;
  const shared = await creator.as(`/api/artifacts/${id}/sharing/workspace`, { method: 'PUT', body: JSON.stringify({ role: 'viewer' }) });
  expect(shared.status, await shared.clone().text()).toBe(200);
  // Creating computed the creator's headline, which pulled their rows: start each test from nothing.
  pullOf(contextOf(server.app)).cache.clear();
  seen.length = 0;
  return id;
}

const ds = (id: string) => encodeURIComponent(id);

beforeEach(async () => {
  await startHost();
  hostKey = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  server = createTestServer({ SIGNUP_MODE: 'open', ADMIN_EMAILS: ADMIN }, { hostFetch });
  admin = await signIn(server, ADMIN);
  const made = await admin.as('/api/admin/workspaces', jsonBody({ name: 'Acme' }));
  workspaceId = ((await made.json()) as { id: string }).id;
  await registerHost();
  creator = await launch('u-1');
  masked = await launch('u-2');
});

afterEach(async () => {
  await contextOf(server.app).realtime.close();
  server.close();
  await new Promise<void>((resolve) => hostServer.close(() => resolve()));
});

// ---------------------------------------------------------------------------

describe('the signed request', () => {
  it('is verifiable with OA’s JWKS, binds the body, and never carries the viewer’s token', async () => {
    const id = await createDashboard();
    const response = await creator.as(`/api/v1/dashboards/${id}/datasets/${ds('d:pv')}/viewer`);
    expect(response.status, await response.clone().text()).toBe(200);
    expect(seen).toHaveLength(1);
    const request = seen[0]!;

    // The body.
    expect(request.body).toMatchObject({
      viewer: { sub: 'u-1', wid: workspaceId, kind: 'host' },
      artifact: id,
      dataset: 'prices',
      dataset_id: 'd:pv',
      access: 'per_viewer',
      params: {},
      filters: {},
    });
    expect(request.body.viewer.email).toBeUndefined();
    expect(request.headers['x-oa-request-id']).toBe(request.body.request_id);

    // The token: OA's key, the host as audience, bound to these exact bytes.
    const authorization = String(request.headers.authorization);
    expect(authorization.startsWith('Bearer ')).toBe(true);
    const jws = authorization.slice('Bearer '.length);
    const decoded = decodeJwt(jws);
    expect(decoded.header).toMatchObject({ alg: 'ES256', typ: DATA_REQUEST_TYP });
    const jwks = (await (await server.request('/.well-known/jwks.json')).json()) as { keys: Array<{ kid: string }> };
    const key = publicKeyFromJwk(jwks.keys.find((entry) => entry.kid === decoded.header.kid));
    expect(key).not.toBeNull();
    expect(verifySignature(decoded, 'ES256', key!)).toBe(true);
    expect(decoded.claims).toMatchObject({ iss: TEST_BASE_URL, aud: 'acme', sub: 'u-1', wid: workspaceId, artifact: id, dataset: 'prices', request_id: request.body.request_id });
    expect((decoded.claims.exp as number) - (decoded.claims.iat as number)).toBe(60);
    expect(typeof decoded.claims.jti).toBe('string');
    expect(decoded.claims.body_sha256).toBe(createHash('sha256').update(request.raw, 'utf8').digest('base64url'));
    expect(decoded.claims.body_sha256).not.toBe(createHash('sha256').update(request.raw.replace('u-1', 'u-2'), 'utf8').digest('base64url'));

    // Never the viewer's own credential, anywhere.
    const everything = JSON.stringify(request.headers) + request.raw;
    expect(everything).not.toContain(creator.token);
    expect(request.headers.cookie).toBeUndefined();
  });
});

describe('per_viewer datasets', () => {
  it('compute per caller, are never stored, and are never seen by another viewer', async () => {
    const id = await createDashboard();
    const db = contextOf(server.app).database.db;
    const before = {
      versions: db.select().from(datasetVersions).all().length,
      blobs: db.select().from(blobs).all().length,
      refs: db.select().from(blobRefs).all().length,
    };

    const mine = (await (await creator.as(`/api/v1/dashboards/${id}`)).json()) as { headline_summary: string; widgets: Array<{ id: string; value: unknown }> };
    expect(mine.headline_summary).toContain('Price');
    expect(JSON.stringify(mine)).toContain(String(SECRET_PRICE).slice(0, 3));
    const theirs = (await (await masked.as(`/api/v1/dashboards/${id}`)).json()) as { headline_summary: string };
    expect(JSON.stringify(theirs)).not.toContain('987');
    expect(seen.map((request) => request.body.viewer.sub)).toEqual(['u-1', 'u-2']);

    const viewerRows = await masked.as(`/api/v1/dashboards/${id}/datasets/${ds('d:pv')}/viewer`);
    expect(viewerRows.headers.get('cache-control')).toBe('private, no-store');
    const body = (await viewerRows.json()) as { rows: Array<{ price: number }>; access: string; cached: boolean };
    expect(body).toMatchObject({ access: 'per_viewer', cached: true, rows: [{ sku: 'A', price: 0 }] });

    // Nothing written: no versions, no blobs, no references; the secret is nowhere in the database.
    expect(db.select().from(datasetVersions).all().length).toBe(before.versions);
    expect(db.select().from(blobs).all().length).toBe(before.blobs);
    expect(db.select().from(blobRefs).all().length).toBe(before.refs);
    const sqlite = contextOf(server.app).database.raw;
    const tables = (sqlite.prepare("select name from sqlite_master where type = 'table' and name not like 'sqlite_%' and name not like '%_fts%'").all() as Array<{ name: string }>).map((t) => t.name);
    for (const table of tables) {
      const rows = sqlite.prepare(`select * from "${table}"`).all();
      expect(JSON.stringify(rows), table).not.toContain('987654');
    }
    // The stored rows endpoint still refuses.
    expect((await creator.as(`/api/v1/dashboards/${id}/datasets/${ds('d:pv')}`)).status).toBe(409);
  });

  it('caches per viewer for max_age, and the Refresh button skips the cache', async () => {
    const id = await createDashboard();
    const path = `/api/v1/dashboards/${id}/datasets/${ds('d:pv')}/viewer`;
    const first = (await (await creator.as(path)).json()) as { cached: boolean };
    expect(first.cached).toBe(false);
    const second = (await (await creator.as(path)).json()) as { cached: boolean };
    expect(second.cached).toBe(true);
    expect(seen).toHaveLength(1);

    await masked.as(path);
    expect(seen).toHaveLength(2);

    const pulled = await creator.as(`/api/v1/dashboards/${id}/datasets/${ds('d:pv')}/pull`, { method: 'POST' });
    expect(pulled.status, await pulled.clone().text()).toBe(200);
    expect(await pulled.json()).toMatchObject({ access: 'per_viewer', stored: false, row_count: 1 });
    expect(seen).toHaveLength(3);

    // Filters are part of the key, and go to the host.
    await creator.as(`${path}?filters=${encodeURIComponent(JSON.stringify({ 'f:x': 'North' }))}`);
    expect(seen).toHaveLength(4);
    expect(seen[3]!.body.filters).toEqual({ 'f:x': 'North' });
  });

  it('forgets a person’s rows when the host revokes them, and everyone’s when sharing changes', async () => {
    const id = await createDashboard();
    const path = `/api/v1/dashboards/${id}/datasets/${ds('d:pv')}/viewer`;
    await creator.as(path);
    await masked.as(path);
    const cache = pullOf(contextOf(server.app)).cache;
    expect(cache.size).toBe(2);

    const revoke = await server.request('/api/v1/hosts/sessions/revoke', {
      method: 'POST',
      headers: { Authorization: `Bearer ${hostJwt({ aud: `${TEST_BASE_URL}/api/v1/hosts` })}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ sub: 'u-2' }),
    });
    expect(revoke.status, await revoke.clone().text()).toBe(200);
    expect(cache.size).toBe(1);

    const unshared = await creator.as(`/api/artifacts/${id}/sharing/workspace`, { method: 'PUT', body: JSON.stringify({ role: null }) });
    expect(unshared.status, await unshared.clone().text()).toBe(200);
    expect(cache.size).toBe(0);
  });

  it('exports CSV from the caller’s own rows', async () => {
    const id = await createDashboard();
    const csv = await (await creator.as(`/api/v1/dashboards/${id}/datasets/${ds('d:pv')}/csv`)).text();
    expect(csv).toContain(String(SECRET_PRICE));
  });

  it('keep the last rows when a refresh fails, and read_dashboard says why', async () => {
    const id = await createDashboard();
    const path = `/api/v1/dashboards/${id}/datasets/${ds('d:pv')}/viewer`;
    expect((await creator.as(path)).status).toBe(200);
    reply = () => ({ status: 500, body: { error: { message: 'database down' } } });

    const pulled = await creator.as(`/api/v1/dashboards/${id}/datasets/${ds('d:pv')}/pull`, { method: 'POST' });
    expect(pulled.status).toBe(502);
    const error = ((await pulled.json()) as { error: { code: string; message: string } }).error;
    expect(error.code).toBe('refresh_failed');
    expect(error.message).toMatch(/^Couldn't refresh/);

    // The viewer endpoint, fresh rows gone stale: the last rows, marked.
    pullOf(contextOf(server.app)).cache.clear();
    const fresh = await masked.as(path);
    expect(fresh.status).toBe(502);
    expect(((await fresh.json()) as { error: { details: { reason: string; status: number; host_message: string } } }).error.details).toMatchObject({
      reason: 'host_error',
      status: 500,
      host_message: 'database down',
    });

    const read = (await (await masked.as(`/api/v1/dashboards/${id}`)).json()) as { datasets: Array<{ id: string; note?: string; refresh_error?: { code: string } }> };
    const pv = read.datasets.find((dataset) => dataset.id === 'd:pv')!;
    expect(pv.refresh_error?.code).toBe('refresh_failed');
    expect(pv.note).toMatch(/^Couldn't refresh/);
  });

  it('serve stale rows with the error when a fresh fetch fails', async () => {
    const id = await createDashboard();
    const path = `/api/v1/dashboards/${id}/datasets/${ds('d:pv')}/viewer`;
    reply = (request) => ({ ...defaultReply(request), body: { ...(defaultReply(request).body as object), max_age: 0 } });
    expect((await creator.as(path)).status).toBe(200);
    reply = () => ({ status: 503, body: {} });
    const stale = await creator.as(path);
    expect(stale.status).toBe(200);
    expect(await stale.json()).toMatchObject({ stale: true, refresh_error: { code: 'refresh_failed' }, rows: [{ price: SECRET_PRICE }] });
  });
});

describe('shared datasets', () => {
  it('a pull writes a new shared version for everyone, even pressed by a viewer', async () => {
    const id = await createDashboard();
    const db = contextOf(server.app).database.db;
    const versions = () => db.select().from(datasetVersions).where(eq(datasetVersions.datasetId, 'd:po')).all().filter((row) => row.artifactId === id);
    expect(versions()).toHaveLength(1);

    const pulled = await masked.as(`/api/v1/dashboards/${id}/datasets/${ds('d:po')}/pull`, { method: 'POST' });
    expect(pulled.status, await pulled.clone().text()).toBe(200);
    const body = (await pulled.json()) as { access: string; stored: boolean; version: number; row_count: number; headline_summary: string };
    expect(body).toMatchObject({ access: 'shared', stored: true, row_count: 2 });
    expect(body.headline_summary).toContain('Value 42');
    expect(versions()).toHaveLength(2);
    expect(seen[0]!.body).toMatchObject({ access: 'shared', dataset: 'purchase_orders', params: { status: 'open' }, viewer: { sub: 'u-2' } });

    // Everyone reads the new rows from storage.
    const rows = await creator.as(`/api/v1/dashboards/${id}/datasets/${ds('d:po')}`, { headers: { 'Accept-Encoding': 'identity' } });
    expect(((await rows.json()) as { rows: unknown[] }).rows).toHaveLength(2);
  });

  it('a viewer’s pull names the viewer in the version and the event, not the owner', async () => {
    const id = await createDashboard();
    const events: Array<{ actor: { userId?: string | null } }> = [];
    contextOf(server.app).events.on('data.refreshed', (event) => events.push(event as never));

    const pulled = await masked.as(`/api/v1/dashboards/${id}/datasets/${ds('d:po')}/pull`, { method: 'POST' });
    expect(pulled.status, await pulled.clone().text()).toBe(200);

    const db = contextOf(server.app).database.db;
    const latest = db.select().from(artifactVersions).where(eq(artifactVersions.artifactId, id)).all().at(-1)!;
    expect(latest).toMatchObject({ reason: 'pull_refresh', createdByUserId: masked.userId });
    expect(events.at(-1)?.actor.userId).toBe(masked.userId);
  });

  it('identical concurrent pulls share one host call', async () => {
    const id = await createDashboard();
    reply = (request) => ({ ...defaultReply(request), delayMs: 150 });
    const results = await Promise.all([0, 1, 2].map(() => creator.as(`/api/v1/dashboards/${id}/datasets/${ds('d:pv')}/pull`, { method: 'POST' })));
    expect(results.map((response) => response.status)).toEqual([200, 200, 200]);
    expect(seen).toHaveLength(1);
  });
});

describe('the scope rules', () => {
  it('refuses "workspace" for a per_viewer dataset, and stores and caches nothing', async () => {
    const id = await createDashboard();
    reply = (request) => ({ body: { ...(defaultReply(request).body as object), scope: 'workspace' } });
    const response = await creator.as(`/api/v1/dashboards/${id}/datasets/${ds('d:pv')}/viewer`);
    expect(response.status).toBe(502);
    expect(((await response.json()) as { error: { details: { reason: string } } }).error.details.reason).toBe('scope_mismatch');
    expect(pullOf(contextOf(server.app)).cache.size).toBe(0);
    const db = contextOf(server.app).database.db;
    expect(db.select().from(datasetVersions).where(eq(datasetVersions.datasetId, 'd:pv')).all().every((row) => row.blobSha256 === null)).toBe(true);
  });

  it('refuses "viewer" for a shared dataset, and writes no version', async () => {
    const id = await createDashboard();
    const db = contextOf(server.app).database.db;
    const count = () => db.select().from(datasetVersions).where(eq(datasetVersions.datasetId, 'd:po')).all().length;
    const before = count();
    reply = (request) => ({ body: { ...(defaultReply(request).body as object), scope: 'viewer' } });
    const response = await creator.as(`/api/v1/dashboards/${id}/datasets/${ds('d:po')}/pull`, { method: 'POST' });
    expect(response.status).toBe(502);
    expect(((await response.json()) as { error: { details: { reason: string } } }).error.details.reason).toBe('scope_mismatch');
    expect(count()).toBe(before);
  });

  it('refuses rows that do not fit the schema', async () => {
    const id = await createDashboard();
    reply = () => ({ body: { schema: [{ key: 'price', type: 'number' }], rows: [{ price: 'lots' }], scope: 'viewer' } });
    const response = await creator.as(`/api/v1/dashboards/${id}/datasets/${ds('d:pv')}/viewer`);
    expect(response.status).toBe(502);
    expect(((await response.json()) as { error: { details: { reason: string } } }).error.details.reason).toBe('invalid_rows');
  });
});

describe('load control and network guards', () => {
  it('rate-limits host calls per viewer', async () => {
    const id = await createDashboard();
    // Creating the dashboard already made one host call for the creator.
    pullOf(contextOf(server.app)).options.viewerLimit = { limit: 3, windowSeconds: 60 };
    const pull = () => creator.as(`/api/v1/dashboards/${id}/datasets/${ds('d:pv')}/pull`, { method: 'POST' });
    expect((await pull()).status).toBe(200);
    expect((await pull()).status).toBe(200);
    const third = await pull();
    expect(third.status).toBe(429);
    expect(((await third.json()) as { error: { code: string } }).error.code).toBe('rate_limited');
    expect(seen).toHaveLength(2);
    // Another viewer has their own budget.
    expect((await masked.as(`/api/v1/dashboards/${id}/datasets/${ds('d:pv')}/pull`, { method: 'POST' })).status).toBe(200);
  });

  it('rate-limits host calls per dashboard', async () => {
    const id = await createDashboard();
    // Creating the dashboard already made one host call for it.
    pullOf(contextOf(server.app)).options.dashboardLimit = { limit: 2, windowSeconds: 60 };
    expect((await creator.as(`/api/v1/dashboards/${id}/datasets/${ds('d:pv')}/pull`, { method: 'POST' })).status).toBe(200);
    const limited = await masked.as(`/api/v1/dashboards/${id}/datasets/${ds('d:pv')}/pull`, { method: 'POST' });
    expect(limited.status).toBe(429);
    expect(((await limited.json()) as { error: { details: { limit: string } } }).error.details.limit).toBe('dashboard');
  });

  it('times out a slow host', async () => {
    const id = await createDashboard();
    pullOf(contextOf(server.app)).options.timeoutMs = 100;
    reply = (request) => ({ ...defaultReply(request), delayMs: 1000 });
    const response = await creator.as(`/api/v1/dashboards/${id}/datasets/${ds('d:pv')}/viewer`);
    expect(response.status).toBe(502);
    expect(((await response.json()) as { error: { details: { reason: string } } }).error.details.reason).toBe('timeout');
  });

  it('refuses an oversized answer', async () => {
    server.close();
    server = createTestServer({ SIGNUP_MODE: 'open', ADMIN_EMAILS: ADMIN, DASHBOARD_DATASET_MAX_BYTES: '2048' }, { hostFetch });
    admin = await signIn(server, ADMIN);
    workspaceId = ((await (await admin.as('/api/admin/workspaces', jsonBody({ name: 'Acme' }))).json()) as { id: string }).id;
    await registerHost();
    creator = await launch('u-1');
    const id = await createDashboard();
    // Over the rows' limit plus the 1 MiB allowance for the rest of the answer.
    reply = () => ({ raw: JSON.stringify({ rows: [{ sku: 'x'.repeat(1100 * 1024), price: 1 }], scope: 'viewer' }) });
    const response = await creator.as(`/api/v1/dashboards/${id}/datasets/${ds('d:pv')}/viewer`);
    expect(response.status).toBe(502);
    expect(((await response.json()) as { error: { details: { reason: string } } }).error.details.reason).toBe('too_large');

    // Under the transport cap but over the dataset limit: the rows are refused.
    reply = () => ({ body: { rows: [{ sku: 'x'.repeat(4096), price: 1 }], scope: 'viewer' } });
    const rows = await creator.as(`/api/v1/dashboards/${id}/datasets/${ds('d:pv')}/viewer`);
    expect(((await rows.json()) as { error: { details: { reason: string } } }).error.details.reason).toBe('invalid_rows');
  });

  it('does not follow a redirect', async () => {
    const id = await createDashboard();
    reply = () => ({ status: 302, headers: { Location: `${hostUrl}/elsewhere` }, raw: '' });
    const response = await creator.as(`/api/v1/dashboards/${id}/datasets/${ds('d:pv')}/viewer`);
    expect(response.status).toBe(502);
    expect(((await response.json()) as { error: { details: { reason: string } } }).error.details.reason).toBe('redirect');
    expect(redirectTargetHits).toBe(0);
  });

  it('refuses private addresses unless the instance allows them', async () => {
    const id = await createDashboard();
    pullOf(contextOf(server.app)).options.allowPrivate = false;
    const response = await creator.as(`/api/v1/dashboards/${id}/datasets/${ds('d:pv')}/viewer`);
    expect(response.status).toBe(502);
    expect(((await response.json()) as { error: { details: { reason: string } } }).error.details.reason).toBe('blocked_address');
    expect(seen).toHaveLength(0);
  });

  it('guards addresses and schemes at the socket', async () => {
    for (const address of ['127.0.0.1', '10.1.2.3', '172.20.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '::1', 'fe80::1', 'fd00::1', '::ffff:127.0.0.1', '224.0.0.1']) {
      expect(isBlockedAddress(address), address).toBe(true);
    }
    for (const address of ['93.184.216.34', '8.8.8.8', '2606:4700::1111']) expect(isBlockedAddress(address), address).toBe(false);

    const base = { body: '{}', headers: {}, timeoutMs: 2000, maxBytes: 1024, allowInsecure: true };
    await expect(postToHost({ ...base, url: `${hostUrl}/oa/data`, allowPrivate: false })).rejects.toMatchObject({ reason: 'blocked_address' });
    const port = (hostServer.address() as AddressInfo).port;
    await expect(postToHost({ ...base, url: `http://localhost:${port}/oa/data`, allowPrivate: false })).rejects.toMatchObject({ reason: 'blocked_address' });
    await expect(postToHost({ ...base, url: `${hostUrl}/oa/data`, allowPrivate: true, allowInsecure: false })).rejects.toMatchObject({ reason: 'insecure_url' });
    expect(seen).toHaveLength(0);
  });

  it('is on in development and tests, and off in production unless set', async () => {
    expect(server.config.hosts.allowPrivateDataEndpoints).toBe(true);
    const { loadConfig } = await import('../src/config.js');
    const production = { BASE_URL: 'https://oa.example.com', SESSION_SECRET: 'x'.repeat(40), NODE_ENV: 'production', DATABASE_PATH: ':memory:', SMTP_HOST: 'smtp.example.com', MAIL_FROM: 'OA <no-reply@example.com>' };
    expect(loadConfig(production).hosts.allowPrivateDataEndpoints).toBe(false);
    expect(loadConfig({ ...production, OA_HOST_DATA_ALLOW_PRIVATE: 'true' }).hosts.allowPrivateDataEndpoints).toBe(true);
  });
});

describe('the host catalogue', () => {
  it('is set and read through the admin host API, and refuses what it cannot check', async () => {
    const view = (await (await admin.as('/api/admin/hosts/acme')).json()) as { datasets: Record<string, unknown>; allowOaViewers: boolean };
    expect(Object.keys(view.datasets)).toEqual(['purchase_orders', 'prices']);
    expect(view.allowOaViewers).toBe(false);
    const bad = await patchHost({ datasets: { x: { params: { type: 'object', properties: { a: { type: 'array' } } } } } });
    expect(bad.status).toBe(400);
    expect(((await bad.json()) as { error: { message: string } }).error.message).toContain('datasets.x.params.properties.a.type');
    const keyword = await patchHost({ datasets: { x: { params: { type: 'object', properties: { a: { oneOf: [] } } } } } });
    expect(((await keyword.json()) as { error: { message: string } }).error.message).toContain('"oneOf"');
    expect((await patchHost({ allowOaViewers: 'yes' })).status).toBe(400);
  });

  it('checks params when an op sets a source, with errors that teach', async () => {
    const id = await createDashboard();
    const ops = (op: Record<string, unknown>) => creator.as(`/api/v1/dashboards/${id}/ops`, { method: 'POST', body: JSON.stringify({ mode: 'direct', ops: [op] }) });
    const message = async (response: Response) => {
      expect(response.status).toBe(400);
      return ((await response.json()) as { error: { message: string; details: { errors: Array<{ rule: string }> } } }).error;
    };

    const wrongValue = await message(await ops({ op: 'set_data_source', dataset: 'd:po', source: { host_id: 'acme', dataset: 'purchase_orders', params: { status: 'pending' } } }));
    expect(wrongValue.message).toContain('params.status is "pending"; it must be one of "open", "closed"');
    expect(wrongValue.details.errors[0]!.rule).toBe('invalid_source');

    const missing = await message(await ops({ op: 'set_data_source', dataset: 'd:po', source: { host_id: 'acme', dataset: 'purchase_orders' } }));
    expect(missing.message).toContain('params.status is required');

    const extra = await message(await ops({ op: 'set_data_source', dataset: 'd:po', source: { host_id: 'acme', dataset: 'prices', params: { region: 'N' } } }));
    expect(extra.message).toContain('params.region is not a param of this dataset');

    const unknownDataset = await message(await ops({ op: 'set_data_source', dataset: 'd:po', source: { host_id: 'acme', dataset: 'purchase_order' } }));
    expect(unknownDataset.message).toContain('did you mean "purchase_orders"');

    const unknownHost = await message(await ops({ op: 'set_data_source', dataset: 'd:po', source: { host_id: 'acmee', dataset: 'prices' } }));
    expect(unknownHost.message).toContain('"acmee" is not a registered host app; did you mean "acme"');

    // At create too.
    const created = await creator.as('/api/v1/dashboards', {
      method: 'POST',
      body: JSON.stringify({ title: 'Bad', datasets: [{ ...PER_VIEWER, source: { host_id: 'acme', dataset: 'nope' } }] }),
    });
    expect(created.status).toBe(400);

    // A good one lands.
    expect((await ops({ op: 'set_data_source', dataset: 'd:po', source: { host_id: 'acme', dataset: 'purchase_orders', params: { status: 'closed' } } })).status).toBe(200);
  });

  it('is checked again at pull time: a dataset dropped from the catalogue, an unknown host', async () => {
    const id = await createDashboard();
    expect((await patchHost({ datasets: { purchase_orders: CATALOGUE.purchase_orders } })).status).toBe(200);
    const dropped = await creator.as(`/api/v1/dashboards/${id}/datasets/${ds('d:pv')}/viewer`);
    expect(dropped.status).toBe(502);
    expect(((await dropped.json()) as { error: { details: { reason: string } } }).error.details.reason).toBe('unknown_dataset');

    expect((await admin.as('/api/admin/hosts/acme', { method: 'DELETE' })).status).toBe(204);
    const gone = await admin.as(`/api/v1/dashboards/${id}/datasets/${ds('d:po')}/pull`, { method: 'POST' });
    // The admin is not in the dashboard's workspace: not found. The creator's host session ended with the host.
    expect([404, 502]).toContain(gone.status);
    expect(seen).toHaveLength(0);
  });

  it('refuses a dashboard in a workspace the host may not serve', async () => {
    const owner = await signIn(server, 'plain@example.com');
    const created = await owner.as('/api/v1/dashboards', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title: 'Mine', datasets: [PER_VIEWER] }) });
    expect(created.status).toBe(400);
    expect(((await created.json()) as { error: { message: string } }).error.message).toContain("may not serve data to this dashboard's workspace");
  });
});

describe('viewers who did not sign in through the host', () => {
  it('are refused by default, and sent as oa:<id> with their email once the host opts in', async () => {
    expect((await patchHost({ allowedWorkspaces: [workspaceId, 'wsp_default'] })).status).toBe(200);
    const owner = await signIn(server, 'plain@example.com');
    const created = await owner.as('/api/v1/dashboards', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Mine', datasets: [PER_VIEWER], ops: [KPI] }),
    });
    expect(created.status, await created.clone().text()).toBe(201);
    const id = ((await created.json()) as { id: string }).id;
    const path = `/api/v1/dashboards/${id}/datasets/${ds('d:pv')}/viewer`;

    const refused = await owner.as(path);
    expect(refused.status).toBe(403);
    const error = ((await refused.json()) as { error: { message: string; details: { reason: string } } }).error;
    expect(error.details.reason).toBe('viewer_not_from_host');
    expect(error.message).toContain('Open this dashboard from Acme ERP');
    expect(seen).toHaveLength(0);
    // The dashboard itself still reads, saying why there are no rows.
    const read = (await (await owner.as(`/api/v1/dashboards/${id}`)).json()) as { datasets: Array<{ refresh_error?: { code: string } }> };
    expect(read.datasets[0]!.refresh_error?.code).toBe('forbidden');

    expect((await patchHost({ allowOaViewers: true })).status).toBe(200);
    const allowed = await owner.as(path);
    expect(allowed.status).toBe(200);
    expect(seen[0]!.body.viewer).toEqual({ sub: `oa:${owner.id}`, wid: 'wsp_default', kind: 'oa', email: 'plain@example.com' });
  });

  it('anonymous readers are asked to sign in', async () => {
    const id = await createDashboard();
    const response = await server.request(`/api/v1/dashboards/${id}/datasets/${ds('d:pv')}/viewer`);
    expect([401, 404]).toContain(response.status);
    expect(seen).toHaveLength(0);
  });
});

describe('pull_dataset over MCP', () => {
  it('pulls a shared dataset for an agent, the same as the REST twin', async () => {
    expect((await patchHost({ allowedWorkspaces: [workspaceId, 'wsp_default'], allowOaViewers: true })).status).toBe(200);
    const owner = await signIn(server, 'plain@example.com');
    const connected = (await (await owner.as('/api/auth/mcp-tokens', jsonBody({ label: 'Agent' }))).json()) as { token: string };
    const call = async (name: string, args: Record<string, unknown>) => {
      const response = await server.request('/mcp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${connected.token}` },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
      });
      const body = (await response.json()) as { result: { content: Array<{ text: string }>; isError?: boolean } };
      return { isError: body.result.isError === true, text: body.result.content[0]!.text };
    };
    const created = await call('create_dashboard', { title: 'PO', datasets: [SHARED], ops: [KPI_PO] });
    expect(created.isError, created.text).toBe(false);
    const id = (JSON.parse(created.text) as { id: string }).id;
    const pulled = await call('pull_dataset', { dashboard: id, dataset: 'd:po' });
    expect(pulled.isError, pulled.text).toBe(false);
    expect(JSON.parse(pulled.text)).toMatchObject({ access: 'shared', stored: true, row_count: 2 });
    expect(seen[0]!.body.viewer.sub).toBe(`oa:${owner.id}`);
  });
});

describe('dashboard permissions for host callers', () => {
  it('need dashboards:write to create, and land in the host’s workspace', async () => {
    expect((await patchHost({ scopes: ['dashboards:*', 'docs:*', 'share:workspace'] })).status).toBe(200);
    // Allowed to write docs, so it has artifacts:write; not dashboards:write.
    const readOnly = await hostAccessToken('u-9', 'dashboards:read docs:write');
    const refused = await server.request('/api/v1/dashboards', {
      method: 'POST',
      headers: { Authorization: `Bearer ${readOnly}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Nope' }),
    });
    expect(refused.status).toBe(403);
    expect(((await refused.json()) as { error: { message: string } }).error.message).toContain('dashboards:write');

    const writer = await hostAccessToken('u-9', 'dashboards:read dashboards:write');
    const made = await server.request('/api/v1/dashboards', {
      method: 'POST',
      headers: { Authorization: `Bearer ${writer}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Mine' }),
    });
    expect(made.status, await made.clone().text()).toBe(201);
    const id = ((await made.json()) as { id: string }).id;
    const db = contextOf(server.app).database.db;
    expect(db.select({ workspaceId: artifacts.workspaceId }).from(artifacts).where(eq(artifacts.id, id)).get()?.workspaceId).toBe(workspaceId);

    const copy = await server.request(`/api/v1/dashboards/${id}/duplicate`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${writer}`, 'Content-Type': 'application/json' },
      body: '{}',
    });
    expect(copy.status, await copy.clone().text()).toBe(201);
    const copyId = ((await copy.json()) as { id: string }).id;
    expect(db.select({ workspaceId: artifacts.workspaceId }).from(artifacts).where(eq(artifacts.id, copyId)).get()?.workspaceId).toBe(workspaceId);

    // Deleting needs dashboards:delete.
    const noDelete = await server.request(`/api/v1/dashboards/${id}?confirm=true`, { method: 'DELETE', headers: { Authorization: `Bearer ${writer}` } });
    expect(noDelete.status).toBe(403);
    const deleter = await hostAccessToken('u-9', 'dashboards:read dashboards:write dashboards:delete');
    const deleted = await server.request(`/api/v1/dashboards/${id}?confirm=true`, { method: 'DELETE', headers: { Authorization: `Bearer ${deleter}` } });
    expect(deleted.status, await deleted.clone().text()).toBe(200);
  });

  it('need dashboards:read to read', async () => {
    const id = await createDashboard();
    expect((await patchHost({ scopes: ['docs:read', 'share:workspace'] })).status).toBe(200);
    const token = await hostAccessToken('u-1');
    const read = await server.request(`/api/v1/dashboards/${id}`, { headers: { Authorization: `Bearer ${token}` } });
    expect(read.status).toBe(403);
    expect(((await read.json()) as { error: { message: string } }).error.message).toContain('dashboards:read');
  });
});

describe('sensitive dashboards', () => {
  it('cannot be made public, and webhooks treat them as sensitive', async () => {
    const owner = await signIn(server, 'plain@example.com');
    const created = await owner.as('/api/v1/dashboards', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title: 'Board' }) });
    const id = ((await created.json()) as { id: string }).id;
    const hooks = contextOf(server.app).workspaceWebhooks;
    expect(hooks.sensitiveOf(id)).toBe(false);
    const publicOnce = await owner.as(`/api/artifacts/${id}/sharing/public`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ isPublic: true }) });
    expect(publicOnce.status).toBe(200);
    await owner.as(`/api/artifacts/${id}/sharing/public`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ isPublic: false }) });

    const marked = await owner.as(`/api/v1/dashboards/${id}/ops`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mode: 'direct', ops: [{ op: 'set_meta', sensitive: true }] }) });
    expect(marked.status, await marked.clone().text()).toBe(200);
    expect(hooks.sensitiveOf(id)).toBe(true);

    const refused = await owner.as(`/api/artifacts/${id}/sharing/public`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ isPublic: true }) });
    expect(refused.status).toBe(403);
    expect(((await refused.json()) as { error: { message: string } }).error.message).toContain('marked sensitive');
    // Docs are unaffected.
    const doc = await owner.publish({ type: 'markdown', content: '# Note' });
    expect(hooks.sensitiveOf(doc.id)).toBe(false);
  });

  it('closes a public link at once when the dashboard is marked sensitive, by an op or a live edit', async () => {
    const owner = await signIn(server, 'plain2@example.com');
    const put = (id: string, isPublic: boolean) =>
      owner.as(`/api/artifacts/${id}/sharing/public`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ isPublic }) });
    const created = await owner.as('/api/v1/dashboards', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title: 'Board' }) });
    const { id } = (await created.json()) as { id: string };
    expect((await put(id, true)).status).toBe(200);
    const anonymousRead = () => server.request(`/api/artifacts/${id}`);
    expect((await anonymousRead()).status).toBe(200);

    const changes: string[] = [];
    contextOf(server.app).events.on('share.changed', (event) => changes.push(event.data.change));
    const marked = await owner.as(`/api/v1/dashboards/${id}/ops`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mode: 'direct', ops: [{ op: 'set_meta', sensitive: true }] }) });
    expect(marked.status).toBe(200);
    expect(contextOf(server.app).database.db.select().from(artifacts).where(eq(artifacts.id, id)).get()!.isPublic).toBe(0);
    expect(changes).toContain('public');
    expect((await anonymousRead()).status).toBe(404);
  });

  it('reads as private even while the stored flag still says public', async () => {
    const owner = await signIn(server, 'plain3@example.com');
    const created = await owner.as('/api/v1/dashboards', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title: 'Board' }) });
    const { id } = (await created.json()) as { id: string };
    await owner.as(`/api/v1/dashboards/${id}/ops`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mode: 'direct', ops: [{ op: 'set_meta', sensitive: true }] }) });
    // Forced past every path that refuses it, as a stale row from before would be.
    contextOf(server.app).database.db.update(artifacts).set({ isPublic: 1 }).where(eq(artifacts.id, id)).run();
    expect(contextOf(server.app).sharing.accessFactsFor(contextOf(server.app).artifacts.get(id)).isPublic).toBe(false);
    expect((await server.request(`/api/artifacts/${id}`)).status).toBe(404);
  });

  it('refuses a host token granted share:public', async () => {
    expect((await patchHost({ scopes: ['dashboards:*', 'share:workspace', 'share:public'] })).status).toBe(200);
    const token = await hostAccessToken('u-1');
    const bearer = (init: RequestInit = {}): RequestInit => ({ ...init, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` } });
    const created = await server.request('/api/v1/dashboards', bearer({ method: 'POST', body: JSON.stringify({ title: 'Host board' }) }));
    expect(created.status, await created.clone().text()).toBe(201);
    const { id } = (await created.json()) as { id: string };
    // The grant works on a dashboard that is not sensitive…
    expect((await server.request(`/api/artifacts/${id}/sharing/public`, bearer({ method: 'PUT', body: JSON.stringify({ isPublic: true }) }))).status).toBe(200);
    // …and marking it sensitive closes the link and refuses opening it again.
    const marked = await server.request(`/api/v1/dashboards/${id}/ops`, bearer({ method: 'POST', body: JSON.stringify({ mode: 'direct', ops: [{ op: 'set_meta', sensitive: true }] }) }));
    expect(marked.status, await marked.clone().text()).toBe(200);
    const refused = await server.request(`/api/artifacts/${id}/sharing/public`, bearer({ method: 'PUT', body: JSON.stringify({ isPublic: true }) }));
    expect(refused.status).toBe(403);
    expect(((await refused.json()) as { error: { message: string } }).error.message).toContain('marked sensitive');
    expect(contextOf(server.app).database.db.select().from(artifacts).where(eq(artifacts.id, id)).get()!.isPublic).toBe(0);
  });

  it('has no MCP tool that makes anything public', async () => {
    const owner = await signIn(server, 'plain4@example.com');
    const token = ((await (await owner.as('/api/auth/mcp-tokens', jsonBody({ label: 'Claude Code' }))).json()) as { token: string }).token;
    const listed = await server.request('/mcp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
    });
    const tools = ((await listed.json()) as { result: { tools: { name: string; inputSchema: { properties?: Record<string, unknown> } }[] } }).result.tools;
    expect(tools.length).toBeGreaterThan(10);
    for (const tool of tools) {
      expect(tool.name).not.toMatch(/public/i);
      expect(Object.keys(tool.inputSchema.properties ?? {}).filter((key) => /public/i.test(key))).toEqual([]);
    }
  });
});
