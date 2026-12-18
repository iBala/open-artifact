/**
 * The host sign-in protocol (DASHBOARDS_PRD.md §4): client credentials with
 * private_key_jwt, launch tokens, revocation, identity keyed by (host, sub),
 * and OA's own JWKS.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { generateKeyPairSync, createPublicKey, type KeyObject } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { createTestServer, signIn, jsonBody, TEST_BASE_URL, type TestServer, type SignedInUser } from './helpers/server.js';
import { signJwt, decodeJwt, verifySignature, publicKeyFromJwk } from '../src/hosts/jwt.js';
import { contextOf } from '../src/http/app.js';
import { hostIdentities, users } from '../src/db/schema.js';
import { isHostIdentityAddress } from '../src/hosts/service.js';

const ADMIN = 'admin@example.com';
const JWKS_URL = 'https://host.example.com/.well-known/jwks.json';

let server: TestServer;
let admin: SignedInUser;
let hostKey: { privateKey: KeyObject; publicKey: KeyObject };
let jwks: { keys: unknown[] };
let jwksFetches = 0;
let workspaceId: string;
let jtiCounter = 0;

function jwkOf(key: KeyObject, kid: string) {
  return { ...key.export({ format: 'jwk' }), kid, alg: 'ES256', use: 'sig' };
}

const hostFetch = (async (url: string | URL | Request) => {
  if (String(url) !== JWKS_URL) return new Response('no', { status: 404 });
  jwksFetches += 1;
  return new Response(JSON.stringify(jwks), { status: 200, headers: { 'content-type': 'application/json' } });
}) as typeof fetch;

const now = () => Math.floor(Date.now() / 1000);

function token(claims: Record<string, unknown>, key: KeyObject = hostKey.privateKey, kid = 'k1'): string {
  jtiCounter += 1;
  return signJwt({ iss: 'acme', iat: now(), exp: now() + 50, jti: `jti-${jtiCounter}-${Math.random()}`, ...claims }, 'ES256', key, { kid });
}

function assertion(claims: Record<string, unknown> = {}): string {
  return token({ aud: `${TEST_BASE_URL}/oauth/token`, sub: 'u-1', wid: workspaceId, email: 'pat@acme.test', name: 'Pat', roles: ['analyst'], ...claims });
}

function launchToken(claims: Record<string, unknown> = {}): string {
  return token({ aud: TEST_BASE_URL, sub: 'u-1', wid: workspaceId, email: 'pat@acme.test', name: 'Pat', roles: ['analyst'], ...claims });
}

function clientCredentials(assertionJwt: string, extra: Record<string, string> = {}) {
  return server.request('/oauth/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'client_credentials',
      client_assertion_type: 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer',
      client_assertion: assertionJwt,
      ...extra,
    }).toString(),
  });
}

async function accessToken(claims: Record<string, unknown> = {}, extra: Record<string, string> = {}): Promise<string> {
  const response = await clientCredentials(assertion(claims), extra);
  expect(response.status, await response.clone().text()).toBe(200);
  return ((await response.json()) as { access_token: string }).access_token;
}

const bearer = (value: string, init: RequestInit = {}): RequestInit => ({
  ...init,
  headers: { Authorization: `Bearer ${value}`, 'Content-Type': 'application/json', ...(init.headers ?? {}) },
});

beforeEach(async () => {
  hostKey = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  jwks = { keys: [jwkOf(hostKey.publicKey, 'k1')] };
  jwksFetches = 0;
  server = createTestServer({ SIGNUP_MODE: 'open', ADMIN_EMAILS: ADMIN }, { hostFetch });
  admin = await signIn(server, ADMIN);
  const created = await admin.as('/api/admin/workspaces', jsonBody({ name: 'Acme' }));
  workspaceId = ((await created.json()) as { id: string }).id;
  const registered = await admin.as(
    '/api/admin/hosts',
    jsonBody({
      hostId: 'acme',
      name: 'Acme ERP',
      jwksUrl: JWKS_URL,
      allowedWorkspaces: [workspaceId],
      allowedOrigins: ['https://erp.acme.test'],
      dataEndpoint: 'https://erp.acme.test/oa/data',
      scopes: ['dashboards:*', 'docs:read', 'docs:write', 'comments:*', 'share:workspace'],
      roleMap: { analyst: 'member', owner: 'admin' },
    }),
  );
  expect(registered.status, await registered.clone().text()).toBe(201);
});

afterEach(() => server.close());

describe('the host registry', () => {
  it('is for instance admins only', async () => {
    const someone = await signIn(server, 'someone@example.com');
    expect((await someone.as('/api/admin/hosts')).status).toBe(404);
    const list = (await (await admin.as('/api/admin/hosts')).json()) as { hosts: { hostId: string; scopes: string[] }[] };
    expect(list.hosts[0]!.hostId).toBe('acme');
    expect(list.hosts[0]!.scopes).toEqual(['dashboards:read', 'dashboards:write', 'dashboards:delete', 'docs:read', 'docs:write', 'comments:read', 'comments:write', 'share:workspace']);
  });

  it('refuses HS256 secrets without the dev flag, and an unusable key', async () => {
    const hs = await admin.as('/api/admin/hosts', jsonBody({ hostId: 'dev', name: 'Dev', hs256Secret: 'x'.repeat(40) }));
    expect(hs.status).toBe(400);
    const bad = await admin.as('/api/admin/hosts', jsonBody({ hostId: 'bad', name: 'Bad', publicKey: 'not a key' }));
    expect(bad.status).toBe(400);
    const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 }).publicKey.export({ type: 'spki', format: 'pem' }).toString();
    expect((await admin.as('/api/admin/hosts', jsonBody({ hostId: 'rsa', name: 'Rsa', publicKey: rsa }))).status).toBe(400);
  });

  it('accepts HS256 with the dev flag', async () => {
    server.close();
    server = createTestServer({ SIGNUP_MODE: 'open', ADMIN_EMAILS: ADMIN, OA_HOST_ALLOW_HS256: 'true' }, { hostFetch });
    admin = await signIn(server, ADMIN);
    const secret = 's'.repeat(40);
    const made = await admin.as('/api/admin/hosts', jsonBody({ hostId: 'dev', name: 'Dev', hs256Secret: secret, allowedWorkspaces: ['wsp_default'] }));
    expect(made.status).toBe(201);
    const jwt = signJwt(
      { iss: 'dev', aud: TEST_BASE_URL, sub: 'd1', wid: 'wsp_default', roles: [], iat: now(), exp: now() + 30, jti: 'hs-1' },
      'HS256',
      Buffer.from(secret),
    );
    const launched = await server.request('/auth/host/launch', jsonBody({ launch_token: jwt, delivery: 'token' }));
    expect(launched.status).toBe(200);
  });
});

describe('client credentials (private_key_jwt)', () => {
  it('issues a 15-minute token that acts as the person, pinned to the workspace', async () => {
    const response = await clientCredentials(assertion());
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    const body = (await response.json()) as Record<string, unknown>;
    expect(body.token_type).toBe('Bearer');
    expect(body.expires_in).toBe(900);
    expect(String(body.scope).split(' ')).toContain('dashboards:write');

    const access = String(body.access_token);
    const created = await server.request('/api/artifacts', bearer(access, { method: 'POST', body: JSON.stringify({ type: 'markdown', content: '# From the host' }) }));
    expect(created.status, await created.clone().text()).toBe(201);
    const artifact = (await created.json()) as { id: string; ownerId: string };
    const identity = contextOf(server.app).database.db.select().from(hostIdentities).get();
    expect(artifact.ownerId).toBe(identity!.userId);
    expect(contextOf(server.app).artifacts.workspaceOf(artifact.id)).toBe(workspaceId);
    const me = (await (await server.request('/api/workspaces', bearer(access))).json()) as { current: string; workspaces: unknown[] };
    expect(me.current).toBe(workspaceId);
    expect(me.workspaces).toHaveLength(1);
  });

  it('narrows to the scopes asked for, and refuses scopes the host was not granted', async () => {
    const access = await accessToken({}, { scope: 'docs:read' });
    const created = await server.request('/api/artifacts', bearer(access, { method: 'POST', body: JSON.stringify({ type: 'markdown', content: '# x' }) }));
    expect(created.status).toBe(403);
    const refused = await clientCredentials(assertion(), { scope: 'share:public' });
    expect(refused.status).toBe(400);
    expect(((await refused.json()) as { error: string }).error).toBe('invalid_scope');
  });

  it('applies per-kind grants: docs may not be deleted by this host', async () => {
    const access = await accessToken();
    const created = (await (
      await server.request('/api/artifacts', bearer(access, { method: 'POST', body: JSON.stringify({ type: 'markdown', content: '# x' }) }))
    ).json()) as { id: string };
    const deleted = await server.request(`/api/artifacts/${created.id}?confirm=true`, bearer(access, { method: 'DELETE' }));
    expect(deleted.status).toBe(403);
  });

  it('cannot reach anything outside its workspace, even the person’s own', async () => {
    const access = await accessToken();
    const other = await signIn(server, 'other@example.com');
    const mine = await other.publish({ type: 'markdown', content: '# Default workspace' });
    expect((await server.request(`/api/artifacts/${mine.id}`, bearer(access))).status).toBe(404);
  });

  const rejections: [string, () => Promise<Response>, number, string][] = [
    ['a bad signature', () => clientCredentials(token({ aud: `${TEST_BASE_URL}/oauth/token`, sub: 'u', wid: workspaceId }, generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey)), 401, 'invalid_client'],
    ['the wrong audience', () => clientCredentials(assertion({ aud: TEST_BASE_URL })), 400, 'invalid_grant'],
    ['an expired assertion', () => clientCredentials(assertion({ iat: now() - 400, exp: now() - 100 })), 400, 'invalid_grant'],
    ['an assertion living too long', () => clientCredentials(assertion({ exp: now() + 3600 })), 400, 'invalid_grant'],
    ['no sub', () => clientCredentials(assertion({ sub: undefined })), 400, 'invalid_grant'],
    ['no wid', () => clientCredentials(assertion({ wid: undefined })), 400, 'invalid_grant'],
    ['a workspace the host may not act for', () => clientCredentials(assertion({ wid: 'wsp_default' })), 400, 'access_denied'],
    ['an unknown host', () => clientCredentials(assertion({ iss: 'nobody' })), 401, 'invalid_client'],
    ['a launch token used as an assertion', () => clientCredentials(launchToken()), 400, 'invalid_grant'],
    ['the wrong assertion type', () => clientCredentials(assertion(), { client_assertion_type: 'password' }), 400, 'invalid_request'],
    ['an unsupported algorithm', () => clientCredentials(signJwt({ iss: 'acme', aud: `${TEST_BASE_URL}/oauth/token`, sub: 'u', wid: workspaceId, exp: now() + 30, jti: 'none-alg' }, 'HS256', Buffer.from('x'.repeat(40)))), 401, 'invalid_client'],
  ];
  for (const [name, send, status, error] of rejections) {
    it(`refuses ${name}`, async () => {
      const response = await send();
      expect(response.status).toBe(status);
      expect(((await response.json()) as { error: string }).error).toBe(error);
    });
  }

  it('refuses a reused jti', async () => {
    const once = assertion();
    expect((await clientCredentials(once)).status).toBe(200);
    const again = await clientCredentials(once);
    expect(again.status).toBe(400);
    expect(((await again.json()) as { reason: string }).reason).toBe('replayed');
  });

  it('refuses a person whose roles map to nothing', async () => {
    const response = await clientCredentials(assertion({ roles: ['intern'] }));
    expect(response.status).toBe(400);
    expect(((await response.json()) as { error: string }).error).toBe('access_denied');
  });

  it('picks up a rotated key by refetching the JWKS for an unknown kid', async () => {
    await accessToken();
    expect(jwksFetches).toBe(1);
    const next = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    jwks = { keys: [jwkOf(next.publicKey, 'k2')] };
    // Unknown kids refetch at most every 30 seconds.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.now() + 31_000);
    const response = await clientCredentials(
      token({ aud: `${TEST_BASE_URL}/oauth/token`, sub: 'u-1', wid: workspaceId, roles: ['analyst'] }, next.privateKey, 'k2'),
    );
    vi.useRealTimers();
    expect(response.status).toBe(200);
    expect(jwksFetches).toBe(2);
  });

  it('works with an uploaded EdDSA public key', async () => {
    const ed = generateKeyPairSync('ed25519');
    const pem = ed.publicKey.export({ type: 'spki', format: 'pem' }).toString();
    expect((await admin.as('/api/admin/hosts/acme', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ publicKey: pem, jwksUrl: null }) })).status).toBe(200);
    const jwt = signJwt(
      { iss: 'acme', aud: `${TEST_BASE_URL}/oauth/token`, sub: 'u-9', wid: workspaceId, roles: ['analyst'], iat: now(), exp: now() + 30, jti: 'ed-1' },
      'EdDSA',
      ed.privateKey,
    );
    expect((await clientCredentials(jwt)).status).toBe(200);
  });
});

describe('identity', () => {
  it('is keyed by (host, sub), never merged by email', async () => {
    const native = await signIn(server, 'pat@acme.test');
    await accessToken();
    const identity = contextOf(server.app).database.db.select().from(hostIdentities).get()!;
    expect(identity.userId).not.toBe(native.id);
    expect(identity.email).toBe('pat@acme.test');
    const account = contextOf(server.app).database.db.select().from(users).where(eq(users.id, identity.userId)).get()!;
    expect(isHostIdentityAddress(account.email)).toBe(true);
    expect(account.hostId).toBe('acme');
    // Same sub again: same account. A different sub with the same email: another account.
    await accessToken();
    await accessToken({ sub: 'u-2' });
    const all = contextOf(server.app).database.db.select().from(hostIdentities).all();
    expect(all).toHaveLength(2);
    expect(new Set(all.map((row) => row.userId)).size).toBe(2);
  });

  it('never mails a host person', async () => {
    const access = await accessToken();
    const owner = await signIn(server, 'native@example.com');
    void owner;
    server.mailer.clear();
    const created = (await (
      await server.request('/api/artifacts', bearer(access, { method: 'POST', body: JSON.stringify({ type: 'markdown', content: '# x' }) }))
    ).json()) as { id: string };
    void created;
    expect(server.mailer.sent.filter((mail) => isHostIdentityAddress(mail.to))).toHaveLength(0);
  });
});

describe('launch tokens', () => {
  it('opens an 8-hour cookie session with a form post and redirects to return_to', async () => {
    const response = await server.request('/auth/host/launch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ launch_token: launchToken({ return_to: '/a/some-slug?x=1' }) }).toString(),
    });
    expect(response.status).toBe(303);
    expect(response.headers.get('location')).toBe('/a/some-slug?x=1');
    const cookie = response.headers.get('set-cookie')!;
    expect(cookie).toContain('oa_session=oas_');
    expect(cookie).toContain('HttpOnly');
    const me = await server.request('/api/workspaces', { headers: { Cookie: cookie.split(';')[0]! } });
    const body = (await me.json()) as { current: string; canSwitch: boolean };
    expect(body.current).toBe(workspaceId);
    expect(body.canSwitch).toBe(false);
  });

  it('hands a frame an in-memory session token, accepted as a bearer', async () => {
    const response = await server.request('/auth/host/launch', jsonBody({ launch_token: launchToken({ roles: ['owner'] }), delivery: 'token' }));
    expect(response.status).toBe(200);
    expect(response.headers.get('set-cookie')).toBeNull();
    const body = (await response.json()) as { sessionToken: string; role: string; expiresIn: number; workspaceId: string };
    expect(body.role).toBe('admin');
    expect(body.expiresIn).toBe(8 * 3600);
    const me = await server.request('/api/workspaces', bearer(body.sessionToken));
    expect(((await me.json()) as { current: string }).current).toBe(workspaceId);
  });

  it('refuses a replayed launch token', async () => {
    const once = launchToken();
    expect((await server.request('/auth/host/launch', jsonBody({ launch_token: once, delivery: 'token' }))).status).toBe(200);
    const again = await server.request('/auth/host/launch', jsonBody({ launch_token: once, delivery: 'token' }));
    expect(again.status).toBe(401);
    expect(((await again.json()) as { error: { details: { reason: string } } }).error.details.reason).toBe('replayed');
  });

  it('refuses a launch token living longer than 60 seconds', async () => {
    const response = await server.request('/auth/host/launch', jsonBody({ launch_token: launchToken({ exp: now() + 300 }) }));
    expect(response.status).toBe(401);
    expect(((await response.json()) as { error: { details: { reason: string } } }).error.details.reason).toBe('lifetime_too_long');
  });

  it('refuses a client assertion used as a launch token', async () => {
    const response = await server.request('/auth/host/launch', jsonBody({ launch_token: assertion() }));
    expect(((await response.json()) as { error: { details: { reason: string } } }).error.details.reason).toBe('wrong_audience');
  });

  for (const returnTo of ['https://evil.example.com/', '//evil.example.com/x', 'javascript:alert(1)', '/\\evil.example.com']) {
    it(`refuses return_to ${returnTo}`, async () => {
      const response = await server.request('/auth/host/launch', jsonBody({ launch_token: launchToken({ return_to: returnTo }) }));
      expect(response.status).toBe(401);
      expect(((await response.json()) as { error: { details: { reason: string } } }).error.details.reason).toBe('bad_return_to');
    });
  }

  it('accepts return_to as a same-origin absolute URL', async () => {
    const response = await server.request('/auth/host/launch', jsonBody({ launch_token: launchToken({ return_to: `${TEST_BASE_URL}/a/x` }) }));
    expect(((await response.json()) as { redirectTo: string }).redirectTo).toBe('/a/x');
  });

  it('updates the membership role from the host roles on each launch', async () => {
    await server.request('/auth/host/launch', jsonBody({ launch_token: launchToken({ roles: ['owner'] }), delivery: 'token' }));
    const identity = contextOf(server.app).database.db.select().from(hostIdentities).get()!;
    const ws = contextOf(server.app).workspaces;
    expect(ws.roleOf(workspaceId, { id: identity.userId, hostId: 'acme', deletedAt: null })).toBe('admin');
    await server.request('/auth/host/launch', jsonBody({ launch_token: launchToken({ roles: ['analyst'] }), delivery: 'token' }));
    expect(ws.roleOf(workspaceId, { id: identity.userId, hostId: 'acme', deletedAt: null })).toBe('member');
  });

  it('refuses a disabled host', async () => {
    await admin.as('/api/admin/hosts/acme', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ disabled: true }) });
    const response = await server.request('/auth/host/launch', jsonBody({ launch_token: launchToken() }));
    expect(((await response.json()) as { error: { details: { reason: string } } }).error.details.reason).toBe('host_disabled');
  });
});

describe('revocation', () => {
  function hostApiToken(claims: Record<string, unknown> = {}) {
    return token({ aud: `${TEST_BASE_URL}/api/v1/hosts`, ...claims });
  }

  it('ends sessions and access tokens for one sub', async () => {
    const launched = (await (await server.request('/auth/host/launch', jsonBody({ launch_token: launchToken(), delivery: 'token' }))).json()) as { sessionToken: string };
    const access = await accessToken();
    expect((await server.request('/api/workspaces', bearer(launched.sessionToken))).status).toBe(200);

    const revoked = await server.request('/api/v1/hosts/sessions/revoke', bearer(hostApiToken(), { method: 'POST', body: JSON.stringify({ sub: 'u-1' }) }));
    expect(revoked.status).toBe(200);
    expect(((await revoked.json()) as { revoked: { sessions: number; tokens: number } }).revoked).toEqual({ sessions: 1, tokens: 1 });
    expect((await server.request('/api/workspaces', bearer(launched.sessionToken))).status).toBe(401);
    expect((await server.request('/api/workspaces', bearer(access))).status).toBe(401);
  });

  it('needs a host API token: not a launch token, not nothing', async () => {
    expect((await server.request('/api/v1/hosts/sessions/revoke', jsonBody({ sub: 'u-1' }))).status).toBe(401);
    const withLaunch = await server.request('/api/v1/hosts/sessions/revoke', bearer(launchToken(), { method: 'POST', body: JSON.stringify({ sub: 'u-1' }) }));
    expect(withLaunch.status).toBe(401);
  });
});

describe('OA signing keys', () => {
  it('publishes an ES256 key that verifies what OA signs, and rotates', async () => {
    const first = (await (await server.request('/.well-known/jwks.json')).json()) as { keys: { kid: string; d?: string }[] };
    expect(first.keys).toHaveLength(1);
    expect(first.keys[0]!.d).toBeUndefined();
    const signed = contextOf(server.app).signingKeys.sign({ iss: TEST_BASE_URL, aud: 'acme', sub: 'u-1' });
    const decoded = decodeJwt(signed);
    expect(decoded.header.kid).toBe(first.keys[0]!.kid);
    expect(verifySignature(decoded, 'ES256', publicKeyFromJwk(first.keys[0])!)).toBe(true);

    const rotated = await admin.as('/api/admin/signing-keys/rotate', { method: 'POST' });
    expect(rotated.status).toBe(200);
    const after = (await (await server.request('/.well-known/jwks.json')).json()) as { keys: { kid: string }[] };
    expect(after.keys).toHaveLength(2);
    const next = decodeJwt(contextOf(server.app).signingKeys.sign({}));
    expect(next.header.kid).not.toBe(first.keys[0]!.kid);
    expect(createPublicKey).toBeDefined();
  });

  it('keeps the private key sealed in the database', () => {
    const row = contextOf(server.app).database.raw.prepare(`select value from instance_settings where key = 'oa_signing_keys'`).get() as { value: string };
    expect(row.value).not.toContain('"d":');
  });
});
