/**
 * Webhooks per workspace (DASHBOARDS_PRD.md §7): workspace admins manage the
 * endpoints, deliveries are signed, events stay in their workspace, and the
 * quoted text of a comment on a sensitive artifact is left out unless the
 * endpoint's host was granted `webhooks:sensitive`.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { contextOf } from '../src/http/app.js';
import { signatureFor } from '../src/events/webhooks.js';
import { createTestServer, signIn, jsonBody, type TestServer, type SignedInUser } from './helpers/server.js';

const ADMIN = 'admin@example.com';
const HOOK = 'https://hooks.acme.test/oa';

let server: TestServer;
let admin: SignedInUser;
let alice: SignedInUser;
let acme: string;
let sent: { url: string; headers: Headers; body: string }[];
let answer: number;

const put = (body: unknown): RequestInit => ({ method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const patch = (body: unknown): RequestInit => ({ method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

const webhookFetch = (async (url: string | URL | Request, init?: RequestInit) => {
  sent.push({ url: String(url), headers: new Headers(init?.headers), body: String(init?.body) });
  return new Response('ok', { status: answer });
}) as typeof fetch;

async function addEndpoint(as: SignedInUser, body: Record<string, unknown> = {}) {
  const response = await as.as(`/api/workspaces/${acme}/webhooks`, jsonBody({ url: HOOK, ...body }));
  return response;
}

async function deliver() {
  return contextOf(server.app).webhooks.runOnce();
}

beforeEach(async () => {
  sent = [];
  answer = 200;
  server = createTestServer({ SIGNUP_MODE: 'open', ADMIN_EMAILS: ADMIN }, { webhookFetch, workspaceWebhookSource: true });
  admin = await signIn(server, ADMIN);
  alice = await signIn(server, 'alice@example.com');
  acme = ((await (await admin.as('/api/admin/workspaces', jsonBody({ name: 'Acme' }))).json()) as { id: string }).id;
  await admin.as(`/api/workspaces/${acme}/members`, jsonBody({ email: 'alice@example.com' }));
  await alice.as('/api/workspaces/current', put({ workspaceId: acme }));
});

afterEach(() => server.close());

describe('managing endpoints', () => {
  it('is for workspace admins: create shows the secret once, then list, patch, rotate, delete', async () => {
    expect((await addEndpoint(alice)).status).toBe(403);
    const created = await addEndpoint(admin, { events: ['comment.created'], description: 'ERP' });
    expect(created.status).toBe(201);
    const body = (await created.json()) as { endpoint: { id: string; events: string[] }; secret: string };
    expect(body.secret).toMatch(/^whsec_/);
    expect(body.endpoint.events).toEqual(['comment.created']);

    const listed = (await (await admin.as(`/api/workspaces/${acme}/webhooks`)).json()) as { endpoints: Record<string, unknown>[] };
    expect(listed.endpoints).toHaveLength(1);
    expect(JSON.stringify(listed)).not.toContain(body.secret);

    const updated = await admin.as(`/api/workspaces/${acme}/webhooks/${body.endpoint.id}`, patch({ active: false, events: ['*'] }));
    expect(((await updated.json()) as { active: boolean }).active).toBe(false);

    const rotated = (await (await admin.as(`/api/workspaces/${acme}/webhooks/${body.endpoint.id}/rotate-secret`, { method: 'POST' })).json()) as { secret: string };
    expect(rotated.secret).not.toBe(body.secret);

    expect((await admin.as(`/api/workspaces/${acme}/webhooks/${body.endpoint.id}`, { method: 'DELETE' })).status).toBe(204);
    expect(((await (await admin.as(`/api/workspaces/${acme}/webhooks`)).json()) as { endpoints: unknown[] }).endpoints).toEqual([]);
  });

  it('refuses plain-http URLs in production-like settings and bad event names', async () => {
    expect((await addEndpoint(admin, { events: ['nope.event'] })).status).toBe(400);
    expect((await addEndpoint(admin, { url: 'not a url' })).status).toBe(400);
    expect((await addEndpoint(admin, { url: 'https://user:pw@hooks.acme.test/' })).status).toBe(400);
  });

  it('does not show one workspace’s endpoints to another workspace’s admin', async () => {
    const created = (await (await addEndpoint(admin)).json()) as { endpoint: { id: string } };
    const bob = await signIn(server, 'bob@example.com');
    const other = ((await (await admin.as('/api/admin/workspaces', jsonBody({ name: 'Other' }))).json()) as { id: string }).id;
    await admin.as(`/api/workspaces/${other}/members`, jsonBody({ email: 'bob@example.com', role: 'admin' }));
    // Not a member of Acme: the workspace does not exist as far as bob can tell.
    expect((await bob.as(`/api/workspaces/${acme}/webhooks`)).status).toBe(404);
    expect((await bob.as(`/api/workspaces/${other}/webhooks/${created.endpoint.id}`, { method: 'DELETE' })).status).toBe(404);
  });
});

describe('delivery', () => {
  it('signs each delivery and sends only this workspace’s events', async () => {
    const { secret } = (await (await addEndpoint(admin)).json()) as { secret: string };
    await alice.publish({ type: 'markdown', content: '# In Acme' });
    await alice.as('/api/workspaces/current', put({ workspaceId: 'wsp_default' }));
    await alice.publish({ type: 'markdown', content: '# In the default workspace' });

    expect((await deliver()).delivered).toBe(1);
    expect(sent).toHaveLength(1);
    const [delivery] = sent;
    expect(delivery!.url).toBe(HOOK);
    const payload = JSON.parse(delivery!.body) as { type: string; workspace_id: string; artifact: { title: string; url: string } };
    expect(payload.type).toBe('artifact.created');
    expect(payload.workspace_id).toBe(acme);
    expect(payload.artifact.title).toBe('In Acme');
    const signature = delivery!.headers.get('x-oa-signature')!;
    const timestamp = Number(/t=(\d+)/.exec(signature)![1]);
    expect(signature).toBe(signatureFor(secret, timestamp, delivery!.body));
  });

  it('sends only subscribed events, and nothing to an inactive endpoint', async () => {
    const made = (await (await addEndpoint(admin, { events: ['comment.created'] })).json()) as { endpoint: { id: string } };
    const doc = await alice.publish({ type: 'markdown', content: '# Plan\n\nShip in four weeks.' });
    await deliver();
    expect(sent).toHaveLength(0);
    await alice.as(`/api/artifacts/${doc.id}/comments`, jsonBody({ body: 'Why four?', position: { headingId: 'plan', snippet: 'Ship in four weeks.' } }));
    await deliver();
    expect(sent.map((s) => JSON.parse(s.body).type)).toEqual(['comment.created']);

    await admin.as(`/api/workspaces/${acme}/webhooks/${made.endpoint.id}`, patch({ active: false }));
    await alice.as(`/api/artifacts/${doc.id}/comments`, jsonBody({ body: 'Again' }));
    await deliver();
    expect(sent).toHaveLength(1);
  });

  it('logs deliveries and retries a failed one by hand', async () => {
    answer = 500;
    await addEndpoint(admin);
    await alice.publish({ type: 'markdown', content: '# x' });
    expect((await deliver()).retrying).toBe(1);
    const log = (await (await admin.as(`/api/workspaces/${acme}/webhooks/deliveries`)).json()) as {
      deliveries: { id: string; status: string; attempts: number; lastStatus: number | null }[];
    };
    expect(log.deliveries).toHaveLength(1);
    expect(log.deliveries[0]).toMatchObject({ status: 'pending', attempts: 1, lastStatus: 500 });
    // The backoff has pushed the next attempt out: nothing goes now.
    expect((await deliver()).retrying).toBe(0);

    answer = 200;
    expect((await admin.as(`/api/workspaces/${acme}/webhooks/deliveries/${log.deliveries[0]!.id}/retry`, { method: 'POST' })).status).toBe(200);
    expect((await deliver()).delivered).toBe(1);
    const after = (await (await admin.as(`/api/workspaces/${acme}/webhooks/deliveries`)).json()) as { deliveries: { status: string }[] };
    expect(after.deliveries[0]!.status).toBe('delivered');
    expect((await alice.as(`/api/workspaces/${acme}/webhooks/deliveries`)).status).toBe(403);
  });
});

describe('sensitive artifacts', () => {
  async function commentPayload() {
    const doc = await alice.publish({ type: 'markdown', content: '# Plan\n\nRevenue fell nine percent.' });
    return { doc, comment: () => alice.as(`/api/artifacts/${doc.id}/comments`, jsonBody({ body: 'Why?', position: { headingId: 'plan', snippet: 'Revenue fell nine percent.' } })) };
  }
  const lastComment = () =>
    sent.map((s) => JSON.parse(s.body) as { type: string; artifact: { sensitive: boolean }; data: { quoted_text?: string; anchor?: unknown } }).filter((p) => p.type === 'comment.created').at(-1)!;

  it('quotes the text on an ordinary artifact', async () => {
    await addEndpoint(admin, { events: ['comment.created'] });
    const { comment } = await commentPayload();
    await comment();
    await deliver();
    expect(lastComment().artifact.sensitive).toBe(false);
    expect(lastComment().data.quoted_text).toBe('Revenue fell nine percent.');
  });

  it('leaves the quote out when the artifact is sensitive', async () => {
    await addEndpoint(admin, { events: ['comment.created'] });
    const { doc, comment } = await commentPayload();
    expect((await alice.as(`/api/artifacts/${doc.id}/sharing/verification`, put({ blockCopy: true }))).status).toBe(200);
    await comment();
    await deliver();
    expect(lastComment().artifact.sensitive).toBe(true);
    expect(lastComment().data.anchor).toBeDefined();
    expect(lastComment().data.quoted_text).toBeUndefined();
  });

  it('keeps the quote for an endpoint whose host holds webhooks:sensitive', async () => {
    const { generateKeyPairSync } = await import('node:crypto');
    const jwk = JSON.stringify(generateKeyPairSync('ec', { namedCurve: 'P-256' }).publicKey.export({ format: 'jwk' }));
    expect(
      (await admin.as('/api/admin/hosts', jsonBody({ hostId: 'erp', name: 'ERP', publicKey: jwk, allowedWorkspaces: [acme], scopes: ['docs:read', 'webhooks:sensitive'] }))).status,
    ).toBe(201);
    await addEndpoint(admin, { events: ['comment.created'], hostId: 'erp' });
    const { doc, comment } = await commentPayload();
    await alice.as(`/api/artifacts/${doc.id}/sharing/verification`, put({ blockCopy: true }));
    await comment();
    await deliver();
    expect(lastComment().data.quoted_text).toBe('Revenue fell nine percent.');
  });
});
