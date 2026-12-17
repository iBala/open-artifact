/**
 * An open socket keeps no access its person has lost. Signing out, a session
 * revoked from another browser, a closed account, an expired link, losing a
 * parent page's share: each ends the live connection, not only the next one.
 * And a doc's owner out of storage cannot have it grown from a socket.
 */

import { describe, it, expect, afterEach, vi } from 'vitest';
import type { Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { serve } from '@hono/node-server';
import WebSocket from 'ws';
import * as Y from 'yjs';
import { eq } from 'drizzle-orm';
import { HocuspocusProvider, HocuspocusProviderWebsocket } from '@hocuspocus/provider';
import { applyMarkdownToYDoc, docToMarkdown, yDocToDoc } from '@open-artifact/doc';
import { contextOf, realtimeOf } from '../src/http/app.js';
import { artifacts, artifactYdocs } from '../src/db/schema.js';
import { createTestServer, signIn, jsonBody, type TestServer, type SignedInUser } from './helpers/server.js';

let server: TestServer;
let http: HttpServer;
let port: number;
const open: HocuspocusProvider[] = [];

async function start(env: Record<string, string> = {}): Promise<void> {
  server = createTestServer({ SIGNUP_MODE: 'open', ...env });
  http = await new Promise<HttpServer>((resolve) => {
    const started = serve({ fetch: server.app.fetch, port: 0, hostname: '127.0.0.1' }, () =>
      resolve(started as HttpServer),
    ) as HttpServer;
  });
  port = (http.address() as AddressInfo).port;
  realtimeOf(server.app).attach(http);
}

afterEach(async () => {
  for (const provider of open.splice(0)) provider.destroy();
  await realtimeOf(server.app).close();
  http.closeAllConnections();
  await new Promise<void>((resolve) => http.close(() => resolve()));
  server.close();
});

function connect(as: SignedInUser | null, name: string) {
  const cookie = as?.sessionCookie;
  class CookieSocket extends WebSocket {
    constructor(url: string, protocols?: string | string[]) {
      super(url, protocols, cookie ? { headers: { Cookie: cookie } } : {});
    }
  }
  const document = new Y.Doc();
  let closes = 0;
  const failures: string[] = [];
  const provider = new HocuspocusProvider({
    websocketProvider: new HocuspocusProviderWebsocket({
      url: `ws://127.0.0.1:${port}/realtime`,
      WebSocketPolyfill: CookieSocket,
      maxAttempts: 1,
    }),
    name,
    document,
    token: 'cookie',
    onAuthenticationFailed: ({ reason }) => {
      failures.push(reason);
    },
    onClose: () => {
      closes += 1;
    },
  });
  open.push(provider);
  provider.attach();
  const synced = new Promise<void>((resolve) => provider.on('synced', () => resolve()));
  return { document, synced, closes: () => closes, failures };
}

async function until(check: () => boolean, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error('timed out waiting');
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

const put = (body: unknown): RequestInit => ({
  method: 'PUT',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

describe('an open connection loses what its person loses', () => {
  it('ends when that browser signs out, and leaves their other browsers alone', async () => {
    await start();
    const owner = await signIn(server, 'owner@example.com');
    const other = await signIn(server, 'owner@example.com');
    const doc = await owner.publish({ type: 'doc', content: '# Plan\n\nDraft.' });
    const tab = connect(owner, doc.id);
    const otherTab = connect(other, doc.id);
    await Promise.all([tab.synced, otherTab.synced]);

    await owner.as('/api/auth/sign-out', { method: 'POST' });
    await until(() => tab.closes() > 0);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(otherTab.closes()).toBe(0);
  });

  it('ends when the session is revoked from another browser', async () => {
    await start();
    const owner = await signIn(server, 'owner@example.com');
    const laptop = await signIn(server, 'owner@example.com');
    const doc = await owner.publish({ type: 'doc', content: '# Plan\n\nDraft.' });
    const tab = connect(laptop, doc.id);
    await tab.synced;

    const sessions = (await (await owner.as('/api/auth/sessions')).json()) as {
      sessions: { id: string; isCurrent: boolean }[];
    };
    const victim = sessions.sessions.find((session) => !session.isCurrent)!;
    expect((await owner.as(`/api/auth/sessions/${victim.id}`, { method: 'DELETE' })).status).toBe(204);
    await until(() => tab.closes() > 0);
  });

  it('ends when the account is closed', async () => {
    await start();
    const owner = await signIn(server, 'owner@example.com');
    const reader = await signIn(server, 'reader@example.com');
    const doc = await owner.publish({ type: 'doc', content: '# Plan\n\nDraft.' });
    await owner.as(`/api/artifacts/${doc.id}/sharing/people`, jsonBody({ email: 'reader@example.com' }));
    const tab = connect(reader, doc.id);
    await tab.synced;

    expect((await reader.as('/api/auth/account?confirm=true', { method: 'DELETE' })).status).toBe(204);
    await until(() => tab.closes() > 0);
  });

  it('ends for a public reader once the link expires', async () => {
    await start();
    const owner = await signIn(server, 'owner@example.com');
    const doc = await owner.publish({ type: 'doc', content: '# Plan\n\nDraft.' });
    await owner.as(`/api/artifacts/${doc.id}/sharing/public`, put({ isPublic: true }));
    const stranger = connect(null, doc.id);
    const mine = connect(owner, doc.id);
    await Promise.all([stranger.synced, mine.synced]);

    server.database.db
      .update(artifacts)
      .set({ expiresAt: '2000-01-01T00:00:00.000Z' })
      .where(eq(artifacts.id, doc.id))
      .run();
    realtimeOf(server.app).revalidate();
    await until(() => stranger.closes() > 0);
    // The owner reaches their own doc whatever the link says.
    expect(mine.closes()).toBe(0);
  });

  it('ends on a sub-page when the parent page stops being shared', async () => {
    await start();
    const owner = await signIn(server, 'owner@example.com');
    const editor = await signIn(server, 'editor@example.com');
    const parent = await owner.publish({ type: 'doc', content: '# Parent\n\nTop.' });
    const child = (await (await owner.as(`/api/artifacts/${parent.id}/subpages`, jsonBody({ title: 'Child' }))).json()) as {
      id: string;
    };
    await owner.as(`/api/artifacts/${parent.id}/sharing/people`, jsonBody({ email: 'editor@example.com', role: 'editor' }));
    const tab = connect(editor, child.id);
    await tab.synced;

    await owner.as(`/api/artifacts/${parent.id}/sharing/people/editor%40example.com`, { method: 'DELETE' });
    await until(() => tab.closes() > 0);
    const again = connect(editor, child.id);
    await until(() => again.failures.length > 0);
  });

  it('ends on a sub-page when its parent is deleted', async () => {
    await start();
    const owner = await signIn(server, 'owner@example.com');
    const editor = await signIn(server, 'editor@example.com');
    const parent = await owner.publish({ type: 'doc', content: '# Parent\n\nTop.' });
    const child = (await (await owner.as(`/api/artifacts/${parent.id}/subpages`, jsonBody({ title: 'Child' }))).json()) as {
      id: string;
    };
    await owner.as(`/api/artifacts/${parent.id}/sharing/people`, jsonBody({ email: 'editor@example.com', role: 'editor' }));
    const tab = connect(editor, child.id);
    await tab.synced;

    await owner.as(`/api/artifacts/${parent.id}?confirm=true`, { method: 'DELETE' });
    await until(() => tab.closes() > 0);
  });

  it('stores nothing, and throws nothing, for a doc deleted with unsaved edits open', async () => {
    await start();
    const owner = await signIn(server, 'owner@example.com');
    const doc = await owner.publish({ type: 'doc', content: '# Plan\n\nShip it.' });
    const tab = connect(owner, doc.id);
    await tab.synced;
    applyMarkdownToYDoc(tab.document, '# Plan\n\nShip it today.');
    await until(() => docToMarkdown(realtimeOf(server.app).readDoc(doc.id)).includes('today'));

    // Hocuspocus catches a failed store, logs it, and keeps the doc in memory.
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      await owner.as(`/api/artifacts/${doc.id}?confirm=true`, { method: 'DELETE' });
      await until(() => tab.closes() > 0);
      await realtimeOf(server.app).close();
      expect(logged.mock.calls.flat().map(String).join('\n')).not.toMatch(/FOREIGN KEY|storeDocumentHooks/);
    } finally {
      logged.mockRestore();
    }
    const rows = contextOf(server.app).database.db.select().from(artifactYdocs).where(eq(artifactYdocs.artifactId, doc.id)).all();
    expect(rows).toEqual([]);
  });
});

describe('storage limits on a live doc', () => {
  it('refuses a large paste once the owner is out of storage, and still takes small edits', async () => {
    await start({ MAX_STORAGE_BYTES_PER_USER: '2048' });
    const owner = await signIn(server, 'owner@example.com');
    const doc = await owner.publish({ type: 'doc', content: '# Plan\n\nDraft.' });
    const tab = connect(owner, doc.id);
    await tab.synced;

    // Taking the doc past the allowance is noticed when it is stored.
    applyMarkdownToYDoc(tab.document, `# Plan\n\nDraft.\n\n${'a'.repeat(3000)}`, 'test');
    await new Promise((resolve) => setTimeout(resolve, 200));
    await realtimeOf(server.app).flush();

    // A small edit still lands, so they can work their way back under.
    const live = realtimeOf(server.app).hocuspocus.documents.get(doc.id)!;
    tab.document.transact(() => {
      const text = tab.document.getXmlFragment('default').toArray()[1] as Y.XmlElement;
      (text.toArray()[0] as Y.XmlText).insert(0, 'New ');
    });
    await until(() => docToMarkdown(yDocToDoc(live)).includes('New Draft.'));
    expect(tab.closes()).toBe(0);

    // A big paste is refused and never reaches anybody's copy.
    tab.document.transact(() => {
      const text = tab.document.getXmlFragment('default').toArray()[1] as Y.XmlElement;
      (text.toArray()[0] as Y.XmlText).insert(0, 'b'.repeat(3000));
    });
    await until(() => tab.closes() > 0);
    expect(docToMarkdown(yDocToDoc(live))).not.toContain('bbbb');
  });
});
