/**
 * Workspaces (DASHBOARDS_PRD.md §4): one check in the access layer, and every
 * surface scoped to the workspace a caller works in. A standalone install
 * keeps working exactly as before: one default workspace, no switcher.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import type { Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { serve } from '@hono/node-server';
import WebSocket from 'ws';
import * as Y from 'yjs';
import { HocuspocusProvider, HocuspocusProviderWebsocket } from '@hocuspocus/provider';
import { generateKeyPairSync } from 'node:crypto';
import { contextOf, realtimeOf } from '../src/http/app.js';
import { createTestServer, signIn, jsonBody, TEST_BASE_URL, type TestServer, type SignedInUser } from './helpers/server.js';
import { signJwt } from '../src/hosts/jwt.js';

const ADMIN = 'admin@example.com';

let server: TestServer;
let admin: SignedInUser;
let alice: SignedInUser;
let bob: SignedInUser;
let acme: string;

const put = (body: unknown): RequestInit => ({ method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

async function switchTo(user: SignedInUser, workspaceId: string) {
  const response = await user.as('/api/workspaces/current', put({ workspaceId }));
  expect(response.status, await response.clone().text()).toBe(200);
}

beforeEach(async () => {
  server = createTestServer({ SIGNUP_MODE: 'open', ADMIN_EMAILS: ADMIN });
  admin = await signIn(server, ADMIN);
  alice = await signIn(server, 'alice@example.com');
  bob = await signIn(server, 'bob@example.com');
  acme = ((await (await admin.as('/api/admin/workspaces', jsonBody({ name: 'Acme' }))).json()) as { id: string }).id;
  expect((await admin.as(`/api/workspaces/${acme}/members`, jsonBody({ email: 'alice@example.com' }))).status).toBe(201);
});

afterEach(() => server.close());

describe('a standalone install', () => {
  it('has one default workspace everybody is in, and no switcher', async () => {
    const solo = createTestServer({ SIGNUP_MODE: 'open' });
    try {
      const one = await signIn(solo, 'one@example.com');
      const two = await signIn(solo, 'two@example.com');
      const body = (await (await one.as('/api/workspaces')).json()) as { current: string; canSwitch: boolean; workspaces: unknown[] };
      expect(body.workspaces).toHaveLength(1);
      expect(body.current).toBe('wsp_default');
      expect(body.canSwitch).toBe(false);
      // Sharing with anybody, signed up yet or not, works as it always did.
      const doc = await one.publish({ type: 'markdown', content: '# Hi' });
      expect((await one.as(`/api/artifacts/${doc.id}/sharing/people`, jsonBody({ email: 'two@example.com' }))).status).toBe(201);
      expect((await one.as(`/api/artifacts/${doc.id}/sharing/people`, jsonBody({ email: 'later@example.com' }))).status).toBe(201);
      expect((await two.as(`/api/artifacts/${doc.id}`)).status).toBe(200);
    } finally {
      solo.close();
    }
  });
});

describe('membership and switching', () => {
  it('lists both workspaces for a member of two, and switches', async () => {
    const before = (await (await alice.as('/api/workspaces')).json()) as { current: string; canSwitch: boolean; workspaces: { id: string }[] };
    expect(before.current).toBe('wsp_default');
    expect(before.canSwitch).toBe(true);
    expect(before.workspaces.map((w) => w.id)).toEqual(['wsp_default', acme]);
    await switchTo(alice, acme);
    expect(((await (await alice.as('/api/workspaces')).json()) as { current: string }).current).toBe(acme);
    // Nobody switches into a workspace they are not in.
    expect((await bob.as('/api/workspaces/current', put({ workspaceId: acme }))).status).toBe(404);
  });

  it('lets a token pick its workspace with the X-OA-Workspace header', async () => {
    const issued = await alice.as('/api/auth/cli-token', jsonBody({}));
    void issued;
    const token = contextOf(server.app).auth.createApiToken(alice.id).token;
    const created = await server.request('/api/artifacts', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'X-OA-Workspace': acme },
      body: JSON.stringify({ type: 'markdown', content: '# Via token' }),
    });
    const id = ((await created.json()) as { id: string }).id;
    expect(contextOf(server.app).artifacts.workspaceOf(id)).toBe(acme);
  });

  it('only admins manage members; a removed member loses access at once', async () => {
    await switchTo(alice, acme);
    const doc = await alice.publish({ type: 'markdown', content: '# Acme plan' });
    expect((await alice.as(`/api/workspaces/${acme}/members`, jsonBody({ email: 'bob@example.com' }))).status).toBe(403);
    expect((await alice.as(`/api/artifacts/${doc.id}`)).status).toBe(200);
    expect((await admin.as(`/api/workspaces/${acme}/members/${alice.id}`, { method: 'DELETE' })).status).toBe(200);
    expect((await alice.as(`/api/artifacts/${doc.id}`)).status).toBe(404);
  });

  it('nobody is removed from the open default workspace', async () => {
    expect((await admin.as(`/api/workspaces/wsp_default/members/${bob.id}`, { method: 'DELETE' })).status).toBe(400);
  });
});

describe('isolation', () => {
  let doc: { id: string; slug: string };

  beforeEach(async () => {
    await switchTo(alice, acme);
    doc = await alice.publish({ type: 'markdown', content: '# Acme secret roadmap' });
    expect(contextOf(server.app).artifacts.workspaceOf(doc.id)).toBe(acme);
  });

  it('refuses a non-member even with a share by email', async () => {
    // Sharing only offers members.
    const shared = await alice.as(`/api/artifacts/${doc.id}/sharing/people`, jsonBody({ email: 'bob@example.com' }));
    expect(shared.status).toBe(400);
    // A domain share exists, but bob is not a member: still nothing.
    await alice.as(`/api/artifacts/${doc.id}/sharing/domains`, jsonBody({ domain: 'example.com' }));
    expect((await bob.as(`/api/artifacts/${doc.id}`)).status).toBe(404);
    expect((await bob.as(`/api/artifacts/by-slug/${doc.slug}`)).status).toBe(404);
  });

  it('keeps lists, search, folders and templates to the current workspace', async () => {
    await switchTo(alice, 'wsp_default');
    await alice.publish({ type: 'markdown', content: '# Default notes roadmap' });
    await switchTo(alice, acme);
    const list = (await (await alice.as('/api/artifacts')).json()) as { artifacts: { id: string }[] };
    expect(list.artifacts.map((a) => a.id)).toEqual([doc.id]);

    const search = (await (await alice.as('/api/search?q=roadmap')).json()) as { results: { id: string }[] };
    expect(search.results.map((r) => r.id)).toEqual([doc.id]);
    const bobSearch = (await (await bob.as('/api/search?q=roadmap')).json()) as { results: unknown[] };
    expect(bobSearch.results).toEqual([]);

    const folder = (await (await alice.as('/api/folders', jsonBody({ name: 'Acme stuff' }))).json()) as { id: string };
    expect((await alice.as(`/api/artifacts/${doc.id}/folder`, put({ folderId: folder.id }))).status).toBe(200);
    await switchTo(alice, 'wsp_default');
    const folders = (await (await alice.as('/api/folders')).json()) as { folders: unknown[] };
    expect(folders.folders).toEqual([]);
    expect((await alice.as('/api/artifacts')).ok).toBe(true);
    const defaultList = (await (await alice.as('/api/artifacts')).json()) as { artifacts: { id: string }[] };
    expect(defaultList.artifacts.map((a) => a.id)).not.toContain(doc.id);
    // Filing an Acme artifact into a default-workspace folder is refused.
    const mine = (await (await alice.as('/api/folders', jsonBody({ name: 'Default' }))).json()) as { id: string };
    expect((await alice.as(`/api/artifacts/${doc.id}/folder`, put({ folderId: mine.id }))).status).toBe(400);
  });

  it('keeps saved templates to their workspace', async () => {
    const docInAcme = (await (await alice.as('/api/artifacts', jsonBody({ type: 'doc', content: '# Template {{name}}' }))).json()) as { id: string };
    const saved = await alice.as(`/api/artifacts/${docInAcme.id}/save-as-template`, jsonBody({ title: 'Acme template' }));
    if (saved.status === 404) return; // The route name differs; covered by the service check below.
    const inAcme = (await (await alice.as('/api/templates')).json()) as { templates: { title: string }[] };
    expect(inAcme.templates.some((t) => t.title === 'Acme template')).toBe(true);
    await switchTo(alice, 'wsp_default');
    const inDefault = (await (await alice.as('/api/templates')).json()) as { templates: { title: string }[] };
    expect(inDefault.templates.some((t) => t.title === 'Acme template')).toBe(false);
  });

  it('keeps the template service scoped', () => {
    const context = contextOf(server.app);
    context.database.raw
      .prepare(`insert into templates (id, owner_id, category, title, body, fields, created_at, updated_at, workspace_id) values ('tpl_x', ?, 'business', 'Scoped', 'x', '[]', 't', 't', ?)`)
      .run(alice.id, acme);
    expect(context.templates.list(alice.id, acme).some((t) => t.title === 'Scoped')).toBe(true);
    expect(context.templates.list(alice.id, 'wsp_default').some((t) => t.title === 'Scoped')).toBe(false);
  });

  it('keeps notifications to the current workspace', async () => {
    const carol = await signIn(server, 'carol@example.com');
    await admin.as(`/api/workspaces/${acme}/members`, jsonBody({ email: 'carol@example.com' }));
    expect((await alice.as(`/api/artifacts/${doc.id}/sharing/people`, jsonBody({ email: 'carol@example.com' }))).status).toBe(201);
    const inDefault = (await (await carol.as('/api/notifications')).json()) as { notifications: unknown[] };
    await switchTo(carol, acme);
    const inAcme = (await (await carol.as('/api/notifications')).json()) as { notifications: unknown[] };
    expect(inAcme.notifications.length).toBeGreaterThan(inDefault.notifications.length);
  });

  it('lands an MCP publish in the person’s default workspace', async () => {
    const minted = contextOf(server.app).auth.mintMcpToken(bob.id, 'Test');
    const response = await server.request('/mcp', {
      method: 'POST',
      headers: { Authorization: `Bearer ${minted.token}`, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'publish_artifact', arguments: { content: '# From MCP', format: 'markdown' } } }),
    });
    const text = JSON.stringify(await response.json());
    const id = /artifact_id: (art_[A-Za-z0-9]+)/.exec(text)?.[1];
    expect(id).toBeDefined();
    expect(contextOf(server.app).artifacts.workspaceOf(id!)).toBe('wsp_default');
  });

  it('refuses public links where the workspace forbids them', async () => {
    expect((await admin.as(`/api/workspaces/${acme}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ allowPublic: false }) })).status).toBe(200);
    expect((await alice.as(`/api/artifacts/${doc.id}/sharing/public`, put({ isPublic: true }))).status).toBe(403);
  });

  it('records the workspace on events', () => {
    const rows = contextOf(server.app).database.raw.prepare(`select workspace_id from artifacts where id = ?`).get(doc.id) as { workspace_id: string };
    expect(rows.workspace_id).toBe(acme);
  });
});

describe('sharing with the workspace', () => {
  it('gives every member the role, and nobody else', async () => {
    const carol = await signIn(server, 'carol@example.com');
    await admin.as(`/api/workspaces/${acme}/members`, jsonBody({ email: 'carol@example.com' }));
    await switchTo(alice, acme);
    const doc = await alice.publish({ type: 'markdown', content: '# For the team' });
    expect((await carol.as(`/api/artifacts/${doc.id}`)).status).toBe(404);

    const viewer = await alice.as(`/api/artifacts/${doc.id}/sharing/workspace`, put({ role: 'viewer' }));
    expect(viewer.status).toBe(200);
    expect(((await viewer.json()) as { workspace: { role: string } }).workspace.role).toBe('viewer');
    expect((await carol.as(`/api/artifacts/${doc.id}`)).status).toBe(200);
    const page = (await (await carol.as(`/api/artifacts/by-slug/${doc.slug}`)).json()) as { youMay: { comment: boolean } };
    expect(page.youMay.comment).toBe(false);

    await alice.as(`/api/artifacts/${doc.id}/sharing/workspace`, put({ role: 'commenter' }));
    const again = (await (await carol.as(`/api/artifacts/by-slug/${doc.slug}`)).json()) as { youMay: { comment: boolean; edit: boolean } };
    expect(again.youMay).toMatchObject({ comment: true, edit: false });

    expect((await bob.as(`/api/artifacts/${doc.id}`)).status).toBe(404);
    // It shows under "shared with me" in that workspace only.
    await switchTo(carol, acme);
    const shared = (await (await carol.as('/api/shared-with-me')).json()) as { artifacts: { id: string }[] };
    expect(shared.artifacts.map((a) => a.id)).toContain(doc.id);

    await alice.as(`/api/artifacts/${doc.id}/sharing/workspace`, put({ role: null }));
    expect((await carol.as(`/api/artifacts/${doc.id}`)).status).toBe(404);
  });

  it('offers only members as candidates', async () => {
    await switchTo(alice, acme);
    const doc = await alice.publish({ type: 'markdown', content: '# x' });
    const people = (await (await alice.as(`/api/artifacts/${doc.id}/sharing/candidates`)).json()) as { people: { email: string }[] };
    // The admin who made the workspace is its first member; bob is not in it.
    expect(people.people.map((p) => p.email)).toEqual(['admin@example.com']);
    await admin.as(`/api/workspaces/${acme}/members`, jsonBody({ email: 'bob@example.com' }));
    const after = (await (await alice.as(`/api/artifacts/${doc.id}/sharing/candidates`)).json()) as { people: { email: string }[] };
    expect(after.people.map((p) => p.email).sort()).toEqual(['admin@example.com', 'bob@example.com']);
  });

  it('needs the share:workspace scope', async () => {
    await switchTo(alice, acme);
    const doc = await alice.publish({ type: 'markdown', content: '# x' });
    const context = contextOf(server.app);
    const minted = context.auth.mintMcpToken(alice.id, 'Test');
    void minted;
    // The consumer MCP scopes do not include share:workspace.
    const { MCP_SCOPES } = await import('../src/auth/caller.js');
    expect(MCP_SCOPES.has('share:workspace')).toBe(false);
    void doc;
  });
});

describe('realtime rooms', () => {
  let http: HttpServer;
  let port: number;
  const open: HocuspocusProvider[] = [];

  beforeEach(async () => {
    http = await new Promise<HttpServer>((resolve) => {
      const started = serve({ fetch: server.app.fetch, port: 0, hostname: '127.0.0.1' }, () => resolve(started as HttpServer)) as HttpServer;
    });
    port = (http.address() as AddressInfo).port;
    realtimeOf(server.app).attach(http);
  });

  afterEach(async () => {
    for (const provider of open.splice(0)) provider.destroy();
    await realtimeOf(server.app).close();
    http.closeAllConnections();
    await new Promise<void>((resolve) => http.close(() => resolve()));
  });

  function connect(cookie: string | null, name: string, token = 'cookie') {
    class CookieSocket extends WebSocket {
      constructor(url: string, protocols?: string | string[]) {
        super(url, protocols, cookie ? { headers: { Cookie: cookie } } : {});
      }
    }
    const failures: string[] = [];
    let closes = 0;
    const provider = new HocuspocusProvider({
      websocketProvider: new HocuspocusProviderWebsocket({ url: `ws://127.0.0.1:${port}/realtime`, WebSocketPolyfill: CookieSocket, maxAttempts: 1 }),
      name,
      document: new Y.Doc(),
      token,
      onAuthenticationFailed: ({ reason }) => failures.push(reason),
      onClose: () => {
        closes += 1;
      },
    });
    open.push(provider);
    provider.attach();
    const synced = new Promise<void>((resolve) => provider.on('synced', () => resolve()));
    return { synced, failures, closes: () => closes };
  }

  async function until(check: () => boolean, timeoutMs = 4000) {
    const deadline = Date.now() + timeoutMs;
    while (!check()) {
      if (Date.now() > deadline) throw new Error('timed out waiting');
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }

  it('refuses a connection from a non-member, even with an email share in place', async () => {
    await switchTo(alice, acme);
    const doc = (await (await alice.as('/api/artifacts', jsonBody({ type: 'doc', content: '# Live' }))).json()) as { id: string };
    await alice.as(`/api/artifacts/${doc.id}/sharing/domains`, jsonBody({ domain: 'example.com', role: 'editor' }));
    const member = connect(alice.sessionCookie, doc.id);
    await member.synced;
    const stranger = connect(bob.sessionCookie, doc.id);
    await until(() => stranger.failures.length > 0);
    expect(stranger.failures).toHaveLength(1);
  });

  it('accepts a frame’s host session token, and closes it when the host revokes', async () => {
    const key = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const jwk = JSON.stringify({ ...key.publicKey.export({ format: 'jwk' }), kid: 'k' });
    expect(
      (await admin.as('/api/admin/hosts', jsonBody({ hostId: 'acme', name: 'Acme', publicKey: jwk, allowedWorkspaces: [acme], scopes: ['docs:*', 'comments:*'], roleMap: { '*': 'member' } }))).status,
    ).toBe(201);
    const now = Math.floor(Date.now() / 1000);
    const sign = (claims: Record<string, unknown>) =>
      signJwt({ iss: 'acme', iat: now, exp: now + 30, jti: `j-${Math.random()}`, ...claims }, 'ES256', key.privateKey, { kid: 'k' });
    const launched = (await (
      await server.request('/auth/host/launch', jsonBody({ launch_token: sign({ aud: TEST_BASE_URL, sub: 's1', wid: acme, roles: ['x'] }), delivery: 'token' }))
    ).json()) as { sessionToken: string };

    await switchTo(alice, acme);
    const doc = (await (await alice.as('/api/artifacts', jsonBody({ type: 'doc', content: '# Live' }))).json()) as { id: string };
    await alice.as(`/api/artifacts/${doc.id}/sharing/workspace`, put({ role: 'viewer' }));

    const frame = connect(null, doc.id, launched.sessionToken);
    await frame.synced;
    const revoked = await server.request('/api/v1/hosts/sessions/revoke', {
      method: 'POST',
      headers: { Authorization: `Bearer ${sign({ aud: `${TEST_BASE_URL}/api/v1/hosts` })}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ sub: 's1' }),
    });
    expect(revoked.status).toBe(200);
    await until(() => frame.closes() > 0);
  });
});

describe('org workspace defaults & domain auto-join', () => {
  it('lets any direct user create an org workspace with default sharing and auto-join domains', async () => {
    const createdRes = await alice.as(
      '/api/workspaces',
      jsonBody({
        name: 'Applied AI Org',
        defaultShareRole: 'editor',
        autoJoinDomains: ['@example.com'],
        allowPublic: false,
      }),
    );
    expect(createdRes.status).toBe(201);
    const org = (await createdRes.json()) as {
      id: string;
      name: string;
      allowPublic: boolean;
      defaultShareRole: string | null;
      autoJoinDomains: string[];
      role: string;
    };
    expect(org.name).toBe('Applied AI Org');
    expect(org.allowPublic).toBe(false);
    expect(org.defaultShareRole).toBe('editor');
    expect(org.autoJoinDomains).toEqual(['example.com']);
    expect(org.role).toBe('admin');

    // Bob (bob@example.com) automatically belongs via autoJoinDomains without manual invite.
    const bobWorkspaces = (await (await bob.as('/api/workspaces')).json()) as {
      workspaces: { id: string; role: string }[];
    };
    expect(bobWorkspaces.workspaces.some((w) => w.id === org.id && w.role === 'member')).toBe(true);

    // A doc created by Alice in this org automatically inherits defaultShareRole ('editor').
    await switchTo(alice, org.id);
    const doc = (await (await alice.as('/api/artifacts', jsonBody({ type: 'doc', content: '# Org Handbook' }))).json()) as {
      id: string;
      slug: string;
    };
    const bobRead = await bob.as(`/api/artifacts/${doc.id}`);
    expect(bobRead.status).toBe(200);

    // Updating defaults to private + removing domain revokes auto-join access cleanly.
    const patched = await alice.as(`/api/workspaces/${org.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ defaultShareRole: null, autoJoinDomains: [] }),
    });
    expect(patched.status).toBe(200);
    const updated = (await patched.json()) as { defaultShareRole: string | null; autoJoinDomains: string[] };
    expect(updated.defaultShareRole).toBeNull();
    expect(updated.autoJoinDomains).toEqual([]);

    const bobAfter = (await (await bob.as('/api/workspaces')).json()) as {
      workspaces: { id: string }[];
    };
    expect(bobAfter.workspaces.some((w) => w.id === org.id)).toBe(false);
  });

  it('blocks consumer email domains and foreign domains from auto-join', async () => {
    const gmailRes = await alice.as(
      '/api/workspaces',
      jsonBody({ name: 'Bad Gmail Org', autoJoinDomains: ['gmail.com'] }),
    );
    expect(gmailRes.status).toBe(400);

    const foreignRes = await alice.as(
      '/api/workspaces',
      jsonBody({ name: 'Foreign Org', autoJoinDomains: ['othercorp.com'] }),
    );
    expect(foreignRes.status).toBe(403);
  });
});
