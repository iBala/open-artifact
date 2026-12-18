import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createHmac } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { contextOf } from '../src/http/app.js';
import { openDatabase, type DatabaseHandle } from '../src/db/index.js';
import { artifactShares, artifacts, commentThreads, comments, users, webhookDeliveries } from '../src/db/schema.js';
import { EventBus, actorOf, type EventEnvelope, type EventType } from '../src/events/bus.js';
import { hostCaller, mcpCaller, sessionCaller } from '../src/auth/caller.js';
import {
  RETRY_WINDOW_MS,
  WebhookWorker,
  attachWebhookOutbox,
  backoffMs,
  signatureFor,
  type WebhookEndpointSource,
} from '../src/events/webhooks.js';
import { createTestServer, jsonBody, signIn, type TestServer } from './helpers/server.js';

/**
 * F7: changes emit events on an in-process bus; follow-ups subscribe; the
 * webhook outbox is written in the change's own transaction, and a worker
 * sends from it, signed, retrying with backoff for 24 hours.
 */

const NOW = '2026-01-01T00:00:00.000Z';

const oneEndpoint = (events: readonly EventType[] | '*' = '*'): WebhookEndpointSource => ({
  endpointsFor: () => [{ id: 'wh_1', url: 'https://hooks.example.com/oa', events }],
  secretFor: (id) => (id === 'wh_1' ? 'shh' : null),
});

describe('the bus', () => {
  let handle: DatabaseHandle;
  beforeEach(() => {
    handle = openDatabase({ path: ':memory:' });
  });
  afterEach(() => handle.close());

  it('runs immediate subscribers in order, and one failing does not stop the rest', () => {
    const bus = new EventBus(handle.db);
    const seen: string[] = [];
    bus.on('share.changed', () => seen.push('first'));
    bus.on('share.changed', () => {
      throw new Error('boom');
    });
    bus.on('*', (event) => seen.push(`any:${event.type}`));
    const event = bus.emit('share.changed', { artifactId: 'art_1', change: 'public' });
    expect(seen).toEqual(['first', 'any:share.changed']);
    expect(event.id).toMatch(/^evt_/);
    expect(event.workspaceId).toBeNull();
  });

  it('rolls the change back when a durable subscriber fails inside its transaction', () => {
    const bus = new EventBus(handle.db);
    bus.onDurable('artifact.created', () => {
      throw new Error('outbox unavailable');
    });
    expect(() =>
      handle.db.transaction((tx) => {
        tx.insert(users).values({ id: 'usr_1', email: 'a@example.com', emailVerified: 1, createdAt: NOW, updatedAt: NOW }).run();
        bus.record(tx, 'artifact.created', { artifactId: 'art_1', type: 'doc', ownerId: 'usr_1' });
      }),
    ).toThrow('outbox unavailable');
    expect(handle.db.select().from(users).all()).toHaveLength(0);
  });

  it('can be unsubscribed', () => {
    const bus = new EventBus(handle.db);
    let count = 0;
    const off = bus.on('data.refreshed', () => (count += 1));
    bus.emit('data.refreshed', { artifactId: 'a', datasetId: 'd:x', version: 1 });
    off();
    bus.emit('data.refreshed', { artifactId: 'a', datasetId: 'd:x', version: 2 });
    expect(count).toBe(1);
  });
});

describe('the outbox', () => {
  let server: TestServer;

  afterEach(async () => {
    await contextOf(server.app).realtime.close();
    server.close();
  });

  it('writes a delivery with the change, for each endpoint that wants the event', async () => {
    server = createTestServer({ SIGNUP_MODE: 'open' }, { webhookEndpoints: oneEndpoint(['artifact.created', 'artifact.deleted']) });
    const owner = await signIn(server, 'owner@example.com');
    const page = await owner.publish({ type: 'markdown', content: '# Hello' });
    await owner.as(`/api/artifacts/${page.id}?confirm=true`, { method: 'DELETE' });
    const rows = server.database.db.select().from(webhookDeliveries).all();
    expect(rows.map((row) => row.eventType)).toEqual(['artifact.created', 'artifact.deleted']);
    expect(rows[0]).toMatchObject({ endpointId: 'wh_1', status: 'pending', attempts: 0, url: 'https://hooks.example.com/oa' });
    expect(JSON.parse(rows[0]!.payload)).toMatchObject({ type: 'artifact.created', data: { artifactId: page.id, type: 'markdown' } });
  });

  it('writes nothing when no webhooks are configured', async () => {
    server = createTestServer({ SIGNUP_MODE: 'open' });
    const owner = await signIn(server, 'owner@example.com');
    await owner.publish({ type: 'markdown', content: '# Hello' });
    expect(server.database.db.select().from(webhookDeliveries).all()).toHaveLength(0);
  });

  it('leaves out the snapshots a live doc writes as people type, and keeps versioned changes', async () => {
    server = createTestServer({ SIGNUP_MODE: 'open' }, { webhookEndpoints: oneEndpoint(['artifact.updated']) });
    const owner = await signIn(server, 'owner@example.com');
    const created = await owner.as('/api/artifacts', jsonBody({ type: 'doc', content: '# Plan' }));
    const { id } = (await created.json()) as { id: string };
    const ctx = contextOf(server.app);
    ctx.artifacts.writeSnapshot(id, '# Plan\n\nTyping…', { version: false });
    expect(server.database.db.select().from(webhookDeliveries).all()).toHaveLength(0);
    ctx.artifacts.writeSnapshot(id, '# Plan\n\nTyped.', { version: true, reason: 'idle' });
    expect(server.database.db.select().from(webhookDeliveries).all()).toHaveLength(1);
  });
});

