import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { blockIdsOf, docNodeFromJSON, docToMarkdown, listSuggestions, markdownToDoc } from '@open-artifact/doc';
import { contextOf } from '../src/http/app.js';
import { DOC_GUIDE, GUIDE_EXAMPLES } from '../src/mcp/doc-guide.js';
import { createTestServer, jsonBody, signIn, type TestServer, type SignedInUser } from './helpers/server.js';

/**
 * The doc tools over MCP and the ops route over REST.
 *
 * What they guard: an agent acts on a doc with the person's own access, its
 * changes are suggestions unless the owner allowed direct edits, and a batch
 * either lands whole or changes nothing.
 */

let server: TestServer;
let owner: SignedInUser;
let agent: { token: string; connectionId: string };

beforeEach(async () => {
  server = createTestServer({ SIGNUP_MODE: 'open' });
  owner = await signIn(server, 'owner@example.com');
  agent = await connect(owner, 'Claude Code');
});

afterEach(async () => {
  await contextOf(server.app).realtime.close();
  server.close();
});

async function connect(user: SignedInUser, label: string) {
  const response = await user.as('/api/auth/mcp-tokens', jsonBody({ label }));
  if (response.status !== 201) throw new Error(`could not connect: ${await response.text()}`);
  return (await response.json()) as { token: string; connectionId: string };
}

async function call(token: string, name: string, args: Record<string, unknown>) {
  const response = await server.request('/mcp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
  });
  const body = (await response.json()) as { result?: { content: { text: string }[]; isError?: boolean } };
  if (!body.result) throw new Error(`not a result: ${JSON.stringify(body)}`);
  return { text: body.result.content.map((part) => part.text).join('\n'), isError: body.result.isError === true };
}

const live = (id: string) => contextOf(server.app).realtime.readDoc(id);

async function createDoc(markdown = '# Plan\n\nThe goal is to ship.\n\nRisks are low.'): Promise<string> {
  const result = await call(agent.token, 'create_doc', { markdown });
  expect(result.isError).toBe(false);
  return /doc_id: (\S+)/.exec(result.text)![1]!;
}

async function shareWith(id: string, email: string, role: string): Promise<SignedInUser> {
  const response = await owner.as(`/api/artifacts/${id}/sharing/people`, jsonBody({ email, role }));
  expect(response.status).toBeLessThan(300);
  return signIn(server, email);
}

function allowDirect(id: string) {
  contextOf(server.app).readers.setAiEditMode(id, 'direct');
}

// ---------------------------------------------------------------------------

describe('doc_guide', () => {
  it('teaches the ops and the blocks, and every example parses to the block it names', async () => {
    const result = await call(agent.token, 'doc_guide', {});
    expect(result.isError).toBe(false);
    expect(result.text).toBe(DOC_GUIDE);
    expect(result.text).toContain('A comparison of three or more items goes in a table.');

    const expected: Record<string, string> = {
      table: 'table',
      code: 'codeBlock',
      callout: 'callout',
      toggle: 'toggle',
      columns: 'columns',
      toc: 'toc',
      embed: 'embed',
      bookmark: 'bookmark',
      quote: 'blockquote',
      divider: 'horizontalRule',
    };
    for (const [name, type] of Object.entries(expected)) {
      const doc = markdownToDoc(GUIDE_EXAMPLES[name]!);
      expect(doc.content?.map((block) => block.type), name).toContain(type);
    }
  });
});

