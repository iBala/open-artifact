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

const suggestion = (authorId: string, id = 's1', authorName = 'C', authorKind = 'user') => ({
  suggestInsert: { id, authorId, authorKind, authorName, createdAt: '2026-12-17T00:00:00Z', threadId: null },
});

/** The commenter, as their account names them. */
const me = { id: 'u_c', name: 'C' };

function firstParagraph(document: Y.Doc): Y.XmlElement {
  return document
    .getXmlFragment('default')
    .toArray()
    .find((node) => node instanceof Y.XmlElement && node.nodeName === 'paragraph') as Y.XmlElement;
}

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
    expect(checkSuggestOnlyUpdate(doc, update, me)).toBeNull();
  });

  it('refuses a plain edit', () => {
    const doc = base();
    const update = updateFrom(doc, (copy) => paragraphText(copy).insert(4, ' now'));
    expect(checkSuggestOnlyUpdate(doc, update, me)).toMatch(/suggest/);
  });

  it('refuses a suggestion in somebody else’s name', () => {
    const doc = base();
    const update = updateFrom(doc, (copy) => paragraphText(copy).insert(4, ' now', suggestion('u_owner')));
    expect(checkSuggestOnlyUpdate(doc, update, me)).toMatch(/own name/);
  });

  it('refuses taking back somebody else’s suggestion, and allows taking back your own', () => {
    for (const [author, allowed] of [
      ['u_owner', false],
      ['u_c', true],
    ] as const) {
      const doc = base();
      paragraphText(doc).insert(4, ' now', suggestion(author));
      const update = updateFrom(doc, (copy) => paragraphText(copy).delete(4, 4));
      const problem = checkSuggestOnlyUpdate(doc, update, me);
      if (allowed) expect(problem).toBeNull();
      else expect(problem).toMatch(/editor/);
    }
  });
});

describe('checkSuggestOnlyUpdate, against a hostile client', () => {
  const base = () => docToYDoc(markdownToDoc('# Plan\n\nShip it.'));
  /** The doc with a pending suggestion from somebody else: the owner's, or the AI's. */
  const withTheirs = (authorId = 'u_owner', kind = 'user') => {
    const doc = base();
    paragraphText(doc).insert(4, ' now', suggestion(authorId, 's_theirs', 'Owner', kind));
    return doc;
  };

  it('refuses a new suggestion under somebody else’s name, or calling itself the AI', () => {
    const doc = base();
    const named = updateFrom(doc, (copy) => paragraphText(copy).insert(4, ' now', suggestion('u_c', 's1', 'The CEO')));
    expect(checkSuggestOnlyUpdate(doc, named, me)).toMatch(/own name/);
    const ai = updateFrom(doc, (copy) => paragraphText(copy).insert(4, ' now', suggestion('u_c', 's1', 'C', 'ai')));
    expect(checkSuggestOnlyUpdate(doc, ai, me)).toMatch(/own name/);
  });

  it('refuses adding text to somebody else’s suggestion', () => {
    const doc = withTheirs();
    const update = updateFrom(doc, (copy) =>
      paragraphText(copy).insert(8, ' please', suggestion('u_owner', 's_theirs', 'Owner')),
    );
    expect(checkSuggestOnlyUpdate(doc, update, me)).toMatch(/somebody else/);
  });

  it('refuses taking over somebody else’s suggestion, then deleting it', () => {
    const doc = withTheirs('ai', 'ai');
    const update = updateFrom(doc, (copy) => paragraphText(copy).format(4, 4, suggestion('u_c', 's_theirs', 'C')));
    expect(checkSuggestOnlyUpdate(doc, update, me)).not.toBeNull();
  });

  it('refuses one suggestion whose pieces name two authors', () => {
    const doc = base();
    const update = updateFrom(doc, (copy) => {
      paragraphText(copy).insert(4, ' now', suggestion('u_c', 's1', 'C'));
      paragraphText(copy).insert(0, 'Do ', suggestion('u_owner', 's1', 'Owner'));
    });
    expect(checkSuggestOnlyUpdate(doc, update, me)).not.toBeNull();
  });

  it('refuses changing a block’s id, which would orphan its comments', () => {
    const doc = base();
    const update = updateFrom(doc, (copy) => firstParagraph(copy).setAttribute('blockId', 'zzzz9999'));
    expect(checkSuggestOnlyUpdate(doc, update, me)).toMatch(/suggest/);
  });

  it('lets a block with no id be given one, as every editor does on load', () => {
    const doc = base();
    firstParagraph(doc).removeAttribute('blockId');
    const update = updateFrom(doc, (copy) => firstParagraph(copy).setAttribute('blockId', 'abcd1234'));
    expect(checkSuggestOnlyUpdate(doc, update, me)).toBeNull();
  });

  it('refuses writing anywhere but the doc', () => {
    const doc = base();
    const update = updateFrom(doc, (copy) => copy.getMap('elsewhere').set('payload', 'x'.repeat(1000)));
    expect(checkSuggestOnlyUpdate(doc, update, me)).toMatch(/suggest/);
  });

  it('refuses renaming their own suggestion to somebody else afterwards', () => {
    const doc = base();
    paragraphText(doc).insert(4, ' now', suggestion('u_c', 's_mine', 'C'));
    const renamed = updateFrom(doc, (copy) => paragraphText(copy).format(4, 4, suggestion('u_c', 's_mine', 'Admin')));
    expect(checkSuggestOnlyUpdate(doc, renamed, me)).toMatch(/own name/);
  });

  it('refuses changing the id of a block nested inside another', () => {
    const doc = docToYDoc(markdownToDoc('# Plan\n\n> Quoted point.\n\nShip it.'));
    const nested = (copy: Y.Doc): Y.XmlElement | undefined => {
      for (const node of copy.getXmlFragment('default').createTreeWalker(() => true)) {
        if (node instanceof Y.XmlElement && node.parent instanceof Y.XmlElement && node.nodeName === 'paragraph') return node;
      }
      return undefined;
    };
    // Only top-level blocks are given ids, but a nested one can carry one
    // (pasted in from elsewhere), and comments may be anchored to it.
    nested(doc)!.setAttribute('blockId', 'abcd1234');
    const update = updateFrom(doc, (copy) => nested(copy)!.setAttribute('blockId', 'zzzz9999'));
    expect(checkSuggestOnlyUpdate(doc, update, me)).toMatch(/suggest/);
  });

  it('still lets them extend and take back their own', () => {
    const doc = base();
    paragraphText(doc).insert(4, ' now', suggestion('u_c', 's_mine'));
    const extend = updateFrom(doc, (copy) => paragraphText(copy).insert(8, ' please', suggestion('u_c', 's_mine')));
    expect(checkSuggestOnlyUpdate(doc, extend, me)).toBeNull();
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

    paragraphText(theirs.document).insert(4, ' today', suggestion(commenter.id, 's1', 'c@example.com'));
    await settle();
    expect(JSON.stringify(yDocToDoc(mine.document))).toContain('suggestInsert');

    paragraphText(theirs.document).insert(0, 'Really ');
    await settle();
    expect(docToMarkdown(yDocToDoc(mine.document))).not.toContain('Really');
    const live = realtimeOf(server.app).hocuspocus.documents.get(docId)!;
    expect(docToMarkdown(yDocToDoc(live))).not.toContain('Really');
  });
});
