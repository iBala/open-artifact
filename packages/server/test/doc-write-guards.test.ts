/**
 * The guards around changing a doc that the PR #29 review found missing:
 * a locked page refuses every way in, a live doc cannot be overwritten
 * wholesale over MCP, restores and AI limits hold under repeats and races,
 * and the AI answers each thread once, on docs only.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { blockIdsOf, docToMarkdown } from '@open-artifact/doc';
import { artifacts, users } from '../src/db/schema.js';
import { contextOf } from '../src/http/app.js';
import { CommentResponder } from '../src/ai/comment-responder.js';
import type { ModelClientFactory } from '../src/ai/model.js';
import { MAX_PAGE_DEPTH } from '../src/pages/service.js';
import {
  createTestServer,
  signIn,
  jsonBody,
  type TestServer,
  type SignedInUser,
  type PublishedArtifact,
} from './helpers/server.js';

const KEY = 'sk-ant-test-key-0000000000000000';

let server: TestServer;
let owner: SignedInUser;
let doc: PublishedArtifact;
let modelCalls: number;
/** When set, every model call waits for this before answering. */
let gate: Promise<void> | null;
let nextAnswer: string;

const fakeModel: ModelClientFactory = () => ({
  async complete() {
    modelCalls += 1;
    if (gate) await gate;
    return { text: nextAnswer, inputTokens: 10, outputTokens: 5 };
  },
});

beforeEach(async () => {
  modelCalls = 0;
  gate = null;
  nextAnswer = JSON.stringify({ reply: 'Done.', ops: [] });
  server = createTestServer({ SIGNUP_MODE: 'open', ANTHROPIC_API_KEY: KEY }, { aiClient: fakeModel });
  owner = await signIn(server, 'owner@example.com');
  doc = await owner.publish({ type: 'doc', content: '# Plan\n\nThe goal is to ship.\n\nRisks are low.' });
});

afterEach(async () => {
  await contextOf(server.app).responder.idle();
  await contextOf(server.app).realtime.close();
  server.close();
});

const ctx = () => contextOf(server.app);
const lock = (id: string) => ctx().pages.update(id, { settings: { locked: true } });

async function connectAgent() {
  const response = await owner.as('/api/auth/mcp-tokens', jsonBody({ label: 'Claude Code' }));
  expect(response.status).toBe(201);
  return ((await response.json()) as { token: string }).token;
}

async function mcp(token: string, name: string, args: Record<string, unknown>) {
  const response = await server.request('/mcp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
  });
  const body = (await response.json()) as { result: { content: { text: string }[]; isError?: boolean } };
  return { text: body.result.content.map((part) => part.text).join('\n'), isError: body.result.isError === true };
}

const userRow = (id: string) => ctx().database.db.select().from(users).where(eq(users.id, id)).get()!;
const artifactCount = () =>
  Number(ctx().database.db.select({ n: sql<number>`count(*)` }).from(artifacts).get()!.n);

describe('MCP update_artifact on a doc', () => {
  it('refuses, and points to edit_doc, leaving the doc and its type as they were', async () => {
    const token = await connectAgent();
    const created = await mcp(token, 'create_doc', { markdown: '# Plan\n\nKeep this.' });
    const id = /doc_id: (\S+)/.exec(created.text)![1]!;
    const before = ctx().artifacts.get(id);

    const result = await mcp(token, 'update_artifact', {
      artifact_id: id,
      content: '# Wiped',
      base_version: before.version,
      format: 'markdown',
    });
    expect(result.isError).toBe(true);
    expect(result.text).toContain('edit_doc');
    const after = ctx().artifacts.get(id);
    expect(after.type).toBe('doc');
    expect(after.content).toContain('Keep this.');
    expect(after.version).toBe(before.version);
  });
});