describe('create_doc and read_doc', () => {
  it('creates a doc and reads it back with block ids and a revision', async () => {
    const id = await createDoc();
    const result = await call(agent.token, 'read_doc', { doc: id });
    expect(result.isError).toBe(false);
    expect(result.text).toMatch(/revision: \w+/);
    expect(result.text).toContain('your access: edit');
    const ids = blockIdsOf(live(id));
    expect(ids.length).toBe(3);
    for (const block of ids) expect(result.text).toContain(`<!-- b:${block} -->`);
  });

  it('reads one section by heading, and names the headings when it is not there', async () => {
    const id = await createDoc('# Plan\n\nIntro.\n\n## Risks\n\nLow.\n\n## Costs\n\nHigh.');
    const section = await call(agent.token, 'read_doc', { doc: id, section: 'Risks' });
    expect(section.text).toContain('Low.');
    expect(section.text).not.toContain('High.');

    const missing = await call(agent.token, 'read_doc', { doc: id, section: 'Budget' });
    expect(missing.isError).toBe(true);
    expect(missing.text).toContain('Risks | Costs');
  });

  it('pages a long doc', async () => {
    const id = await createDoc(['# Long', ...Array.from({ length: 30 }, (_, i) => `Paragraph ${i}.`)].join('\n\n'));
    const page = await call(agent.token, 'read_doc', { doc: id, limit: 10 });
    expect(page.text).toContain('blocks: 0–9 of 31 (more: offset 10)');
    expect(page.text).not.toContain('Paragraph 20.');
  });

  it('files the new doc in a folder', async () => {
    const folder = contextOf(server.app).folders.create(owner.id, { name: 'Specs' });
    const result = await call(agent.token, 'create_doc', { markdown: '# Filed', folder_id: folder.id });
    const id = /doc_id: (\S+)/.exec(result.text)![1]!;
    expect(contextOf(server.app).folders.folderOf(owner.id, id)).toBe(folder.id);
  });

  it('refuses an HTML artifact, pointing at the right tool', async () => {
    const published = await owner.publish({ type: 'html', content: '<h1>Hi</h1>' });
    const result = await call(agent.token, 'read_doc', { doc: published.id });
    expect(result.isError).toBe(true);
    expect(result.text).toContain('get_artifact');
  });
});

describe('edit_doc', () => {
  it('suggests by default, credited to the agent, and leaves the text alone until accepted', async () => {
    const id = await createDoc();
    const [, goal] = blockIdsOf(live(id));
    const result = await call(agent.token, 'edit_doc', {
      doc: id,
      ops: [{ op: 'setText', id: goal, find: 'ship', text: 'ship by Friday' }],
    });
    expect(result.isError).toBe(false);
    expect(result.text).toContain('as suggestions');

    const suggestions = listSuggestions(docNodeFromJSON(live(id)));
    expect(suggestions.length).toBeGreaterThan(0);
    expect(suggestions[0]).toMatchObject({ authorKind: 'agent', authorName: 'Claude Code' });
    expect(docToMarkdown(live(id), { suggestions: 'reject' })).toContain('The goal is to ship.');
  });

  it('applies directly only when the owner allows it', async () => {
    const id = await createDoc();
    const [, goal] = blockIdsOf(live(id));
    const ops = [{ op: 'replace', id: goal, markdown: 'The goal is to ship on Friday.' }];

    const refused = await call(agent.token, 'edit_doc', { doc: id, ops, mode: 'direct' });
    expect(refused.isError).toBe(true);
    expect(refused.text).toContain('suggest changes only');

    allowDirect(id);
    const applied = await call(agent.token, 'edit_doc', { doc: id, ops, mode: 'direct' });
    expect(applied.isError).toBe(false);
    expect(docToMarkdown(live(id))).toContain('ship on Friday');
    // The block kept its id, so comments on it stay put.
    expect(blockIdsOf(live(id))).toContain(goal);
  });

  it('lands a batch whole or not at all, and says which op failed', async () => {
    const id = await createDoc();
    allowDirect(id);
    const before = docToMarkdown(live(id));
    const [, goal] = blockIdsOf(live(id));
    const result = await call(agent.token, 'edit_doc', {
      doc: id,
      mode: 'direct',
      ops: [
        { op: 'replace', id: goal, markdown: 'Changed.' },
        { op: 'delete', id: 'zzzz9999' },
      ],
    });
    expect(result.isError).toBe(true);
    expect(result.text).toContain('Nothing was changed');
    expect(result.text).toContain('op 1');
    expect(docToMarkdown(live(id))).toBe(before);
  });

  it('refuses a stale revision', async () => {
    const id = await createDoc();
    const [, goal] = blockIdsOf(live(id));
    const result = await call(agent.token, 'edit_doc', {
      doc: id,
      if_revision: 'old',
      ops: [{ op: 'delete', id: goal }],
    });
    expect(result.isError).toBe(true);
    expect(result.text).toContain('stale_revision');
  });

  it('refuses a malformed op before touching the doc', async () => {
    const id = await createDoc();
    const result = await call(agent.token, 'edit_doc', { doc: id, ops: [{ op: 'rewrite' }] });
    expect(result.isError).toBe(true);
    expect(result.text).toContain('op 0');
  });
});

