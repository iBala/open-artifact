/**
 * Collaboration on docs: block comments, reactions, @AI and @agent, the AI's
 * limits and settings, and version history. The model is always a fake.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { blockIdsOf, docToMarkdown, listSuggestions, docNodeFromJSON, type JSONContent } from '@open-artifact/doc';
import { contextOf } from '../src/http/app.js';
import type { ModelClientFactory, ModelRequest } from '../src/ai/model.js';
import {
  createTestServer,
  signIn,
  jsonBody,
  type TestServer,
  type SignedInUser,
  type PublishedArtifact,
} from './helpers/server.js';

interface Thread {
  id: string;
  anchor: { kind: string; blockId?: string; from?: number | null; to?: number | null; snippet?: string };
  anchorLost: boolean;
  ai: { state: string; waitingFor: string | null };
  comments: { body: string; authorKind: string; reactions: { emoji: string; users: { id: string }[] }[]; id: string }[];
}

const KEY = 'sk-ant-test-key-0000000000000000';

let server: TestServer;
let owner: SignedInUser;
let doc: PublishedArtifact;
let calls: ModelRequest[];
let nextAnswer: string;

const fakeModel: ModelClientFactory = (apiKey) => ({
  async complete(request) {
    expect(apiKey).toBe(KEY);
    calls.push(request);
    return { text: nextAnswer, inputTokens: 120, outputTokens: 30 };
  },
});

function start(env: Record<string, string> = {}) {
  server = createTestServer(
    { SIGNUP_MODE: 'open', ANTHROPIC_API_KEY: KEY, ADMIN_EMAILS: 'admin@example.com', ...env },
    { aiClient: fakeModel },
  );
}

beforeEach(async () => {
  calls = [];
  nextAnswer = JSON.stringify({ reply: 'Yes: it names a date.', ops: [] });
  start();
  owner = await signIn(server, 'owner@example.com');
  doc = await owner.publish({ type: 'doc', content: '# Plan\n\nThe goal is to ship the editor.\n\nRisks are low.' });
});

afterEach(async () => {
  await contextOf(server.app).responder.idle();
  await contextOf(server.app).realtime.close();
  server.close();
});

const blocks = () => blockIdsOf(contextOf(server.app).realtime.readDoc(doc.id));
const put = (body: unknown): RequestInit => ({ ...jsonBody(body), method: 'PUT' });

async function share(email: string, role: string) {
  await owner.as(`/api/artifacts/${doc.id}/sharing/people`, jsonBody({ email, role }));
  return signIn(server, email);
}

async function comment(as: SignedInUser, body: string, position?: unknown): Promise<Thread> {
  const response = await as.as(`/api/artifacts/${doc.id}/comments`, jsonBody({ body, position }));
  expect(response.status).toBe(201);
  return (await response.json()) as Thread;
}

async function threads(): Promise<Thread[]> {
  return ((await (await owner.as(`/api/artifacts/${doc.id}/comments`)).json()) as { threads: Thread[] }).threads;
}

describe('comments on blocks', () => {
  it('anchors to a block and a range of its text', async () => {
    const goal = blocks()[1]!;
    const thread = await comment(owner, 'Is this measurable?', { blockId: goal, from: 4, to: 8 });
    expect(thread.anchor).toEqual({ kind: 'block', blockId: goal, from: 4, to: 8, snippet: 'goal' });
  });

  it('refuses a block that is not there, and a range outside the block', async () => {
    const response = await owner.as(
      `/api/artifacts/${doc.id}/comments`,
      jsonBody({ body: 'Hm', position: { blockId: 'zzzzzzzz' } }),
    );
    expect(response.status).toBe(400);
    const outside = await owner.as(
      `/api/artifacts/${doc.id}/comments`,
      jsonBody({ body: 'Hm', position: { blockId: blocks()[1], from: 0, to: 500 } }),
    );
    expect(outside.status).toBe(400);
  });

  it('loses its place when the block is deleted, and finds it again if it comes back', async () => {
    const [, goal, risks] = blocks();
    await comment(owner, 'About risks', { blockId: risks });
    const { realtime } = contextOf(server.app);
    const before = realtime.readDoc(doc.id);

    await realtime.transact(doc.id, (document) => {
      const fragment = document.getXmlFragment('default');
      fragment.delete(2, 1);
    });
    expect((await threads())[0]!.anchorLost).toBe(true);
    expect(blocks()).toEqual(blockIdsOf(before).slice(0, 2));

    // Putting the doc back as it was brings the block, and the thread's place, back.
    await realtime.applyMarkdown(doc.id, docToMarkdown(before, { withIds: true }));
    await realtime.flush();
    expect(blocks()).toContain(risks);
    expect((await threads())[0]!.anchorLost).toBe(false);
    void goal;
  });
});

describe('reactions', () => {
  it('lets a commenter react, once per emoji, and take it back', async () => {
    const thread = await comment(owner, 'Ship it');
    const commenter = await share('c@example.com', 'commenter');
    const target = `/api/comments/${thread.comments[0]!.id}/reactions`;

    await commenter.as(target, put({ emoji: '👍' }));
    const twice = await commenter.as(target, put({ emoji: '👍' }));
    const { reactions } = (await twice.json()) as { reactions: Thread['comments'][0]['reactions'] };
    expect(reactions).toEqual([{ emoji: '👍', users: [{ id: commenter.id, name: 'c@example.com' }] }]);

    const off = await commenter.as(target, put({ emoji: '👍', on: false }));
    expect(((await off.json()) as { reactions: unknown[] }).reactions).toEqual([]);
  });

  it('refuses a viewer, and anything that is not an emoji', async () => {
    const thread = await comment(owner, 'Ship it');
    const viewer = await share('v@example.com', 'viewer');
    const target = `/api/comments/${thread.comments[0]!.id}/reactions`;
    expect((await viewer.as(target, put({ emoji: '👍' }))).status).toBe(404);
    expect((await owner.as(target, put({ emoji: 'lol' }))).status).toBe(400);
  });
});

describe('@AI in a thread', () => {
  it('answers in the thread, as the AI, with the doc and its block ids in view', async () => {
    const goal = blocks()[1]!;
    const thread = await comment(owner, '@AI is the goal measurable?', { blockId: goal });
    expect(thread.ai.state).toBe('asked');

    await contextOf(server.app).responder.idle();
    const answered = (await threads())[0]!;
    expect(answered.ai.state).toBe('answered');
    expect(answered.comments.at(-1)).toMatchObject({ authorKind: 'ai', body: 'Yes: it names a date.' });
    expect(calls[0]!.prompt).toContain(`<!-- b:${goal} -->`);
    expect(calls[0]!.prompt).toContain('is the goal measurable?');
  });

  it('turns a requested change into suggestions on the doc, linked to the thread', async () => {
    const goal = blocks()[1]!;
    nextAnswer = JSON.stringify({
      reply: 'Added a date.',
      ops: [{ op: 'setText', id: goal, find: 'ship the editor', text: 'ship the editor by 1 March' }],
    });
    const thread = await comment(owner, '@AI make the goal measurable', { blockId: goal });
    await contextOf(server.app).responder.idle();

    const json = contextOf(server.app).realtime.readDoc(doc.id) as JSONContent;
    const suggestions = listSuggestions(docNodeFromJSON(json));
    expect(suggestions.length).toBeGreaterThan(0);
    expect(suggestions.every((s) => s.authorKind === 'ai' && s.threadId === thread.id)).toBe(true);
    expect((await threads())[0]!.comments.at(-1)!.body).toContain('suggested the change');
    // The snapshot everybody else reads keeps the accepted text until a person decides.
    expect((await (await owner.as(`/api/artifacts/${doc.id}`)).json()).content).toContain('ship the editor.');
  });

  it('answers a reply that mentions @AI, and the "Ask AI" button', async () => {
    const thread = await comment(owner, 'Is this right?');
    await owner.as(`/api/comments/threads/${thread.id}/replies`, jsonBody({ body: '@ai what do you think?' }));
    await contextOf(server.app).responder.idle();
    await owner.as(`/api/comments/threads/${thread.id}/ai`, jsonBody({ to: 'ai' }));
    await contextOf(server.app).responder.idle();
    expect((await threads())[0]!.comments.filter((c) => c.authorKind === 'ai')).toHaveLength(2);
  });

  it('says so in the thread when the person is over their daily limit', async () => {
    contextOf(server.app).ai.settings.write({ userDailyLimit: 1 });
    await comment(owner, '@AI one');
    await contextOf(server.app).responder.idle();
    await comment(owner, '@AI two');
    await contextOf(server.app).responder.idle();
    const latest = (await threads())[0]!;
    expect(latest.comments.at(-1)!.body).toContain('daily limit');
    expect(calls).toHaveLength(1);
  });

  it('stays quiet when no key is set', async () => {
    await contextOf(server.app).realtime.close();
    server.close();
    server = createTestServer({ SIGNUP_MODE: 'open' }, { aiClient: fakeModel });
    owner = await signIn(server, 'owner@example.com');
    doc = await owner.publish({ type: 'doc', content: '# Plan' });
    const thread = await comment(owner, '@AI hello?');
    expect(thread.ai.state).toBe('none');
    const status = await (await owner.as('/api/ai/status')).json();
    expect(status.available).toBe(false);
  });
});

describe('@agent', () => {
  it('queues the thread for the writer’s own agent', async () => {
    const thread = await comment(owner, '@agent can you tidy this section?');
    expect(thread.ai).toMatchObject({ state: 'waiting_agent', waitingFor: 'owner@example.com' });
    const waiting = contextOf(server.app).comments.waitingForAgent(doc.id, owner.id);
    expect(waiting.map((t) => t.id)).toEqual([thread.id]);
  });
});

describe('Ask AI in the editor', () => {
  it('returns a preview for a quick action, and logs the use', async () => {
    nextAnswer = 'The goal is to ship the editor by March.';
    const response = await owner.as(
      `/api/artifacts/${doc.id}/ai/ask`,
      jsonBody({ action: 'improve', selection: 'The goal is to ship the editor.' }),
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ markdown: 'The goal is to ship the editor by March.' });
    expect(calls[0]!.prompt).toContain('Improve the writing');
    const status = await (await owner.as('/api/ai/status')).json();
    expect(status).toMatchObject({ available: true, usedToday: 1 });
  });

  it('refuses a viewer and an unknown action', async () => {
    const viewer = await share('v@example.com', 'viewer');
    expect((await viewer.as(`/api/artifacts/${doc.id}/ai/ask`, jsonBody({ action: 'improve' }))).status).toBe(404);
    expect((await owner.as(`/api/artifacts/${doc.id}/ai/ask`, jsonBody({ action: 'nope' }))).status).toBe(400);
  });
});

describe('AI settings', () => {
  it('are for admins only, never show the key, and store it encrypted', async () => {
    expect((await owner.as('/api/admin/ai')).status).toBe(404);
    const admin = await signIn(server, 'admin@example.com');
    const saved = await admin.as('/api/admin/ai', put({ apiKey: 'sk-ant-admin-set-key-123456789', userDailyLimit: 5 }));
    expect(saved.status).toBe(200);
    const view = await saved.json();
    expect(view).toMatchObject({ hasKey: true, keyHint: '…6789', keyFromEnvironment: false, userDailyLimit: 5 });
    expect(JSON.stringify(view)).not.toContain('sk-ant-admin');
    expect(contextOf(server.app).ai.settings.rawValue()).not.toContain('sk-ant-admin');
    expect(contextOf(server.app).ai.settings.read().apiKey).toBe('sk-ant-admin-set-key-123456789');
  });
});

describe('version history', () => {
  it('saves a named version, lists it, diffs it and restores an older one', async () => {
    const { realtime } = contextOf(server.app);
    realtime.readDoc(doc.id); // Gives the doc live state, as opening it would.
    await realtime.applyMarkdown(doc.id, '# Plan\n\nThe goal is to ship the editor in March.');
    await realtime.flush();

    const saved = await owner.as(`/api/artifacts/${doc.id}/versions`, jsonBody({ label: 'March plan' }));
    expect(saved.status).toBe(201);
    const latest = (await saved.json()) as { version: number; label: string; reason: string };
    expect(latest).toMatchObject({ label: 'March plan' });

    const list = (await (await owner.as(`/api/artifacts/${doc.id}/versions`)).json()) as {
      versions: { version: number; current: boolean }[];
    };
    expect(list.versions[0]).toMatchObject({ version: latest.version, current: true });

    const diff = (await (await owner.as(`/api/artifacts/${doc.id}/versions/1/diff/${latest.version}`)).json()) as {
      parts: { kind: string; text: string }[];
    };
    expect(diff.parts.some((p) => p.kind === 'added' && p.text.includes('March'))).toBe(true);

    const restored = await owner.as(`/api/artifacts/${doc.id}/versions/1/restore`, jsonBody({}));
    expect(restored.status).toBe(201);
    expect(docToMarkdown(realtime.readDoc(doc.id))).toContain('Risks are low.');
    const after = (await (await owner.as(`/api/artifacts/${doc.id}`)).json()) as { content: string; version: number };
    expect(after.content).toContain('Risks are low.');
    expect(after.version).toBe(latest.version + 1);
  });

  it('lets only editors save and restore', async () => {
    const commenter = await share('c@example.com', 'commenter');
    expect((await commenter.as(`/api/artifacts/${doc.id}/versions`, jsonBody({}))).status).toBe(404);
    expect((await commenter.as(`/api/artifacts/${doc.id}/versions`)).status).toBe(200);
  });
});