describe('a locked page', () => {
  it('refuses ops, suggestions and restores over HTTP, and edit_doc over MCP', async () => {
    const goal = blockIdsOf(ctx().realtime.readDoc(doc.id))[1]!;
    lock(doc.id);
    const op = { op: 'setText', id: goal, find: 'ship', text: 'ship soon' };

    expect((await owner.as(`/api/artifacts/${doc.id}/ops`, jsonBody({ ops: [op], mode: 'direct' }))).status).toBe(403);
    expect((await owner.as(`/api/artifacts/${doc.id}/suggestions`, jsonBody({ ops: [op] }))).status).toBe(403);
    expect((await owner.as(`/api/artifacts/${doc.id}/versions/1/restore`, jsonBody({}))).status).toBe(403);
    const replaced = await owner.as(`/api/artifacts/${doc.id}`, {
      ...jsonBody({ content: '# Plan\n\nship soon', baseVersion: doc.version }),
      method: 'PUT',
    });
    expect(replaced.status).toBe(403);

    const token = await connectAgent();
    const edited = await mcp(token, 'edit_doc', { doc: doc.id, ops: [op] });
    expect(edited.isError).toBe(true);
    expect(edited.text).toContain('locked');

    expect(docToMarkdown(ctx().realtime.readDoc(doc.id))).not.toContain('ship soon');
  });

  it('lets the AI answer a thread but not suggest a change in the doc', async () => {
    const goal = blockIdsOf(ctx().realtime.readDoc(doc.id))[1]!;
    lock(doc.id);
    const suggested: string[] = [];
    const responder = new CommentResponder({
      ai: ctx().ai,
      comments: ctx().comments,
      realtime: ctx().realtime,
      logger: ctx().logger,
      artifactType: () => 'doc',
      isLocked: (id) => ctx().pages.isLocked(id),
      kernel: () => ({
        applyBatch: async () => {
          suggested.push('called');
          throw new Error('not expected');
        },
      }),
      callerFor: () => ({ user: null, workspace: null, scopes: [], via: 'session' }) as never,
    });
    const thread = (await (
      await owner.as(`/api/artifacts/${doc.id}/comments`, jsonBody({ body: 'Tighten this', position: { blockId: goal } }))
    ).json()) as { id: string };

    nextAnswer = JSON.stringify({ reply: 'Shortened.', ops: [{ op: 'setText', id: goal, find: 'ship', text: 'go' }] });
    expect(responder.ask(thread.id, owner.id)).toBe(true);
    await responder.idle();
    expect(suggested).toEqual([]);
    const view = ctx().comments.threadView(thread.id);
    expect(view.comments.at(-1)!.body).toContain('locked');
  });
});

describe('restoring a version', () => {
  it('records nothing and renames nothing when the doc already says the same', async () => {
    const { realtime, versions } = ctx();
    realtime.readDoc(doc.id);
    const saved = versions.save(doc.id, owner.id, 'Launch plan');

    const restored = await owner.as(`/api/artifacts/${doc.id}/versions/${saved.version}/restore`, jsonBody({}));
    expect(restored.status).toBe(201);
    const latest = versions.list(doc.id)[0]!;
    expect(latest.version).toBe(saved.version);
    expect(latest.label).toBe('Launch plan');
  });

  it('records exactly what the live doc holds after the restore', async () => {
    const { realtime, versions } = ctx();
    realtime.readDoc(doc.id);
    await realtime.applyMarkdown(doc.id, '# Plan\n\nRewritten.');
    await realtime.flush();
    versions.save(doc.id, owner.id, '');

    const restored = await owner.as(`/api/artifacts/${doc.id}/versions/1/restore`, jsonBody({}));
    expect(restored.status).toBe(201);
    const latest = versions.list(doc.id)[0]!;
    expect(latest.label).toBe('Restored version 1');
    expect(versions.content(doc.id, latest.version).content).toBe(docToMarkdown(realtime.readDoc(doc.id)));
  });
});

describe('AI limits under concurrent calls', () => {
  it('lets only as many calls through as the daily limit allows, however many start at once', async () => {
    ctx().ai.settings.write({ userDailyLimit: 2 });
    let release!: () => void;
    gate = new Promise((resolve) => (release = resolve));
    const call = () =>
      ctx().ai.complete({ userId: owner.id, feature: 'ask', system: 's', prompt: 'p' }).then(
        () => 'ok',
        () => 'refused',
      );
    const outcomes = Promise.all([call(), call(), call(), call(), call()]);
    release();
    const results = await outcomes;
    expect(results.filter((r) => r === 'ok')).toHaveLength(2);
    expect(modelCalls).toBe(2);
    expect(ctx().ai.usageFor(owner.id).usedToday).toBe(2);
  });
});

describe('@AI in a thread', () => {
  it('answers once when it is asked twice before the first answer lands', async () => {
    let release!: () => void;
    gate = new Promise((resolve) => (release = resolve));
    const thread = (await (await owner.as(`/api/artifacts/${doc.id}/comments`, jsonBody({ body: '@AI any risks?' }))).json()) as {
      id: string;
    };
    await owner.as(`/api/comments/threads/${thread.id}/ai`, jsonBody({ to: 'ai' }));
    release();
    await ctx().responder.idle();
    expect(modelCalls).toBe(1);
    const view = ctx().comments.threadView(thread.id);
    expect(view.comments.filter((c) => c.authorKind === 'ai')).toHaveLength(1);
  });

  it('is refused on an artifact that is not a doc', async () => {
    const page = await owner.publish({ type: 'markdown', content: '# Notes\n\nHello.' });
    const thread = (await (await owner.as(`/api/artifacts/${page.id}/comments`, jsonBody({ body: 'Is this right?' }))).json()) as {
      id: string;
    };
    expect((await owner.as(`/api/comments/threads/${thread.id}/ai`, jsonBody({ to: 'ai' }))).status).toBe(400);

    const responder = new CommentResponder({
      ai: ctx().ai,
      comments: ctx().comments,
      realtime: ctx().realtime,
      logger: ctx().logger,
      artifactType: (id) => ctx().artifacts.get(id).type,
    });
    expect(responder.ask(thread.id, owner.id)).toBe(false);
    expect(modelCalls).toBe(0);
  });
});

