/**
 * Live editing over a real websocket: a real HTTP server, the real Hocuspocus
 * provider a browser uses, and the session cookie a browser would send.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import type { Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { serve } from '@hono/node-server';
import WebSocket from 'ws';
import * as Y from 'yjs';
import { HocuspocusProvider, HocuspocusProviderWebsocket } from '@hocuspocus/provider';
import { applyMarkdownToYDoc, docToMarkdown, yDocToDoc } from '@open-artifact/doc';
import { eq } from 'drizzle-orm';
import { realtimeOf } from '../src/http/app.js';
import { artifactVersions, artifactYdocs } from '../src/db/schema.js';
import {
  createTestServer,
  signIn,
  jsonBody,
  type TestServer,
  type SignedInUser,
  type PublishedArtifact,
} from './helpers/server.js';

let server: TestServer;
let http: HttpServer;
let port: number;
let owner: SignedInUser;
let doc: PublishedArtifact;
const open: HocuspocusProvider[] = [];

beforeEach(async () => {
  server = createTestServer({ SIGNUP_MODE: 'open' });
  http = await new Promise<HttpServer>((resolve) => {
    const started = serve({ fetch: server.app.fetch, port: 0, hostname: '127.0.0.1' }, () =>
      resolve(started as HttpServer),
    ) as HttpServer;
  });
  port = (http.address() as AddressInfo).port;
  realtimeOf(server.app).attach(http);

  owner = await signIn(server, 'owner@example.com');
  doc = await owner.publish({ type: 'doc', content: '# Plan\n\nFirst draft.' });
});

afterEach(async () => {
  for (const provider of open.splice(0)) provider.destroy();
  await realtimeOf(server.app).close();
  http.closeAllConnections();
  await new Promise<void>((resolve) => http.close(() => resolve()));
  server.close();
});

/** A browser tab, signed in as this person (or nobody), editing this doc. */
function connect(as: SignedInUser | null, name = doc.id) {
  const cookie = as?.sessionCookie;
  class CookieSocket extends WebSocket {
    constructor(url: string, protocols?: string | string[]) {
      super(url, protocols, cookie ? { headers: { Cookie: cookie } } : {});
    }
  }
  const document = new Y.Doc();
  const failures: string[] = [];
  let closes = 0;
  const websocketProvider = new HocuspocusProviderWebsocket({
    url: `ws://127.0.0.1:${port}/realtime`,
    WebSocketPolyfill: CookieSocket,
    maxAttempts: 1,
  });
  let scope = '';
  const provider = new HocuspocusProvider({
    websocketProvider,
    name,
    document,
    token: 'cookie',
    onAuthenticated: ({ scope: granted }) => {
      scope = granted;
    },
    onAuthenticationFailed: ({ reason }) => {
      failures.push(reason);
    },
    onClose: () => {
      closes += 1;
    },
  });
  open.push(provider);
  // A shared websocket does not attach documents to itself.
  provider.attach();
  const synced = new Promise<void>((resolve) => {
    if (provider.isSynced) resolve();
    provider.on('synced', () => resolve());
  });
  return { document, provider, synced, failures, scope: () => scope, closes: () => closes };
}