describe('docs shared with the person', () => {
  async function sharedDoc(role: string) {
    const id = await owner.publish({ type: 'doc', content: '# Shared\n\nSome text here.' }).then((a) => a.id);
    const person = await shareWith(id, `${role}@example.com`, role);
    const token = (await connect(person, 'Their agent')).token;
    const [, block] = blockIdsOf(live(id));
    return { id, token, block };
  }

  it('an editor can suggest, and edit directly when the owner allows', async () => {
    const { id, token, block } = await sharedDoc('editor');
    const ops = [{ op: 'setText', id: block, find: 'Some', text: 'More' }];
    expect((await call(token, 'edit_doc', { doc: id, ops })).isError).toBe(false);
    expect((await call(token, 'edit_doc', { doc: id, ops, mode: 'direct' })).isError).toBe(true);
    allowDirect(id);
    const direct = await call(token, 'edit_doc', {
      doc: id,
      ops: [{ op: 'insert', markdown: 'Added by the editor.' }],
      mode: 'direct',
    });
    expect(direct.isError).toBe(false);
  });

  it('a commenter can suggest but never edit directly', async () => {
    const { id, token, block } = await sharedDoc('commenter');
    allowDirect(id);
    const ops = [{ op: 'delete', id: block }];
    expect((await call(token, 'edit_doc', { doc: id, ops })).isError).toBe(false);
    const direct = await call(token, 'edit_doc', { doc: id, ops, mode: 'direct' });
    expect(direct.isError).toBe(true);
    expect(direct.text).toContain('suggest changes');
  });

  it('a viewer can read but not change it', async () => {
    const { id, token, block } = await sharedDoc('viewer');
    expect((await call(token, 'read_doc', { doc: id })).text).toContain('read only');
    const result = await call(token, 'edit_doc', { doc: id, ops: [{ op: 'delete', id: block }] });
    expect(result.isError).toBe(true);
    expect(result.text).toContain('not change it');
  });

  it('a stranger cannot tell the doc exists', async () => {
    const id = await createDoc();
    const stranger = await signIn(server, 'stranger@example.com');
    const token = (await connect(stranger, 'Stranger agent')).token;
    const read = await call(token, 'read_doc', { doc: id });
    expect(read.isError).toBe(true);
    expect(read.text).toContain('No doc you can open');
  });
});

