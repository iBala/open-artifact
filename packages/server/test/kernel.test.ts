import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { blockIdsOf, docNodeFromJSON, docToMarkdown, listSuggestions, type JSONContent } from '@open-artifact/doc';
import { contextOf } from '../src/http/app.js';
import { mcpCaller, sessionCaller, tokenCaller, type Caller } from '../src/auth/caller.js';
import { ApiError } from '../src/errors.js';
import type { EventEnvelope } from '../src/events/bus.js';
import { createTestServer, jsonBody, signIn, type TestServer, type SignedInUser } from './helpers/server.js';

/**
 * F2: one pipeline for every typed artifact's operations. applyBatch does the
 * access check (narrowed by scopes), the page lock, the mode rules, shape
 * validation, idempotency, the revision check, the apply inside the realtime
 * transaction, the version record and events, once for every type.
 */

let server: TestServer;
let owner: SignedInUser;
let ownerCaller: Caller;

beforeEach(async () => {
  server = createTestServer({ SIGNUP_MODE: 'open' });
  owner = await signIn(server, 'owner@example.com');
  ownerCaller = sessionCaller(contextOf(server.app).auth.findUserById(owner.id)!);
});

afterEach(async () => {
  await contextOf(server.app).realtime.close();
  server.close();
});

const ctx = () => contextOf(server.app);
const live = (id: string) => ctx().realtime.readDoc(id);

async function createDoc(): Promise<string> {
  const response = await owner.as('/api/artifacts', jsonBody({ type: 'doc', content: '# Plan\n\nThe goal is to ship.\n\nRisks are low.' }));
  expect(response.status).toBe(201);
  const { id } = (await response.json()) as { id: string };
  live(id); // pins block ids
  return id;
}

async function refused(promise: Promise<unknown>): Promise<ApiError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof ApiError) return error;
    throw error;
  }
  throw new Error('expected the batch to be refused');
}

describe('applying a batch', () => {
  it('applies directly for a person who may edit, and records a version credited to them', async () => {
    const id = await createDoc();
    const [, goal] = blockIdsOf(live(id));
    const before = ctx().artifacts.get(id).version;
    const result = await ctx().kernel.applyBatch(id, ownerCaller, [{ op: 'delete', id: goal }], { mode: 'direct' });
    expect(result).toMatchObject({ ok: true, applied: 1, mode: 'direct', dryRun: false, replayed: false });
    expect(blockIdsOf(live(id))).not.toContain(goal);
    expect(ctx().artifacts.get(id).version).toBe(before + 1);
    expect(ctx().versions.list(id)[0]).toMatchObject({ reason: 'saved', author: { id: owner.id } });
  });

  it('suggests by default', async () => {
    const id = await createDoc();
    const [, goal] = blockIdsOf(live(id));
    const result = await ctx().kernel.applyBatch(id, ownerCaller, [{ op: 'delete', id: goal }]);
    expect(result.mode).toBe('suggest');
    expect(result.suggestionIds.length).toBeGreaterThan(0);
    expect(blockIdsOf(live(id))).toContain(goal);
  });

  it('refuses a bad op with each problem named, and changes nothing', async () => {
    const id = await createDoc();
    const before = docToMarkdown(live(id));
    const error = await refused(ctx().kernel.applyBatch(id, ownerCaller, [{ op: 'explode' }], { mode: 'direct' }));
    expect(error.code).toBe('validation_failed');
    expect(error.details?.errors).toEqual([expect.objectContaining({ index: 0, rule: 'invalid_op' })]);
    expect(docToMarkdown(live(id))).toBe(before);
  });

  it('refuses a stale base_revision as a conflict', async () => {
    const id = await createDoc();
    const error = await refused(
      ctx().kernel.applyBatch(id, ownerCaller, [{ op: 'insert', markdown: 'Hi' }], { mode: 'direct', base_revision: 'stale' }),
    );
    expect(error.code).toBe('version_conflict');
  });

  it('refuses a thread on another artifact', async () => {
    const id = await createDoc();
    const other = await createDoc();
    const thread = ctx().comments.startThread({
      artifact: ctx().artifacts.get(other),
      author: ownerCaller.user!,
      body: 'About this',
    });
    const error = await refused(
      ctx().kernel.applyBatch(id, ownerCaller, [{ op: 'insert', markdown: 'Hi' }], { thread_id: thread.id }),
    );
    expect(error.message).toContain('different doc');
  });

  it('refuses a type that is not edited by ops', async () => {
    const page = await owner.publish({ type: 'html', content: '<h1>Hi</h1>' });
    const error = await refused(ctx().kernel.applyBatch(page.id, ownerCaller, []));
    expect(error.code).toBe('unsupported_type');
  });

  it('refuses a locked page', async () => {
    const id = await createDoc();
    const locked = await owner.as(`/api/artifacts/${id}/page`, { ...jsonBody({ settings: { locked: true } }), method: 'PATCH' });
    expect(locked.status).toBe(200);
    const error = await refused(ctx().kernel.applyBatch(id, ownerCaller, [{ op: 'insert', markdown: 'Hi' }]));
    expect(error.message).toContain('locked');
  });
});

