import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  createTestServer,
  signIn,
  jsonBody,
  type TestServer,
  type SignedInUser,
  type PublishedArtifact,
} from './helpers/server.js';

interface PageRef {
  id: string;
  slug: string;
  title: string;
}
interface PageInfo {
  icon: string | null;
  settings: { fullWidth: boolean; smallText: boolean; font: string; locked: boolean };
  parent: PageRef | null;
  children: PageRef[];
  backlinks: PageRef[];
}

let server: TestServer;
let owner: SignedInUser;
let parent: PublishedArtifact;

beforeEach(async () => {
  server = createTestServer({ SIGNUP_MODE: 'open' });
  owner = await signIn(server, 'owner@example.com');
  parent = await owner.publish({ type: 'doc', content: '# Launch plan\n\nThe parent.' });
});

afterEach(() => server.close());

const patch = (body: unknown): RequestInit => ({ ...jsonBody(body), method: 'PATCH' });
const share = (as: SignedInUser, id: string, email: string, role = 'commenter') =>
  as.as(`/api/artifacts/${id}/sharing/people`, jsonBody({ email, role }));

async function subPage(as: SignedInUser, parentId: string, title = 'Research'): Promise<PageRef> {
  const response = await as.as(`/api/artifacts/${parentId}/subpages`, jsonBody({ title }));
  expect(response.status).toBe(201);
  return (await response.json()) as PageRef;
}

async function pageOf(as: SignedInUser, id: string): Promise<PageInfo> {
  return (await (await as.as(`/api/artifacts/${id}/page`)).json()) as PageInfo;
}

describe('sub-pages', () => {
  it('makes a titled sub-page listed under its parent', async () => {
    const child = await subPage(owner, parent.id);
    expect(child.title).toBe('Research');
    expect((await pageOf(owner, parent.id)).children.map((c) => c.id)).toEqual([child.id]);
    expect((await pageOf(owner, child.id)).parent?.id).toBe(parent.id);
  });

  it('is shared as its parent is, and stops being shared when the parent is unshared', async () => {
    const child = await subPage(owner, parent.id);
    const colleague = await signIn(server, 'colleague@example.com');
    expect((await colleague.as(`/api/artifacts/${child.id}`)).status).toBe(404);

    await share(owner, parent.id, 'colleague@example.com', 'editor');
    expect((await colleague.as(`/api/artifacts/${child.id}`)).status).toBe(200);
    const youMay = ((await (await colleague.as(`/api/artifacts/by-slug/${child.slug}`)).json()) as { youMay: { edit: boolean } }).youMay;
    expect(youMay.edit).toBe(true);

    await owner.as(`/api/artifacts/${parent.id}/sharing/people/colleague%40example.com`, { method: 'DELETE' });
    expect((await colleague.as(`/api/artifacts/${child.id}`)).status).toBe(404);
  });

  it('inherits through more than one level, and lets the parent’s owner edit a sub-page somebody else made', async () => {
    const editor = await signIn(server, 'editor@example.com');
    await share(owner, parent.id, 'editor@example.com', 'editor');
    const child = await subPage(editor, parent.id, 'Made by the editor');
    const grandchild = await subPage(editor, child.id, 'Deeper');

    const ownerSees = (await (await owner.as(`/api/artifacts/by-slug/${grandchild.slug}`)).json()) as { youMay: { edit: boolean } };
    expect(ownerSees.youMay.edit).toBe(true);
    expect((await owner.as('/api/page-tree')).status).toBe(200);
    const tree = ((await (await owner.as('/api/page-tree')).json()) as { children: Record<string, PageRef[]> }).children;
    expect(tree[parent.id]?.map((p) => p.id)).toEqual([child.id]);
    expect(tree[child.id]?.map((p) => p.id)).toEqual([grandchild.id]);
  });

  it('needs edit access to the parent', async () => {
    const commenter = await signIn(server, 'commenter@example.com');
    await share(owner, parent.id, 'commenter@example.com', 'commenter');
    const response = await commenter.as(`/api/artifacts/${parent.id}/subpages`, jsonBody({ title: 'No' }));
    expect(response.status).toBe(404);
  });

  it('leaves sub-pages in place when the parent is deleted', async () => {
    const child = await subPage(owner, parent.id);
    await owner.as(`/api/artifacts/${parent.id}?confirm=true`, { method: 'DELETE' });
    expect((await pageOf(owner, child.id)).parent).toBeNull();
  });
});