describe('the first read of a doc', () => {
  it('survives two reads at once', async () => {
    const fresh = await owner.publish({ type: 'doc', content: '# Fresh\n\nNever opened.' });
    const [a, b] = await Promise.all([
      owner.as(`/api/artifacts/${fresh.id}/doc`),
      owner.as(`/api/artifacts/${fresh.id}/doc`),
    ]);
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    const [ja, jb] = (await Promise.all([a.json(), b.json()])) as { markdown: string }[];
    expect(ja!.markdown).toBe(jb!.markdown);
  });
});

describe('a wrong folder id', () => {
  it('makes no doc, over MCP or from a template', async () => {
    const start = artifactCount();

    const token = await connectAgent();
    const created = await mcp(token, 'create_doc', { markdown: '# Stray', folder_id: 'fld_nope' });
    expect(created.isError).toBe(true);

    const used = await owner.as('/api/templates/prd/use', jsonBody({ fields: {}, folderId: 'fld_nope' }));
    expect(used.status).toBe(404);

    expect(artifactCount()).toBe(start);
  });
});

describe('page tree and search', () => {
  it('answers a page settings change with the parent, sub-pages and backlinks the person can see', async () => {
    const me = userRow(owner.id);
    const child = ctx().pages.createSubPage(doc.id, me, 'Child');
    ctx().pages.createSubPage(child.id, me, 'Grandchild');
    // Nobody in particular sees none of it: the doc is private.
    expect(ctx().pages.update(child.id, { icon: '🚀' }).parent).toBeNull();
    const info = ctx().pages.update(child.id, { icon: '🚀' }, me);
    expect(info.parent?.id).toBe(doc.id);
    expect(info.children.map((page) => page.title)).toEqual(['Grandchild']);

    // And over HTTP, where the route has to pass the person along.
    const response = await owner.as(`/api/artifacts/${child.id}/page`, { ...jsonBody({ icon: '📌' }), method: 'PATCH' });
    expect(response.status).toBe(200);
    const body = (await response.json()) as { parent: { id: string } | null; children: { title: string }[] };
    expect(body.parent?.id).toBe(doc.id);
    expect(body.children.map((page) => page.title)).toEqual(['Grandchild']);
  });

  it(`refuses a sub-page more than ${MAX_PAGE_DEPTH} deep`, async () => {
    const author = userRow(owner.id);
    let parent = doc.id;
    for (let depth = 1; depth <= MAX_PAGE_DEPTH; depth += 1) {
      parent = ctx().pages.createSubPage(parent, author, `Level ${depth}`).id;
    }
    expect(() => ctx().pages.createSubPage(parent, author, 'Too deep')).toThrow(/at most/);
  });

  it('finds text with % and _ in it', async () => {
    await owner.publish({ type: 'doc', content: '# Rollout at 50% done\n\nsnake_case names.' });
    await owner.publish({ type: 'doc', content: '# Rollout at 500 done\n\nsnakeXcase names.' });
    const search = async (q: string) =>
      ((await (await owner.as(`/api/search?q=${encodeURIComponent(q)}`)).json()) as { results: { title: string }[] }).results.map(
        (hit) => hit.title,
      );
    expect(await search('50%')).toEqual(['Rollout at 50% done']);
    expect(await search('snake_case')).toEqual(['Rollout at 50% done']);
  });

  it('finds the person’s own doc behind hundreds of newer matches they cannot open', async () => {
    await owner.publish({ type: 'doc', content: '# Needle report\n\nmine' });
    const stranger = await signIn(server, 'stranger@example.com');
    const strangerId = stranger.id;
    for (let i = 0; i < 450; i += 1) {
      ctx().artifacts.create({ ownerId: strangerId, type: 'markdown', content: `# Needle ${i}\n\nnot yours` });
    }
    const hits = ((await (await owner.as('/api/search?q=Needle')).json()) as { results: { title: string }[] }).results;
    expect(hits.map((hit) => hit.title)).toContain('Needle report');
  });
});