describe('who may do what', () => {
  it('tells somebody who cannot see it that it does not exist', async () => {
    const id = await createDoc();
    const stranger = await signIn(server, 'stranger@example.com');
    const caller = sessionCaller(ctx().auth.findUserById(stranger.id)!);
    expect((await refused(ctx().kernel.applyBatch(id, caller, []))).code).toBe('not_found');
  });

  it('lets an agent apply directly only when the owner allows it', async () => {
    const id = await createDoc();
    const [, goal] = blockIdsOf(live(id));
    const agent = tokenCaller(ownerCaller.user!);
    const error = await refused(ctx().kernel.applyBatch(id, agent, [{ op: 'delete', id: goal }], { mode: 'direct' }));
    expect(error.message).toContain('suggest changes only');
    ctx().readers.setAiEditMode(id, 'direct');
    expect((await ctx().kernel.applyBatch(id, agent, [{ op: 'delete', id: goal }], { mode: 'direct' })).applied).toBe(1);
  });

  it('credits an MCP connection as an agent by its label', async () => {
    const id = await createDoc();
    const [, goal] = blockIdsOf(live(id));
    const caller = mcpCaller(ownerCaller.user!, { id: 'mcp_x', label: 'Claude Code' });
    expect(ctx().kernel.authorOf(caller)).toEqual({ id: 'mcp_x', kind: 'agent', name: 'Claude Code' });
    const result = await ctx().kernel.applyBatch(id, caller, [{ op: 'delete', id: goal }]);
    expect(result.suggestionIds.length).toBeGreaterThan(0);
  });

  it('credits a batch to the AI when the server asks it to, still checking the caller', async () => {
    const id = await createDoc();
    const [, goal] = blockIdsOf(live(id));
    const ai = { id: 'ai', kind: 'ai' as const, name: 'AI' };
    const result = await ctx().kernel.applyBatch(id, ownerCaller, [{ op: 'delete', id: goal }], { author: ai });
    expect(result.suggestionIds.length).toBeGreaterThan(0);
    const suggestions = listSuggestions(docNodeFromJSON(live(id) as JSONContent));
    expect(suggestions.length).toBeGreaterThan(0);
    expect(suggestions.every((s) => s.authorKind === 'ai')).toBe(true);
    expect(ctx().versions.list(id)[0]).toMatchObject({ reason: 'ai' });

    // The override changes the credit, never the access check.
    const stranger = await signIn(server, 'stranger2@example.com');
    const strangerCaller = sessionCaller(ctx().auth.findUserById(stranger.id)!);
    expect((await refused(ctx().kernel.applyBatch(id, strangerCaller, [{ op: 'delete', id: goal }], { author: ai }))).code).toBe('not_found');
    const readOnly: Caller = { ...ownerCaller, scopes: new Set(['artifacts:read']) };
    expect((await refused(ctx().kernel.applyBatch(id, readOnly, [{ op: 'delete', id: goal }], { author: ai }))).code).toBe('forbidden');
  });

  it('narrows by scope: a credential that may only read cannot change anything', async () => {
    const id = await createDoc();
    const readOnly: Caller = { ...ownerCaller, scopes: new Set(['artifacts:read']) };
    const error = await refused(ctx().kernel.applyBatch(id, readOnly, [{ op: 'insert', markdown: 'Hi' }]));
    expect(error.code).toBe('forbidden');
  });
});