describe('comments on docs', () => {
  async function waitingThread(id: string) {
    const [, block] = blockIdsOf(live(id));
    const response = await owner.as(
      `/api/artifacts/${id}/comments`,
      jsonBody({ body: '@agent please tighten this', position: { blockId: block } }),
    );
    const thread = (await response.json()) as { id: string; ai: { state: string } };
    expect(thread.ai.state).toBe('waiting_agent');
    return thread.id;
  }

  it('lists the threads waiting for this person\'s agent, across docs, with their block', async () => {
    const id = await createDoc();
    const threadId = await waitingThread(id);
    const result = await call(agent.token, 'list_comments', {});
    expect(result.isError).toBe(false);
    expect(result.text).toContain(threadId);
    expect(result.text).toContain('in block');
    expect(result.text).toContain('waiting for');
  });

  it('a reply is labelled as the agent and answers the hand-off', async () => {
    const id = await createDoc();
    const threadId = await waitingThread(id);
    const reply = await call(agent.token, 'reply_to_comment', { thread_id: threadId, body: 'Tightened it.' });
    expect(reply.isError).toBe(false);

    const thread = contextOf(server.app).comments.threadView(threadId);
    expect(thread.ai.state).toBe('answered');
    expect(thread.comments.at(-1)).toMatchObject({ authorKind: 'agent', authorLabel: 'Claude Code' });
    expect((await call(agent.token, 'list_comments', {})).text).toContain('Nobody has asked');
  });

  it('reaches threads on a doc shared with the person, though another connection published it', async () => {
    const id = await owner.publish({ type: 'doc', content: '# Shared\n\nText.' }).then((a) => a.id);
    const person = await shareWith(id, 'commenter@example.com', 'commenter');
    const token = (await connect(person, 'Their agent')).token;
    const listed = await call(token, 'list_comments', { artifact_id: id });
    expect(listed.isError).toBe(false);
  });

  it('links a suggestion to the thread it answers', async () => {
    const id = await createDoc();
    const threadId = await waitingThread(id);
    const [, block] = blockIdsOf(live(id));
    await call(agent.token, 'edit_doc', {
      doc: id,
      thread_id: threadId,
      ops: [{ op: 'setText', id: block, find: 'ship', text: 'ship it' }],
    });
    expect(listSuggestions(docNodeFromJSON(live(id))).some((s) => s.threadId === threadId)).toBe(true);
  });
});

describe('templates and folders', () => {
  it('lists templates and creates a doc from one', async () => {
    const list = await call(agent.token, 'list_templates', { query: 'invoice' });
    expect(list.isError).toBe(false);
    const templateId = /^(\S+) — /m.exec(list.text)![1]!;
    const created = await call(agent.token, 'create_from_template', { template_id: templateId, fields: {} });
    expect(created.isError, created.text).toBe(false);
    expect(created.text).toContain('doc_id:');
  });

  it('lists folders, nested, and files an artifact', async () => {
    const folders = contextOf(server.app).folders;
    const parent = folders.create(owner.id, { name: 'Work' });
    const child = folders.create(owner.id, { name: 'Specs', parentId: parent.id });
    const listed = await call(agent.token, 'list_folders', {});
    expect(listed.text).toMatch(/Work — folder_id: \S+ \(0 items\)\n {2}Specs/);

    const id = await createDoc();
    expect((await call(agent.token, 'file_artifact', { artifact_id: id, folder_id: child.id })).isError).toBe(false);
    expect(folders.folderOf(owner.id, id)).toBe(child.id);
    await call(agent.token, 'file_artifact', { artifact_id: id, folder_id: null });
    expect(folders.folderOf(owner.id, id)).toBeNull();
  });

  it('shares a folder with one person, sends mail once, and marks it in list_folders', async () => {
    const folders = contextOf(server.app).folders;
    const folder = folders.create(owner.id, { name: 'Project X' });
    const id = await createDoc();
    await call(agent.token, 'file_artifact', { artifact_id: id, folder_id: folder.id });

    const colleague = await signIn(server, 'colleague@example.com');
    expect((await colleague.as(`/api/artifacts/${id}`)).status).toBe(404);

    const shared = await call(agent.token, 'share_folder', {
      folder_id: folder.id,
      email: 'colleague@example.com',
      role: 'viewer',
      expires_in: '14d',
    });
    expect(shared.isError, shared.text).toBe(false);
    expect(shared.text).toContain('Shared folder "Project X" with colleague@example.com as viewer.');
    expect(shared.text).toContain('1 artifact');
    expect((await colleague.as(`/api/artifacts/${id}`)).status).toBe(200);

    // Calling again updates the role without emailing a second time.
    const again = await call(agent.token, 'share_folder', {
      folder_id: folder.id,
      email: 'colleague@example.com',
      role: 'editor',
    });
    expect(again.isError, again.text).toBe(false);
    expect(again.text).toContain('already shared');
    const sent = server.mailer.sent.filter((m) => m.to === 'colleague@example.com' && m.subject.includes('Project X'));
    expect(sent).toHaveLength(1);

    const listed = await call(agent.token, 'list_folders', {});
    expect(listed.text).toContain(`Project X — folder_id: ${folder.id} (1 items) [shared]`);
  });

  it('refuses domains, forever expiry, and other people’s folders on share_folder', async () => {
    const folders = contextOf(server.app).folders;
    const folder = folders.create(owner.id, { name: 'Private' });

    const domain = await call(agent.token, 'share_folder', { folder_id: folder.id, email: 'acme.com' });
    expect(domain.isError).toBe(true);
    expect(domain.text).toContain('browser');

    const forever = await call(agent.token, 'share_folder', {
      folder_id: folder.id,
      email: 'colleague@example.com',
      expires_in: 'forever',
    });
    expect(forever.isError).toBe(true);
    expect(forever.text).toContain('browser');

    const other = await signIn(server, 'other@example.com');
    const theirs = folders.create(other.id, { name: 'Theirs' });
    const foreign = await call(agent.token, 'share_folder', { folder_id: theirs.id, email: 'colleague@example.com' });
    expect(foreign.isError).toBe(true);
  });
});

