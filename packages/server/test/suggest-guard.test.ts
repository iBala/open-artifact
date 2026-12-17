/**
 * Commenters may only suggest. The guard is checked here on raw Yjs updates,
 * the way a hostile client would send them, and end to end over a socket.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import type { Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { serve } from '@hono/node-server';
import WebSocket from 'ws';
import * as Y from 'yjs';
import { HocuspocusProvider, HocuspocusProviderWebsocket } from '@hocuspocus/provider';
import { docToMarkdown, docToYDoc, markdownToDoc, yDocToDoc } from '@open-artifact/doc';
import { checkSuggestOnlyUpdate } from '../src/realtime/suggest-guard.js';
import { realtimeOf } from '../src/http/app.js';
import { createTestServer, signIn, jsonBody, type TestServer, type SignedInUser } from './helpers/server.js';

const suggestion = (authorId: string, id = 's1') => ({
  suggestInsert: { id, authorId, authorKind: 'user', authorName: 'C', createdAt: '2026-12-17T00:00:00Z', threadId: null },
});

/** The first paragraph's text, as y-prosemirror keeps it. */
function paragraphText(document: Y.Doc): Y.XmlText {
  const fragment = document.getXmlFragment('default');
  const paragraph = fragment.toArray().find((node) => node instanceof Y.XmlElement && node.nodeName === 'paragraph');
  return (paragraph as Y.XmlElement).toArray()[0] as Y.XmlText;
}

/** A change made on a copy of the doc, as the update a client would send. */
function updateFrom(base: Y.Doc, change: (copy: Y.Doc) => void): Uint8Array {
  const copy = new Y.Doc();
  Y.applyUpdate(copy, Y.encodeStateAsUpdate(base));
  const before = Y.encodeStateVector(copy);
  change(copy);
  return Y.encodeStateAsUpdate(copy, before);
}

describe('checkSuggestOnlyUpdate', () => {
  const base = () => docToYDoc(markdownToDoc('# Plan\n\nShip it.'));

  it('allows a suggestion in the person’s own name', () => {
    const doc = base();
    const update = updateFrom(doc, (copy) => paragraphText(copy).insert(4, ' now', suggestion('u_c')));
    expect(checkSuggestOnlyUpdate(doc, update, 'u_c')).toBeNull();
  });

  it('refuses a plain edit', () => {
    const doc = base();
    const update = updateFrom(doc, (copy) => paragraphText(copy).insert(4, ' now'));
    expect(checkSuggestOnlyUpdate(doc, update, 'u_c')).toMatch(/suggest/);
  });

  it('refuses a suggestion in somebody else’s name', () => {
    const doc = base();
    const update = updateFrom(doc, (copy) => paragraphText(copy).insert(4, ' now', suggestion('u_owner')));
    expect(checkSuggestOnlyUpdate(doc, update, 'u_c')).toMatch(/own name/);
  });

  it('refuses taking back somebody else’s suggestion, and allows taking back your own', () => {
    for (const [author, allowed] of [
      ['u_owner', false],
      ['u_c', true],
    ] as const) {
      const doc = base();
      paragraphText(doc).insert(4, ' now', suggestion(author));
      const update = updateFrom(doc, (copy) => paragraphText(copy).delete(4, 4));
      const problem = checkSuggestOnlyUpdate(doc, update, 'u_c');
      if (allowed) expect(problem).toBeNull();
      else expect(problem).toMatch(/editor/);
    }
  });
});

describe('a commenter’s connection', () => {
  let server: TestServer;
  let http: HttpServer;
  let port: number;
  let owner: SignedInUser;
  let docId: string;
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
    docId = (await owner.publish({ type: 'doc', content: '# Plan\n\nShip it.' })).id;
  });

  afterEach(async () => {
    for (const provider of open.splice(0)) provider.destroy();
    await realtimeOf(server.app).close();
    http.closeAllConnections();
    await new Promise<void>((resolve) => http.close(() => resolve()));
    server.close();
  });

  function connect(as: SignedInUser) {
    class CookieSocket extends WebSocket {
      constructor(url: string, protocols?: string | string[]) {
        super(url, protocols, { headers: { Cookie: as.sessionCookie } });
      }
    }
    const document = new Y.Doc();
    let scope = '';
    const websocketProvider = new HocuspocusProviderWebsocket({
      url: `ws://127.0.0.1:${port}/realtime`,
      WebSocketPolyfill: CookieSocket,
      maxAttempts: 1,
    });
    const provider = new HocuspocusProvider({
      websocketProvider,
      name: docId,
      document,
      token: 'cookie',
      onAuthenticated: ({ scope: granted }) => {
        scope = granted;
      },
    });
    open.push(provider);
    provider.attach();
    const synced = new Promise<void>((resolve) => provider.on('synced', () => resolve()));
    return { document, synced, scope: () => scope };
  }

  async function settle(ms = 300) {
    await new Promise((resolve) => setTimeout(resolve, ms));
  }

  it('lands suggestions for everybody and refuses plain edits', async () => {
    await owner.as(`/api/artifacts/${docId}/sharing/people`, jsonBody({ email: 'c@example.com', role: 'commenter' }));
    const commenter = await signIn(server, 'c@example.com');

    const mine = connect(owner);
    const theirs = connect(commenter);
    await Promise.all([mine.synced, theirs.synced]);
    expect(theirs.scope()).toBe('read-write');

    paragraphText(theirs.document).insert(4, ' today', suggestion(commenter.id));
    await settle();
    expect(JSON.stringify(yDocToDoc(mine.document))).toContain('suggestInsert');

    paragraphText(theirs.document).insert(0, 'Really ');
    await settle();
    expect(docToMarkdown(yDocToDoc(mine.document))).not.toContain('Really');
    const live = realtimeOf(server.app).hocuspocus.documents.get(docId)!;
    expect(docToMarkdown(yDocToDoc(live))).not.toContain('Really');
  });
});