describe('dry runs and idempotency', () => {
  it('checks a dry run without changing anything', async () => {
    const id = await createDoc();
    const before = docToMarkdown(live(id));
    const version = ctx().artifacts.get(id).version;
    const result = await ctx().kernel.applyBatch(id, ownerCaller, [{ op: 'insert', markdown: 'New line.' }], {
      mode: 'direct',
      dry_run: true,
    });
    expect(result).toMatchObject({ ok: true, applied: 1, dryRun: true });
    expect(result.summary).toContain('Dry run');
    expect(docToMarkdown(live(id))).toBe(before);
    expect(ctx().artifacts.get(id).version).toBe(version);
  });

  it('a dry run still reports what is wrong', async () => {
    const id = await createDoc();
    const error = await refused(
      ctx().kernel.applyBatch(id, ownerCaller, [{ op: 'delete', id: 'zzzz9999' }], { mode: 'direct', dry_run: true }),
    );
    expect(error.code).toBe('validation_failed');
  });

  it('applies a batch once however often it is sent with the same key', async () => {
    const id = await createDoc();
    const ops = [{ op: 'insert', markdown: 'Once only.' }];
    const first = await ctx().kernel.applyBatch(id, ownerCaller, ops, { mode: 'direct', idempotency_key: 'k1' });
    const again = await ctx().kernel.applyBatch(id, ownerCaller, ops, { mode: 'direct', idempotency_key: 'k1' });
    expect(again).toEqual({ ...first, replayed: true });
    expect(docToMarkdown(live(id)).match(/Once only\./g)).toHaveLength(1);
  });

  it('refuses the same key for a different batch', async () => {
    const id = await createDoc();
    await ctx().kernel.applyBatch(id, ownerCaller, [{ op: 'insert', markdown: 'A.' }], { mode: 'direct', idempotency_key: 'k2' });
    const error = await refused(
      ctx().kernel.applyBatch(id, ownerCaller, [{ op: 'insert', markdown: 'B.' }], { mode: 'direct', idempotency_key: 'k2' }),
    );
    expect(error.message).toContain('idempotency_key');
  });

  it('keeps keys per person', async () => {
    const id = await createDoc();
    const editor = await signIn(server, 'editor@example.com');
    await owner.as(`/api/artifacts/${id}/sharing/people`, jsonBody({ email: 'editor@example.com', role: 'editor' }));
    const editorCaller = sessionCaller(ctx().auth.findUserById(editor.id)!);
    await ctx().kernel.applyBatch(id, ownerCaller, [{ op: 'insert', markdown: 'Mine.' }], { mode: 'direct', idempotency_key: 'same' });
    const theirs = await ctx().kernel.applyBatch(id, editorCaller, [{ op: 'insert', markdown: 'Theirs.' }], {
      mode: 'direct',
      idempotency_key: 'same',
    });
    expect(theirs.replayed).toBe(false);
  });

  it('is reachable over REST with the same options', async () => {
    const id = await createDoc();
    const body = { ops: [{ op: 'insert', markdown: 'Via REST.' }], mode: 'direct', idempotency_key: 'r1' };
    const first = await owner.as(`/api/artifacts/${id}/ops`, jsonBody(body));
    const second = await owner.as(`/api/artifacts/${id}/ops`, jsonBody(body));
    expect(first.status).toBe(200);
    expect(await second.json()).toMatchObject({ ok: true, replayed: true, errors: [] });
    const dry = await owner.as(`/api/artifacts/${id}/ops`, jsonBody({ ops: [{ op: 'insert', markdown: 'X' }], dry_run: true }));
    expect(await dry.json()).toMatchObject({ dryRun: true });
    const bad = await owner.as(`/api/artifacts/${id}/ops`, jsonBody({ ops: 'nope' }));
    expect(bad.status).toBe(400);
  });
});

describe('events', () => {
  it('announces a landed batch as a versioned artifact.updated', async () => {
    const id = await createDoc();
    const seen: EventEnvelope[] = [];
    ctx().events.on('artifact.updated', (event) => seen.push(event));
    await ctx().kernel.applyBatch(id, ownerCaller, [{ op: 'insert', markdown: 'Hi.' }], { mode: 'direct' });
    expect(seen.some((event) => (event as EventEnvelope<'artifact.updated'>).data.versioned)).toBe(true);
  });

  it('names the caller who made the change, with the agent connection, even when the AI is credited', async () => {
    const id = await createDoc();
    const [, goal] = blockIdsOf(live(id));
    const seen: EventEnvelope[] = [];
    ctx().events.on('artifact.updated', (event) => seen.push(event));
    ctx().readers.setAiEditMode(id, 'direct');
    const agent = mcpCaller(ownerCaller.user!, { id: 'mcp_y', label: 'Claude' });
    await ctx().kernel.applyBatch(id, agent, [{ op: 'delete', id: goal }], { mode: 'direct' });
    expect(seen.at(-1)!.actor).toEqual({ userId: owner.id, via: 'mcp', connectionId: 'mcp_y' });

    const ai = { id: 'ai', kind: 'ai' as const, name: 'AI' };
    await ctx().kernel.applyBatch(id, ownerCaller, [{ op: 'insert', markdown: 'More.' }], { mode: 'direct', author: ai });
    expect(seen.at(-1)!.actor).toEqual({ userId: owner.id, via: 'session' });
  });
});
