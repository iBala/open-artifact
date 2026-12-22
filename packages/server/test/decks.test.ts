/**
 * Decks end to end on the server: the REST routes and their MCP twins, what a
 * viewer may and may not have, history, templates, brands, comments, the AI,
 * and files in and out.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { deflateSync } from 'node:zlib';
import { serve } from '@hono/node-server';
import JSZip from 'jszip';
import WebSocket from 'ws';
import * as Y from 'yjs';
import { HocuspocusProvider, HocuspocusProviderWebsocket } from '@hocuspocus/provider';
import { applyOps, yDocToDeck } from '@open-artifact/deck';
import { contextOf, realtimeOf } from '../src/http/app.js';
import type { ModelClientFactory, ModelRequest, ModelResponse } from '../src/ai/model.js';
import { importGoogleSlides } from '../src/import/deck.js';
import { googleSlidesId } from '../src/import/sources.js';
import { sessionCaller } from '../src/auth/caller.js';
import { createTestServer, jsonBody, signIn, type SignedInUser, type TestServer } from './helpers/server.js';

type Json = ReturnType<typeof JSON.parse>;

let server: TestServer;
let owner: SignedInUser;
let calls: ModelRequest[];
let answers: Array<Partial<ModelResponse>>;

const fakeModel: ModelClientFactory = () => ({
  async complete(request) {
    calls.push(request);
    return { text: '', inputTokens: 1, outputTokens: 1, ...(answers.shift() ?? { text: '{"ops": []}' }) };
  },
});

beforeEach(async () => {
  calls = [];
  answers = [];
  server = createTestServer({ SIGNUP_MODE: 'open', ANTHROPIC_API_KEY: 'sk-ant-test-key-0000000000000000' }, { aiClient: fakeModel });
  owner = await signIn(server, 'owner@example.com');
});
afterEach(async () => {
  await contextOf(server.app).responder.idle();
  await contextOf(server.app).realtime.close();
  server.close();
});

async function ok(response: Response, status = 200): Promise<Json> {
  const text = await response.text();
  expect(response.status, text).toBe(status);
  return JSON.parse(text) as Json;
}
const post = (user: SignedInUser, path: string, body: unknown = {}) => user.as(path, jsonBody(body));

const SLIDES = [
  { id: 's:cover', layout: 'title', content: { title: 'Harbour plan', subtitle: 'For the board' }, notes: 'SECRETNOTE do not mention the merger' },
  { id: 's:costs', layout: 'visual', content: { title: 'Costs fell', visual: { type: 'chart', id: 'e:chart1', props: { kind: 'bar', categories: ['Q1', 'Q2'], series: [{ name: 'Cost', values: [9, 7] }] } } } },
  { id: 's:skip', layout: 'title_content', content: { title: 'HIDDENSLIDE backup', body: 'Spare words' }, hidden: true },
];

async function makeDeck(extra: Record<string, unknown> = {}): Promise<Json> {
  return ok(await post(owner, '/api/v1/decks', { title: 'Harbour plan', slides: SLIDES, ...extra }), 201);
}
async function share(id: string, email: string, role: 'viewer' | 'commenter' | 'editor'): Promise<SignedInUser> {
  expect((await post(owner, `/api/artifacts/${id}/sharing/people`, { email, role })).status).toBeLessThan(300);
  return signIn(server, email);
}
const state = async (user: SignedInUser, id: string) => ok(await user.as(`/api/v1/decks/${id}/state`));
const ops = (user: SignedInUser, id: string, list: unknown[], extra: Record<string, unknown> = {}) => post(user, `/api/v1/decks/${id}/ops`, { ops: list, mode: 'direct', ...extra });

function png(): Uint8Array {
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    let crc = 0xffffffff;
    for (const byte of body) crc = crcTable[(crc ^ byte) & 255]! ^ (crc >>> 8);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE((crc ^ 0xffffffff) >>> 0, body.length + 4);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(2, 0);
  head.writeUInt32BE(1, 4);
  head.set([8, 2, 0, 0, 0], 8);
  return new Uint8Array(Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', deflateSync(Buffer.from([0, 255, 0, 0, 0, 0, 255]))), chunk('IEND', Buffer.alloc(0))]));
}
async function addImage(user: SignedInUser, id: string): Promise<string> {
  const response = await user.as(`/api/v1/decks/${id}/images?filename=dot.png`, { method: 'POST', body: png() as Uint8Array<ArrayBuffer> });
  return ((await ok(response, 201)) as { src: string }).src;
}

describe('making and changing a deck', () => {
  it('creates from slides, a Markdown outline and a template, and refuses several at once', async () => {
    const made = await makeDeck({ theme: { preset: 'harbor' } });
    expect(made.slides.map((s: Json) => s.id)).toEqual(['s:cover', 's:costs', 's:skip']);
    const outline = await ok(await post(owner, '/api/v1/decks', { markdown: '# Plan\n\n## One\n\n- a\n- b\n\n## Two\n\ntext' }), 201);
    expect(outline.title).toBe('Plan');
    expect(outline.slides.length).toBeGreaterThanOrEqual(2);
    const fromTemplate = await ok(await post(owner, '/api/v1/decks', { template: 'deck_pitch', title: 'Ours' }), 201);
    expect(fromTemplate.title).toBe('Ours');
    expect((await post(owner, '/api/v1/decks', { markdown: '# x', template: 'deck_pitch' })).status).toBe(400);
  });

  it('applies a batch whole or not at all, and says what is wrong', async () => {
    const { id } = await makeDeck();
    const bad = await ok(await ops(owner, id, [{ op: 'rename', title: 'New' }, { op: 'delete_slide', id: 's:nope1' }]), 400);
    expect(JSON.stringify(bad)).toContain('s:nope1');
    expect((await state(owner, id)).deck.title).toBe('Harbour plan');
    const good = await ok(await ops(owner, id, [{ op: 'rename', title: 'New' }, { op: 'delete_slide', id: 's:costs' }]));
    expect(good.applied).toBe(2);
    const after = await state(owner, id);
    expect(after.deck.title).toBe('New');
    expect(after.revision).toBe(good.revision);
    expect((await ok(await owner.as(`/api/artifacts/${id}`))).title).toBe('New');
  });

  it('refuses a stale base_revision, changes nothing on dry_run, and does not repeat an idempotency_key', async () => {
    const made = await makeDeck();
    const add = [{ op: 'add_slide', layout: 'section', content: { title: 'More' } }];
    expect((await ok(await ops(owner, made.id, add, { dry_run: true }))).dry_run).toBe(true);
    expect((await state(owner, made.id)).deck.slides).toHaveLength(3);
    await ok(await ops(owner, made.id, add, { idempotency_key: 'k1' }));
    expect((await ok(await ops(owner, made.id, add, { idempotency_key: 'k1' }))).replayed).toBe(true);
    expect((await state(owner, made.id)).deck.slides).toHaveLength(4);
    expect((await ops(owner, made.id, add, { base_revision: made.revision })).status).toBe(409);
  });

  it('holds a commenter’s change as a suggestion the owner accepts', async () => {
    const { id } = await makeDeck();
    const commenter = await share(id, 'c@example.com', 'commenter');
    const change = [{ op: 'rename', title: 'Suggested' }];
    expect((await ops(commenter, id, change)).status).toBe(403);
    const held = await ok(await ops(commenter, id, change, { mode: 'suggest' }));
    expect((await state(owner, id)).deck.title).toBe('Harbour plan');
    expect((await state(owner, id)).deck.suggestions).toHaveLength(1);
    expect((await ops(commenter, id, [{ op: 'accept_suggestion', id: held.suggestion_id }])).status).toBe(403);
    await ok(await ops(owner, id, [{ op: 'accept_suggestion', id: held.suggestion_id }]));
    expect((await state(owner, id)).deck).toMatchObject({ title: 'Suggested', suggestions: [] });
  });

  it('copies a deck with its pictures into files of the copy', async () => {
    const { id } = await makeDeck();
    const src = await addImage(owner, id);
    await ok(await ops(owner, id, [{ op: 'add_element', slide: 's:cover', element: { type: 'image', id: 'e:pic1', props: { src, alt: 'Dot' } } }]));
    const viewer = await share(id, 'v@example.com', 'viewer');
    const copy = await ok(await post(viewer, `/api/v1/decks/${id}/duplicate`), 201);
    const deck = (await state(viewer, copy.id)).deck;
    const copied = deck.slides[0].elements.find((el: Json) => el.type === 'image').props.src as string;
    expect(copied).not.toBe(src);
    // It is the copy's own file: it outlives the original.
    expect((await owner.as(`/api/v1/decks/${id}?confirm=true`, { method: 'DELETE' })).status).toBe(200);
    expect((await viewer.as(copied)).status).toBe(200);
    // And a viewer's copy holds nothing a viewer could not see.
    expect(JSON.stringify(deck)).not.toMatch(/SECRETNOTE|HIDDENSLIDE/);
  });

  it('does not let a new deck use a picture its maker cannot see', async () => {
    const { id } = await makeDeck();
    const src = await addImage(owner, id);
    const stranger = await signIn(server, 'stranger@example.com');
    const response = await post(stranger, '/api/v1/decks', { title: 'Mine', slides: [{ layout: 'image_right', content: { title: 'x', image: { type: 'image', props: { src } } } }] });
    expect(response.status).toBe(400);
  });

  it('refuses a file that is not a picture', async () => {
    const { id } = await makeDeck();
    expect((await owner.as(`/api/v1/decks/${id}/images`, { method: 'POST', body: '<svg onload=alert(1)>' })).status).toBe(400);
  });
});

describe('what a viewer may have', () => {
  const SECRET = /SECRETNOTE|HIDDENSLIDE|Suggested thing/;

  async function sharedDeck() {
    const made = await makeDeck();
    await ok(await ops(owner, made.id, [{ op: 'rename', title: 'Suggested thing' }], { mode: 'suggest' }));
    return { made, viewer: await share(made.id, 'v@example.com', 'viewer') };
  }

  it('leaves notes, suggestions and skipped slides out of every way to read it', async () => {
    const { made, viewer } = await sharedDeck();
    const slug = made.url.split('/a/')[1] as string;
    for (const path of [
      `/api/v1/decks/${made.id}`,
      `/api/v1/decks/${made.id}?detail=outline`,
      `/api/v1/decks/${made.id}/state`,
      `/api/artifacts/${made.id}`,
      `/api/artifacts/by-slug/${slug}`,
      `/a/${slug}/content`,
      `/api/artifacts/${made.id}/export?format=md`,
      `/api/artifacts/${made.id}/export?format=html`,
    ]) {
      const response = await viewer.as(path);
      const text = await response.text();
      expect(response.status, path).toBe(200);
      expect(text, path).toContain('Costs fell');
      expect(text, path).not.toMatch(SECRET);
    }
    const file = await viewer.as(`/api/artifacts/${made.id}/export?format=pptx`);
    const zip = await JSZip.loadAsync(await file.arrayBuffer());
    const everything = (await Promise.all(zip.file(/\.xml$/).map((entry) => entry.async('string')))).join('\n');
    expect(everything).toContain('Costs fell');
    expect(everything).not.toMatch(SECRET);
    // The owner does get them.
    expect(await (await owner.as(`/api/v1/decks/${made.id}/state`)).text()).toMatch(/SECRETNOTE/);
  });

  it('does not find what a viewer cannot see by searching for it', async () => {
    const { made, viewer } = await sharedDeck();
    const search = async (user: SignedInUser, q: string) => ((await ok(await user.as(`/api/search?q=${q}`))).results as Json[]).map((hit) => hit.id);
    expect(await search(viewer, 'Costs')).toContain(made.id);
    for (const q of ['SECRETNOTE', 'HIDDENSLIDE']) expect(await search(viewer, q)).toEqual([]);
    expect(await search(owner, 'SECRETNOTE')).toContain(made.id);
    // The stored structure is not words anybody wrote.
    expect(await search(owner, 'series')).toEqual([]);
  });

  it('refuses history, and lists only the files that show', async () => {
    const { made, viewer } = await sharedDeck();
    const src = await addImage(owner, made.id);
    await ok(await ops(owner, made.id, [{ op: 'add_element', slide: 's:skip', element: { type: 'image', props: { src } } }]));
    expect((await viewer.as(`/api/v1/decks/${made.id}/versions`)).status).toBe(403);
    expect((await viewer.as(`/api/v1/decks/${made.id}/versions/1`)).status).toBe(403);
    await contextOf(server.app).realtime.flush?.(made.id);
    expect((await ok(await viewer.as(`/api/artifacts/${made.id}/assets`))).assets).toEqual([]);
  });

  it('keeps a link preview to what the public can read', async () => {
    const { made } = await sharedDeck();
    await ok(await post(owner, `/api/artifacts/${made.id}/sharing/public`, { isPublic: true }).then((r) => (r.status === 404 ? owner.as(`/api/artifacts/${made.id}/sharing/public`, { ...jsonBody({ isPublic: true }), method: 'PUT' }) : r)));
    const signedOut = await server.request(`/api/v1/decks/${made.id}/state`);
    expect(await signedOut.text()).not.toMatch(SECRET);
  });
});

describe('the live connection', () => {
  let http: HttpServer;
  const open: HocuspocusProvider[] = [];
  beforeEach(async () => {
    http = await new Promise<HttpServer>((resolve) => {
      const started = serve({ fetch: server.app.fetch, port: 0, hostname: '127.0.0.1' }, () => resolve(started as HttpServer)) as HttpServer;
    });
    realtimeOf(server.app).attach(http);
  });
  afterEach(async () => {
    for (const provider of open.splice(0)) provider.destroy();
    // First, or closing the HTTP server waits for its open sockets.
    await realtimeOf(server.app).close();
    http.closeAllConnections();
    await new Promise<void>((resolve) => http.close(() => resolve()));
  });

  async function connect(as: SignedInUser, id: string): Promise<{ document: Y.Doc; synced: boolean }> {
    class CookieSocket extends WebSocket {
      constructor(url: string, protocols?: string | string[]) {
        super(url, protocols, { headers: { Cookie: as.sessionCookie } });
      }
    }
    const document = new Y.Doc();
    return new Promise((resolve) => {
      const provider = new HocuspocusProvider({
        websocketProvider: new HocuspocusProviderWebsocket({ url: `ws://127.0.0.1:${(http.address() as AddressInfo).port}/realtime`, WebSocketPolyfill: CookieSocket, maxAttempts: 1 }),
        name: id,
        document,
        token: 'cookie',
        onSynced: () => resolve({ document, synced: true }),
        onAuthenticationFailed: () => resolve({ document, synced: false }),
      });
      provider.attach();
      open.push(provider);
    });
  }

  it('lets editors in, turns viewers away, and keeps commenters from changing anything', async () => {
    const { id } = await makeDeck();
    const [viewer, commenter, editor] = [await share(id, 'v@example.com', 'viewer'), await share(id, 'c@example.com', 'commenter'), await share(id, 'e@example.com', 'editor')];
    const refused = await connect(viewer, id);
    expect(refused.synced).toBe(false);
    expect(yDocToDeck(refused.document).slides).toHaveLength(0);

    const editing = await connect(editor, id);
    const author = { id: 'u', kind: 'user' as const, name: 'E' };
    applyOps(editing.document, [{ op: 'rename', title: 'Typed live' }], { mode: 'direct', author });
    await expect.poll(async () => (await state(owner, id)).deck.title).toBe('Typed live');

    const watching = await connect(commenter, id);
    expect(watching.synced).toBe(true);
    applyOps(watching.document, [{ op: 'rename', title: 'Not allowed' }], { mode: 'direct', author });
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect((await state(owner, id)).deck.title).toBe('Typed live');
  });
});

describe('history, templates and brands', () => {
  it('labels, lists and restores versions', async () => {
    const { id } = await makeDeck();
    const labelled = await ok(await post(owner, `/api/v1/decks/${id}/versions/label`, { label: 'Before' }));
    await ok(await ops(owner, id, [{ op: 'delete_slide', id: 's:cover' }]));
    await ok(await ops(owner, id, [{ op: 'rename', title: 'Waiting' }], { mode: 'suggest' }));
    expect((await ok(await owner.as(`/api/v1/decks/${id}/versions/${labelled.version.version}`))).deck.slides).toHaveLength(3);
    await ok(await post(owner, `/api/v1/decks/${id}/versions/${labelled.version.version}/restore`));
    const { deck } = await state(owner, id);
    expect(deck.slides.map((s: Json) => s.id)).toEqual(['s:cover', 's:costs', 's:skip']);
    expect(deck.suggestions).toHaveLength(1);
    const { versions } = await ok(await owner.as(`/api/v1/decks/${id}/versions`));
    expect(versions[0].label).toMatch(/^Restored version/);
  });

  it('keeps deck templates apart from doc templates', async () => {
    const { id } = await makeDeck();
    const saved = await ok(await post(owner, `/api/v1/decks/${id}/template`, { title: 'House style' }), 201);
    const gallery = (await ok(await owner.as('/api/v1/decks/templates'))).templates as Json[];
    expect(gallery.length).toBeGreaterThan(5);
    expect(gallery.find((t) => t.id === saved.id)).toMatchObject({ title: 'House style', source: 'personal' });
    expect(JSON.stringify(await ok(await owner.as('/api/templates')))).not.toContain(saved.id);
    expect((await post(owner, `/api/templates/${saved.id}/use`)).status).toBe(404);
    const other = await signIn(server, 'other@example.com');
    expect((await post(other, '/api/v1/decks', { template: saved.id })).status).toBe(404);
    await ok(await post(owner, '/api/v1/decks', { template: saved.id }), 201);
    expect((await owner.as(`/api/v1/decks/templates/${saved.id}`, { method: 'DELETE' })).status).toBe(204);
  });

  it('applies a brand as a readable theme', async () => {
    const { id } = await makeDeck();
    const brand = await ok(await post(owner, '/api/brands', { name: 'Acme', color: '#FFD400', font: 'serif', footerText: 'Acme Ltd' }), 201);
    await ok(await post(owner, `/api/v1/decks/${id}/brand`, { brand_id: brand.id }));
    const { deck } = await state(owner, id);
    expect(deck.theme).toMatchObject({ heading_font: 'serif', colors: { cover_background: '#ffd400', cover_text: '#111111' } });
    expect(deck.settings.footer).toBe('Acme Ltd');
  });
});

describe('comments and the AI', () => {
  const comment = (user: SignedInUser, id: string, position?: unknown, body = 'Look here') => post(user, `/api/artifacts/${id}/comments`, { body, ...(position ? { position } : {}) });

  it('anchors to a slide or an object, follows it, and says when it is gone', async () => {
    const { id } = await makeDeck();
    await ok(await comment(owner, id, { slideId: 's:cover' }), 201);
    await ok(await comment(owner, id, { slideId: 's:costs', elementId: 'e:chart1' }), 201);
    expect((await comment(owner, id, { slideId: 's:none1' })).status).toBe(400);
    await ok(await ops(owner, id, [{ op: 'delete_slide', id: 's:cover' }]));
    const { threads } = await ok(await owner.as(`/api/artifacts/${id}/comments`));
    const by = (slide: string) => (threads as Json[]).find((t) => t.anchor.slideId === slide);
    expect(by('s:costs')).toMatchObject({ anchorLost: false, anchor: { kind: 'slide', elementId: 'e:chart1' } });
    expect(by('s:cover')).toMatchObject({ anchorLost: true, anchor: { snippet: 'Harbour plan' } });
  });

  it('answers @AI in a thread and places its change as a suggestion on it', async () => {
    const { id } = await makeDeck();
    answers = [{ toolInput: { reply: 'Shorter now.', ops: [{ op: 'rename', title: 'Harbour' }] } }];
    const thread = await ok(await comment(owner, id, { slideId: 's:cover' }, 'Shorten the title'), 201);
    await ok(await post(owner, `/api/comments/threads/${thread.id}/ai`, { to: 'ai' }));
    await contextOf(server.app).responder.idle();
    const { deck } = await state(owner, id);
    expect(deck.title).toBe('Harbour plan');
    expect(deck.suggestions[0]).toMatchObject({ thread_id: thread.id, author: { kind: 'ai' } });
    expect(JSON.stringify(await ok(await owner.as(`/api/artifacts/${id}/comments`)))).toContain('Shorter now.');
  });

  it('composes a new deck, retrying once with the exact errors', async () => {
    answers = [
      { toolInput: { title: 'Launch', ops: [{ op: 'add_slide', layout: 'nope' }] } },
      { toolInput: { title: 'Launch', ops: [{ op: 'add_slide', layout: 'title', content: { title: 'Launch' } }] } },
    ];
    const made = await ok(await post(owner, '/api/v1/decks/compose', { intent: 'A launch deck', apply: true }));
    expect(made).toMatchObject({ dry_run: false, attempts: 2, title: 'Launch' });
    expect(calls[1]!.prompt).toContain('layout');
    expect((await state(owner, made.deck)).deck.slides).toHaveLength(1);
  });

  it('keeps to the chosen slides, and suggests rather than edits', async () => {
    const { id } = await makeDeck();
    const outside = { toolInput: { ops: [{ op: 'delete_slide', id: 's:cover' }] } };
    answers = [outside, outside];
    expect((await post(owner, `/api/v1/decks/${id}/compose`, { intent: 'x', slides: ['s:costs'], apply: true })).status).toBe(400);
    answers = [{ toolInput: { ops: [{ op: 'set_notes', slide: 's:costs', notes: 'Say why' }] } }];
    const placed = await ok(await post(owner, `/api/v1/decks/${id}/compose`, { intent: 'x', slides: ['s:costs'], apply: true }));
    expect(placed.mode).toBe('suggest');
    expect((await state(owner, id)).deck.suggestions).toHaveLength(1);
  });
});

describe('files in and out', () => {
  it('exports PowerPoint that imports back with the same words, chart, notes and skipped slide', async () => {
    const { id } = await makeDeck();
    const src = await addImage(owner, id);
    await ok(await ops(owner, id, [{ op: 'add_element', slide: 's:cover', element: { type: 'image', props: { src, alt: 'Dot' } } }]));
    const file = await owner.as(`/api/artifacts/${id}/export?format=pptx`);
    expect(file.headers.get('content-disposition')).toContain('Harbour plan.pptx');
    const bytes = new Uint8Array(await file.arrayBuffer());
    const back = await ok(await owner.as('/api/import?filename=Harbour.pptx', { method: 'POST', body: bytes }), 201);
    expect(back.artifact.type).toBe('deck');
    expect(back.report.counts).toMatchObject({ slides: 3, images: 1, charts: 1 });
    const { deck } = await state(owner, back.artifact.id);
    expect(deck.title).toBe('Harbour plan');
    expect(deck.slides[0].notes).toContain('SECRETNOTE');
    expect(deck.slides[2].hidden).toBe(true);
    const chart = deck.slides[1].elements.find((el: Json) => el.type === 'chart');
    expect(chart.props).toMatchObject({ kind: 'bar', categories: ['Q1', 'Q2'], series: [{ name: 'Cost', values: [9, 7] }] });
    const picture = deck.slides[0].elements.find((el: Json) => el.type === 'image');
    expect((await owner.as(picture.props.src)).status).toBe(200);
  });

  it('takes bullets and size from the slide master, and reports what it leaves out', async () => {
    const xmlns = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';
    const rel = (id: string, type: string, target: string) => `<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${type}" Target="${target}"/>`;
    const rels = (...list: string[]) => `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${list.join('')}</Relationships>`;
    const body = (xfrm: string, text: string) => `<p:sp><p:nvSpPr><p:cNvPr id="2" name="b"/><p:cNvSpPr/><p:nvPr><p:ph idx="1"/></p:nvPr></p:nvSpPr><p:spPr>${xfrm}</p:spPr>${text}</p:sp>`;
    const zip = new JSZip();
    zip.file('_rels/.rels', rels(rel('r1', 'officeDocument', 'ppt/presentation.xml')));
    zip.file('ppt/presentation.xml', `<p:presentation ${xmlns}><p:sldIdLst><p:sldId id="256" r:id="r1"/></p:sldIdLst><p:sldSz cx="12192000" cy="6858000"/></p:presentation>`);
    zip.file('ppt/_rels/presentation.xml.rels', rels(rel('r1', 'slide', 'slides/slide1.xml')));
    zip.file('ppt/slides/slide1.xml', `<p:sld ${xmlns}><p:cSld><p:spTree>${body('', '<p:txBody><a:bodyPr/><a:p><a:r><a:t>First</a:t></a:r></a:p><a:p><a:pPr lvl="1"/><a:r><a:t>Nested</a:t></a:r></a:p></p:txBody>')}<p:graphicFrame><p:xfrm><a:off x="0" y="0"/><a:ext cx="9" cy="9"/></p:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/diagram"/></a:graphic></p:graphicFrame></p:spTree></p:cSld><p:timing/></p:sld>`);
    zip.file('ppt/slides/_rels/slide1.xml.rels', rels(rel('r1', 'slideLayout', '../slideLayouts/slideLayout1.xml')));
    zip.file('ppt/slideLayouts/slideLayout1.xml', `<p:sldLayout ${xmlns}><p:cSld><p:spTree>${body('<a:xfrm><a:off x="1219200" y="685800"/><a:ext cx="6096000" cy="3429000"/></a:xfrm>', '')}</p:spTree></p:cSld></p:sldLayout>`);
    zip.file('ppt/slideLayouts/_rels/slideLayout1.xml.rels', rels(rel('r1', 'slideMaster', '../slideMasters/slideMaster1.xml')));
    zip.file('ppt/slideMasters/slideMaster1.xml', `<p:sldMaster ${xmlns}><p:cSld><p:spTree/></p:cSld><p:txStyles><p:bodyStyle><a:lvl1pPr><a:buChar char="•"/><a:defRPr sz="2800"/></a:lvl1pPr><a:lvl2pPr><a:buChar char="–"/><a:defRPr sz="2800"/></a:lvl2pPr></p:bodyStyle></p:txStyles></p:sldMaster>`);
    const bytes = await zip.generateAsync({ type: 'uint8array' });
    const { artifact, report } = await ok(await owner.as('/api/import?filename=Board.pptx', { method: 'POST', body: bytes as Uint8Array<ArrayBuffer> }), 201);
    expect(artifact.title).toBe('Board');
    expect(report.changes.map((c: Json) => c.what)).toEqual(expect.arrayContaining(['SmartArt', 'Animations']));
    const [element] = (await state(owner, artifact.id)).deck.slides[0].elements;
    expect(element).toMatchObject({ type: 'text', props: { text: '- First\n  - Nested' }, frame: { x: 192, y: 108, w: 960, h: 540 }, style: { size: 56 } });
  });

  it('leaves nothing behind when a file is damaged or is not a presentation', async () => {
    const before = (await ok(await owner.as('/api/artifacts'))).artifacts.length;
    const docx = new JSZip();
    docx.file('word/document.xml', '<x/>');
    for (const bytes of [new Uint8Array([1, 2, 3]), await docx.generateAsync({ type: 'uint8array' })]) {
      const response = await owner.as('/api/import?filename=bad.pptx', { method: 'POST', body: bytes as Uint8Array<ArrayBuffer> });
      expect(response.status).toBe(400);
    }
    expect((await ok(await owner.as('/api/artifacts'))).artifacts).toHaveLength(before);
  });

  it('imports Markdown as slides when asked, and Google Slides from a public link', async () => {
    const outline = await ok(await owner.as('/api/import?filename=talk.md&as=deck', { method: 'POST', body: '# Talk\n\n## One\n\nHello' }), 201);
    expect(outline.artifact).toMatchObject({ type: 'deck', title: 'Talk' });
    const id = 'A'.repeat(30);
    expect(googleSlidesId(`https://docs.google.com/presentation/d/${id}/edit#slide=1`)).toBe(id);
    expect(googleSlidesId(`https://evil.example/presentation/d/${id}/edit`)).toBeNull();
    const { id: source } = await makeDeck();
    const pptx = await (await owner.as(`/api/artifacts/${source}/export?format=pptx`)).arrayBuffer();
    const context = contextOf(server.app);
    const caller = sessionCaller(context.auth.findUserById(owner.id)!);
    const asked: string[] = [];
    const google = (async (url: string) => {
      asked.push(url);
      return new Response(pptx, { headers: { 'content-type': 'application/vnd.openxmlformats-officedocument.presentationml.presentation' } });
    }) as unknown as typeof fetch;
    const result = await importGoogleSlides(context, caller, id, null, google);
    expect(asked).toEqual([`https://docs.google.com/presentation/d/${id}/export/pptx`]);
    expect(result.report.counts.slides).toBe(3);
    const privateOne = (async () => new Response(null, { status: 302, headers: { location: 'https://accounts.google.com/signin' } })) as unknown as typeof fetch;
    await expect(importGoogleSlides(context, caller, id, null, privateOne)).rejects.toThrow(/anyone with the link/);
  });

  it('refuses a format a deck does not have', async () => {
    const { id } = await makeDeck();
    expect((await owner.as(`/api/artifacts/${id}/export?format=docx`)).status).toBe(400);
  });
});

describe('over MCP', () => {
  async function call(token: string, name: string, args: Record<string, unknown>) {
    const response = await server.request('/mcp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
    });
    const { result } = (await response.json()) as { result: { content: { text: string }[]; isError?: boolean } };
    return { text: result.content.map((part) => part.text).join('\n'), isError: result.isError === true };
  }

  it('makes a deck, edits it directly, adds a picture, and only suggests on somebody else’s', async () => {
    const { token } = await ok(await post(owner, '/api/auth/mcp-tokens', { label: 'Agent' }), 201);
    expect((await call(token, 'deck_guide', {})).text).toContain('title_content');
    const made = JSON.parse((await call(token, 'create_deck', { title: 'By agent', slides: SLIDES })).text) as Json;
    const picture = JSON.parse((await call(token, 'add_deck_image', { deck: made.url, data: Buffer.from(png()).toString('base64') })).text) as Json;
    const edited = await call(token, 'edit_deck', { deck: made.id, mode: 'direct', ops: [{ op: 'add_element', slide: 's:cover', element: { type: 'image', props: { src: picture.src } } }] });
    expect(edited.isError, edited.text).toBe(false);
    const wrong = await call(token, 'edit_deck', { deck: made.id, mode: 'direct', ops: [{ op: 'set_txt', id: 'e:x123' }] });
    expect(wrong).toMatchObject({ isError: true });
    expect(wrong.text).toContain('set_text');
    const theirs = await makeDeck();
    expect((await call(token, 'edit_deck', { deck: theirs.id, mode: 'direct', ops: [{ op: 'rename', title: 'x' }] })).isError).toBe(true);
    expect((await call(token, 'edit_deck', { deck: theirs.id, ops: [{ op: 'rename', title: 'x' }] })).isError).toBe(false);
    expect((await call(token, 'delete_deck', { deck: made.id, confirm: true })).isError).toBe(true);
  });
});