describe('backlinks', () => {
  it('lists docs that link here, only to readers who can open them', async () => {
    const linking = await owner.publish({ type: 'doc', content: `# Notes\n\n::doc{id=${parent.id}}` });
    expect((await pageOf(owner, parent.id)).backlinks.map((b) => b.id)).toEqual([linking.id]);

    // A colleague with the target but not the linking doc sees no backlink.
    await signIn(server, 'colleague@example.com');
    await share(owner, parent.id, 'colleague@example.com');
    const colleague = await signIn(server, 'colleague@example.com');
    expect((await pageOf(colleague, parent.id)).backlinks).toEqual([]);
  });

  it('follows edits: removing the link removes the backlink', async () => {
    const linking = await owner.publish({ type: 'doc', content: `::doc{id=${parent.id}}` });
    await owner.as(`/api/artifacts/${linking.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: '# No link now', baseVersion: 1 }),
    });
    expect((await pageOf(owner, parent.id)).backlinks).toEqual([]);
  });
});

describe('page settings', () => {
  it('sets an icon and settings for an editor, and refuses a commenter', async () => {
    const response = await owner.as(`/api/artifacts/${parent.id}/page`, patch({ icon: '🚀', settings: { fullWidth: true, font: 'serif' } }));
    expect(response.status).toBe(200);
    const page = (await response.json()) as PageInfo;
    expect(page.icon).toBe('🚀');
    expect(page.settings).toEqual({
      fullWidth: true,
      smallText: false,
      font: 'serif',
      locked: false,
      layout: 'doc',
      header: null,
      footer: null,
      watermark: null,
    });

    const commenter = await signIn(server, 'commenter@example.com');
    await share(owner, parent.id, 'commenter@example.com', 'commenter');
    expect((await commenter.as(`/api/artifacts/${parent.id}/page`, patch({ icon: '🙂' }))).status).toBe(404);
  });

  it('refuses icons that are not emoji-sized and unknown fonts', async () => {
    expect((await owner.as(`/api/artifacts/${parent.id}/page`, patch({ icon: '<img src=x>' }))).status).toBe(400);
    expect((await owner.as(`/api/artifacts/${parent.id}/page`, patch({ settings: { font: 'comic' } }))).status).toBe(400);
  });
});

describe('search', () => {
  it('finds titles and text, but only in what the person can open', async () => {
    await owner.publish({ type: 'doc', content: '# Pricing\n\nThe enterprise tier costs more.' });
    const stranger = await signIn(server, 'stranger@example.com');
    await stranger.publish({ type: 'markdown', content: '# Secret enterprise plan' });

    const mine = ((await (await owner.as('/api/search?q=enterprise')).json()) as { results: { title: string; snippet: string }[] }).results;
    expect(mine.map((r) => r.title)).toEqual(['Pricing']);
    expect(mine[0]?.snippet).toContain('enterprise tier');

    const theirs = ((await (await stranger.as('/api/search?q=enterprise')).json()) as { results: { title: string }[] }).results;
    expect(theirs.map((r) => r.title)).toEqual(['Secret enterprise plan']);
  });

  it('treats LIKE wildcards as text', async () => {
    const hits = ((await (await owner.as('/api/search?q=%25')).json()) as { results: unknown[] }).results;
    expect(hits).toEqual([]);
  });
});

describe('reading a doc', () => {
  it('renders blocks as HTML, with links to docs the reader cannot open left untitled', async () => {
    const secret = await owner.publish({ type: 'doc', content: '# Secret plan' });
    const doc = await owner.publish({
      type: 'doc',
      content: `# Read me\n\n:::callout{emoji=💡 color=blue}\nA tip.\n:::\n\n::doc{id=${secret.id}}\n\n::embed{url="https://youtu.be/dQw4w9WgXcQ"}`,
    });
    await owner.as(`/api/artifacts/${doc.id}/sharing/public`, { ...jsonBody({ isPublic: true }), method: 'PUT' });

    const ownerView = await (await owner.as(`/a/${doc.slug}/content`)).text();
    expect(ownerView).toContain('class="oa-callout"');
    expect(ownerView).toContain('Secret plan');
    expect(ownerView).toContain('/embed?url=');

    const strangerView = await (await server.request(`/a/${doc.slug}/content`)).text();
    expect(strangerView).toContain('class="oa-callout"');
    expect(strangerView).not.toContain('Secret plan');
  });

  it('frames only allowlisted embeds, through a page that runs no script', async () => {
    const ok = await server.request(`/embed?url=${encodeURIComponent('https://youtu.be/dQw4w9WgXcQ')}`);
    expect(ok.status).toBe(200);
    expect(ok.headers.get('content-security-policy')).toContain("default-src 'none'");
    expect(ok.headers.get('content-security-policy')).toContain('frame-src https://www.youtube-nocookie.com');
    expect(await ok.text()).toContain('https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ');

    expect((await server.request(`/embed?url=${encodeURIComponent('https://evil.example/x')}`)).status).toBe(404);
    // A look-alike of Google's host is not Google.
    expect((await server.request(`/embed?url=${encodeURIComponent('https://google.evil.com/maps/embed?pb=1')}`)).status).toBe(404);
    expect(await (await server.request(`/embed?url=${encodeURIComponent('https://youtu.be/dQw4w9WgXcQ')}`)).text()).toContain('sandbox="allow-scripts');
  });
});