async function until(check: () => boolean | Promise<boolean>, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error('timed out waiting');
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

const markdownOf = (document: Y.Doc) => docToMarkdown(yDocToDoc(document));
const snapshot = async () =>
  ((await (await owner.as(`/api/artifacts/${doc.id}`)).json()) as { content: string }).content;

describe('live editing', () => {
  it('seeds a new live doc from the Markdown it was created with', async () => {
    const tab = connect(owner);
    await tab.synced;
    expect(markdownOf(tab.document)).toContain('First draft.');
    expect(tab.scope()).toBe('read-write');
  });

  it('merges two editors and writes the result to the snapshot', async () => {
    const editor = await signIn(server, 'editor@example.com');
    await owner.as(`/api/artifacts/${doc.id}/sharing/people`, jsonBody({ email: 'editor@example.com', role: 'editor' }));

    const mine = connect(owner);
    const theirs = connect(editor);
    await Promise.all([mine.synced, theirs.synced]);

    applyMarkdownToYDoc(mine.document, '# Plan\n\nFirst draft.\n\nOwner adds a line.', 'test');
    await until(() => markdownOf(theirs.document).includes('Owner adds a line.'));

    // Stored after the debounce, then readable as plain Markdown by everything else.
    await realtimeOf(server.app).flush();
    await until(async () => (await snapshot()).includes('Owner adds a line.'));
  });

  it('keeps a viewer read-only, on the server, whatever their client sends', async () => {
    const viewer = await signIn(server, 'viewer@example.com');
    await owner.as(`/api/artifacts/${doc.id}/sharing/people`, jsonBody({ email: 'viewer@example.com', role: 'viewer' }));

    const reader = connect(viewer);
    const watcher = connect(owner);
    await Promise.all([reader.synced, watcher.synced]);
    expect(reader.scope()).toBe('readonly');

    // A modified client writes anyway. The server drops it.
    applyMarkdownToYDoc(reader.document, '# Defaced', 'test');
    await new Promise((resolve) => setTimeout(resolve, 300));
    await realtimeOf(server.app).flush();

    expect(markdownOf(watcher.document)).toContain('First draft.');
    expect(await snapshot()).not.toContain('Defaced');
  });

  it('refuses somebody who cannot open the doc, and somebody signed out', async () => {
    const stranger = await signIn(server, 'stranger@example.com');
    const theirs = connect(stranger);
    const nobody = connect(null);
    await until(() => theirs.failures.length > 0 && nobody.failures.length > 0);
  });

  it('refuses a document that is not a doc', async () => {
    const markdown = await owner.publish({ type: 'markdown', content: '# Old' });
    const tab = connect(owner, markdown.id);
    await until(() => tab.failures.length > 0);
  });

  it('cuts off somebody whose access is taken away', async () => {
    const editor = await signIn(server, 'editor@example.com');
    await owner.as(`/api/artifacts/${doc.id}/sharing/people`, jsonBody({ email: 'editor@example.com', role: 'editor' }));
    const tab = connect(editor);
    await tab.synced;

    await owner.as(`/api/artifacts/${doc.id}/sharing/people/editor%40example.com`, { method: 'DELETE' });
    // Their open connection is dropped, and coming back is refused.
    await until(() => tab.closes() > 0);
    const again = connect(editor);
    await until(() => again.failures.length > 0);
  });

  it('records a version once the doc goes quiet, not one per keystroke', async () => {
    const tab = connect(owner);
    await tab.synced;
    for (const line of ['One.', 'Two.', 'Three.']) {
      applyMarkdownToYDoc(tab.document, `# Plan\n\nFirst draft.\n\n${line}`, 'test');
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
    await realtimeOf(server.app).flush();

    const versions = server.database.db
      .select()
      .from(artifactVersions)
      .where(eq(artifactVersions.artifactId, doc.id))
      .all()
      .map((row) => row.version)
      .sort();
    expect(versions).toEqual([1, 2]);
    expect(await snapshot()).toContain('Three.');
  });

  it('merges an update from the API into the live doc, keeping the editor connected', async () => {
    const tab = connect(owner);
    await tab.synced;
    const response = await owner.as(`/api/artifacts/${doc.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: '# Plan\n\nFirst draft.\n\nFrom the CLI.', baseVersion: 1 }),
    });
    expect(response.status).toBe(200);
    await until(() => markdownOf(tab.document).includes('From the CLI.'));
    expect(tab.closes()).toBe(0);
  });

  it('writes every acknowledged change to disk when the server shuts down', async () => {
    const tab = connect(owner);
    await tab.synced;
    applyMarkdownToYDoc(tab.document, '# Plan\n\nFirst draft.\n\nTyped just before the restart.', 'test');
    // Acknowledged: the server has it, though no debounced store has run yet.
    await until(() => tab.provider.unsyncedChanges === 0);

    await realtimeOf(server.app).close(); // What SIGTERM runs, before the database closes.

    const stored = server.database.db
      .select()
      .from(artifactYdocs)
      .where(eq(artifactYdocs.artifactId, doc.id))
      .get();
    const restored = new Y.Doc();
    Y.applyUpdate(restored, new Uint8Array(stored!.state));
    expect(markdownOf(restored)).toContain('Typed just before the restart.');
  });
});