describe('the subscribers', () => {
  let server: TestServer;
  afterEach(async () => {
    await contextOf(server.app).realtime.close();
    server.close();
  });

  it('tells a person in the app when a doc is shared with them, from the event', async () => {
    server = createTestServer({ SIGNUP_MODE: 'open' });
    const owner = await signIn(server, 'owner@example.com');
    const reader = await signIn(server, 'reader@example.com');
    const page = await owner.publish({ type: 'markdown', content: '# Hello' });
    const seen: EventEnvelope[] = [];
    contextOf(server.app).events.on('share.changed', (event) => seen.push(event));
    await owner.as(`/api/artifacts/${page.id}/sharing/people`, jsonBody({ email: 'reader@example.com' }));
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ data: { change: 'person', person: { email: 'reader@example.com', isNew: true } }, actor: { userId: owner.id } });
    const notes = (await (await reader.as('/api/notifications')).json()) as { notifications: unknown[] };
    expect(notes.notifications).toHaveLength(1);
  });

  it('announces a public link and a removed share', async () => {
    server = createTestServer({ SIGNUP_MODE: 'open' });
    const owner = await signIn(server, 'owner@example.com');
    const page = await owner.publish({ type: 'markdown', content: '# Hello' });
    const changes: string[] = [];
    contextOf(server.app).events.on('share.changed', (event) => changes.push(event.data.change));
    await owner.as(`/api/artifacts/${page.id}/sharing/public`, { ...jsonBody({ isPublic: true }), method: 'PUT' });
    await owner.as(`/api/artifacts/${page.id}/sharing/people`, jsonBody({ email: 'x@example.com' }));
    await owner.as(`/api/artifacts/${page.id}/sharing/people/x@example.com`, { method: 'DELETE' });
    expect(changes).toEqual(['public', 'person', 'removed']);
  });
});