describe('REST: /doc and /ops', () => {
  it('reads with ids and suggests by default for a person in the browser', async () => {
    const id = await createDoc();
    const read = (await (await owner.as(`/api/artifacts/${id}/doc`)).json()) as { revision: string; markdown: string };
    expect(read.markdown).toContain('<!-- b:');
    const [, goal] = blockIdsOf(live(id));
    const response = await owner.as(
      `/api/artifacts/${id}/ops`,
      jsonBody({ ifRevision: read.revision, ops: [{ op: 'delete', id: goal }] }),
    );
    expect(response.status).toBe(200);
    expect(listSuggestions(docNodeFromJSON(live(id))).length).toBeGreaterThan(0);
  });

  it('lets the owner edit directly in the browser, without the agent setting', async () => {
    const id = await createDoc();
    const [, goal] = blockIdsOf(live(id));
    const response = await owner.as(`/api/artifacts/${id}/ops`, jsonBody({ mode: 'direct', ops: [{ op: 'delete', id: goal }] }));
    expect(response.status).toBe(200);
    expect(blockIdsOf(live(id))).not.toContain(goal);
  });

  it('answers a stale revision with a conflict and an unknown block with what to do', async () => {
    const id = await createDoc();
    const stale = await owner.as(`/api/artifacts/${id}/ops`, jsonBody({ ifRevision: 'x', ops: [{ op: 'insert', markdown: 'Hi' }] }));
    expect(stale.status).toBe(409);
    const unknown = await owner.as(`/api/artifacts/${id}/ops`, jsonBody({ ops: [{ op: 'delete', id: 'zzzz9999' }] }));
    expect(unknown.status).toBe(400);
    expect(await unknown.text()).toContain('read_doc');
  });

  it('refuses a viewer', async () => {
    const id = await createDoc();
    const viewer = await shareWith(id, 'viewer@example.com', 'viewer');
    const [, goal] = blockIdsOf(live(id));
    const response = await viewer.as(`/api/artifacts/${id}/ops`, jsonBody({ ops: [{ op: 'delete', id: goal }] }));
    expect(response.status).toBe(403);
  });
});

describe('legacy update_artifact on a doc', () => {
  // Replacing a live doc wholesale would skip the owner's suggest-only setting
  // and drop open suggestions, so docs change through edit_doc only.
  it('refuses, pointing to edit_doc, and leaves the doc and its block ids alone', async () => {
    const id = await createDoc('# Plan\n\nFirst.\n\nSecond.\n\nThird.');
    const before = blockIdsOf(live(id));
    const result = await call(agent.token, 'update_artifact', {
      artifact_id: id,
      content: '# Plan\n\nFirst.\n\nSecond, changed.\n\nThird.',
      base_version: 1,
    });
    expect(result.isError).toBe(true);
    expect(result.text).toContain('edit_doc');
    expect(blockIdsOf(live(id))).toEqual(before);
    expect(docToMarkdown(live(id))).not.toContain('Second, changed.');
  });
});