describe('events recorded with their change', () => {
  let server: TestServer | undefined;
  afterEach(async () => {
    if (!server) return;
    await contextOf(server.app).realtime.close();
    server.close();
    server = undefined;
  });

  it('records several events with a change that opens its own transaction, or none of them', () => {
    const handle = openDatabase({ path: ':memory:' });
    try {
      const bus = new EventBus(handle.db);
      const seen: string[] = [];
      bus.on('*', (event) => seen.push(event.type));
      const insertUser = (id: string) =>
        handle.db.transaction((tx) => {
          tx.insert(users).values({ id, email: `${id}@example.com`, emailVerified: 1, createdAt: NOW, updatedAt: NOW }).run();
        });
      const committed = bus.atomically((record) => {
        insertUser('usr_1');
        record('share.changed', { artifactId: 'a', change: 'public' });
        record('data.refreshed', { artifactId: 'a', datasetId: 'd:x', version: 1 });
        return 'done';
      });
      expect(committed.result).toBe('done');
      expect(seen).toEqual([]); // not until dispatched
      committed.dispatch();
      expect(seen).toEqual(['share.changed', 'data.refreshed']);

      bus.onDurable('share.changed', () => {
        throw new Error('outbox unavailable');
      });
      expect(() =>
        bus.atomically((record) => {
          insertUser('usr_2');
          record('share.changed', { artifactId: 'a', change: 'public' });
        }),
      ).toThrow('outbox unavailable');
      expect(handle.db.select().from(users).all().map((u) => u.id)).toEqual(['usr_1']);
    } finally {
      handle.close();
    }
  });

  it('writes a comment and its webhook delivery together, or neither', async () => {
    server = createTestServer({ SIGNUP_MODE: 'open' }, { webhookEndpoints: oneEndpoint(['comment.created']) });
    const owner = await signIn(server, 'owner@example.com');
    const page = await owner.publish({ type: 'markdown', content: '# Hello' });
    const ok = await owner.as(`/api/artifacts/${page.id}/comments`, jsonBody({ body: 'First' }));
    expect(ok.status).toBe(201);
    const thread = (await ok.json()) as { id: string };
    expect(server.database.db.select().from(webhookDeliveries).all().map((row) => row.eventType)).toEqual(['comment.created']);

    contextOf(server.app).events.onDurable('comment.created', () => {
      throw new Error('outbox unavailable');
    });
    const before = server.database.db.select().from(comments).all().length;
    expect((await owner.as(`/api/artifacts/${page.id}/comments`, jsonBody({ body: 'Second' }))).status).toBe(500);
    expect((await owner.as(`/api/comments/threads/${thread.id}/replies`, jsonBody({ body: 'Reply' }))).status).toBe(500);
    expect(server.database.db.select().from(comments).all()).toHaveLength(before);
    expect(server.database.db.select().from(commentThreads).all()).toHaveLength(1);
  });

  it('writes a share and its webhook delivery together, or neither', async () => {
    server = createTestServer({ SIGNUP_MODE: 'open' }, { webhookEndpoints: oneEndpoint(['share.changed']) });
    const owner = await signIn(server, 'owner@example.com');
    const page = await owner.publish({ type: 'markdown', content: '# Hello' });
    await owner.as(`/api/artifacts/${page.id}/sharing/people`, jsonBody({ email: 'r@example.com' }));
    expect(server.database.db.select().from(webhookDeliveries).all()).toHaveLength(1);

    contextOf(server.app).events.onDurable('share.changed', () => {
      throw new Error('outbox unavailable');
    });
    expect((await owner.as(`/api/artifacts/${page.id}/sharing/public`, { ...jsonBody({ isPublic: true }), method: 'PUT' })).status).toBe(500);
    expect((await owner.as(`/api/artifacts/${page.id}/sharing/people`, jsonBody({ email: 's@example.com' }))).status).toBe(500);
    expect(server.database.db.select().from(artifacts).where(eq(artifacts.id, page.id)).get()!.isPublic).toBe(0);
    expect(server.database.db.select().from(artifactShares).all().map((share) => share.email)).toEqual(['r@example.com']);
  });

  it('names the real actor: the person, how they acted, and the agent connection or host', async () => {
    server = createTestServer({ SIGNUP_MODE: 'open' }, { webhookEndpoints: oneEndpoint(['artifact.created', 'comment.created']) });
    const owner = await signIn(server, 'owner@example.com');
    const user = contextOf(server.app).auth.findUserById(owner.id)!;
    expect(actorOf(sessionCaller(user))).toEqual({ userId: owner.id, via: 'session' });
    expect(actorOf(mcpCaller(user, { id: 'mcp_1', label: 'Claude' }))).toEqual({ userId: owner.id, via: 'mcp', connectionId: 'mcp_1' });
    const host = hostCaller(user, { hostId: 'hst_1', workspace: { id: 'wsp_default' }, hostScopes: [] });
    expect(actorOf(host)).toMatchObject({ userId: owner.id, via: 'host', hostId: 'hst_1' });

    // Over MCP: the artifact and the reply both name the connection.
    const token = ((await (await owner.as('/api/auth/mcp-tokens', jsonBody({ label: 'Claude Code' }))).json()) as { token: string }).token;
    const call = async (name: string, args: Record<string, unknown>) => {
      const response = await server.request('/mcp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
      });
      return ((await response.json()) as { result: { content: { text: string }[] } }).result.content.map((part) => part.text).join('\n');
    };
    const seen: EventEnvelope[] = [];
    contextOf(server.app).events.on('*', (event) => seen.push(event));
    await call('create_doc', { markdown: '# From the agent' });
    const created = seen.find((event) => event.type === 'artifact.created')!;
    expect(created.actor).toMatchObject({ userId: owner.id, via: 'mcp' });
    expect(created.actor.connectionId).toMatch(/.+/);
    const payload = JSON.parse(server.database.db.select().from(webhookDeliveries).all()[0]!.payload) as { actor: Record<string, unknown> };
    expect(payload.actor).toEqual({ userId: owner.id, via: 'mcp', connectionId: created.actor.connectionId });
  });
});

describe('the worker', () => {
  let handle: DatabaseHandle;
  let bus: EventBus;
  let clock: number;
  let sent: { url: string; headers: Record<string, string>; body: string }[];
  let answer: number | Error;

  const fakeFetch = (async (url: string, init: RequestInit) => {
    sent.push({ url, headers: init.headers as Record<string, string>, body: String(init.body) });
    if (answer instanceof Error) throw answer;
    return new Response(null, { status: answer });
  }) as unknown as typeof fetch;

  function worker(source = oneEndpoint()) {
    return new WebhookWorker({ db: handle.db, source, fetch: fakeFetch, now: () => clock });
  }

  beforeEach(() => {
    handle = openDatabase({ path: ':memory:' });
    handle.db.insert(users).values({ id: 'usr_1', email: 'a@example.com', emailVerified: 1, createdAt: NOW, updatedAt: NOW }).run();
    handle.db
      .insert(artifacts)
      .values({
        id: 'art_1',
        slug: 'slug_art_1_000000000000000',
        ownerId: 'usr_1',
        type: 'doc',
        title: 'T',
        titleIsExplicit: 0,
        content: '',
        currentVersion: 1,
        isPublic: 0,
        createdAt: NOW,
        updatedAt: NOW,
      })
      .run();
    bus = new EventBus(handle.db);
    attachWebhookOutbox(bus, oneEndpoint());
    clock = Date.now() + 1000;
    sent = [];
    answer = 200;
  });
  afterEach(() => handle.close());

  const row = () => handle.db.select().from(webhookDeliveries).all()[0]!;

  it('sends a signed delivery with the event id, and marks it delivered', async () => {
    const event = bus.emit('comment.created', { artifactId: 'art_1', threadId: 't', commentId: 'c', body: 'hi', isReply: false });
    expect(await worker().runOnce()).toEqual({ delivered: 1, retrying: 0, failed: 0 });
    const [delivery] = sent;
    expect(delivery!.headers['x-oa-event-id']).toBe(event.id);
    expect(delivery!.headers['x-oa-event']).toBe('comment.created');
    const timestamp = Math.floor(clock / 1000);
    const expected = createHmac('sha256', 'shh').update(`${timestamp}.${delivery!.body}`).digest('hex');
    expect(delivery!.headers['x-oa-signature']).toBe(`t=${timestamp},v1=${expected}`);
    expect(signatureFor('shh', timestamp, delivery!.body)).toBe(delivery!.headers['x-oa-signature']);
    expect(row()).toMatchObject({ status: 'delivered', attempts: 1, lastStatus: 200 });
    expect(await worker().runOnce()).toEqual({ delivered: 0, retrying: 0, failed: 0 });
  });

  it('retries a failure with backoff, keeping the same event id', async () => {
    bus.emit('share.changed', { artifactId: 'art_1', change: 'public' });
    answer = 500;
    expect((await worker().runOnce()).retrying).toBe(1);
    expect(row()).toMatchObject({ status: 'pending', attempts: 1, lastStatus: 500 });
    expect(Date.parse(row().nextAttemptAt)).toBe(clock + backoffMs(1));

    // Not due yet: nothing is sent.
    expect((await worker().runOnce()).retrying).toBe(0);
    expect(sent).toHaveLength(1);

    clock += backoffMs(1);
    answer = new Error('connection refused');
    expect((await worker().runOnce()).retrying).toBe(1);
    expect(row()).toMatchObject({ attempts: 2, lastError: 'connection refused' });
    expect(sent[0]!.headers['x-oa-event-id']).toBe(sent[1]!.headers['x-oa-event-id']);

    clock += backoffMs(2);
    answer = 204;
    expect((await worker().runOnce()).delivered).toBe(1);
  });

  it('gives up after 24 hours', async () => {
    bus.emit('share.changed', { artifactId: 'art_1', change: 'public' });
    answer = 503;
    clock = Date.parse(row().createdAt) + RETRY_WINDOW_MS;
    handle.db.update(webhookDeliveries).set({ nextAttemptAt: new Date(clock).toISOString() }).where(eq(webhookDeliveries.id, row().id)).run();
    expect((await worker().runOnce()).failed).toBe(1);
    expect(row().status).toBe('failed');
  });

  it('fails a delivery whose endpoint was removed', async () => {
    bus.emit('share.changed', { artifactId: 'art_1', change: 'public' });
    const gone: WebhookEndpointSource = { endpointsFor: () => [], secretFor: () => null };
    expect((await worker(gone).runOnce()).failed).toBe(1);
    expect(sent).toHaveLength(0);
  });

  it('backs off exponentially up to an hour', () => {
    expect(backoffMs(1)).toBe(30_000);
    expect(backoffMs(2)).toBe(60_000);
    expect(backoffMs(20)).toBe(60 * 60 * 1000);
  });
});
