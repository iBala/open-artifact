/**
 * Live editing of docs.
 *
 * A doc's source of truth is a Yjs document. Hocuspocus runs it in this same
 * process: browsers connect over a websocket at /realtime, and every change
 * merges into one shared state. That state is stored in artifact_ydoc, and a
 * Markdown snapshot of it is written to the artifact's content, so everything
 * that reads text (titles, previews, the CLI, MCP, comments) keeps working.
 *
 * Access is decided per connection, per doc, by the same rules as every other
 * route: you need view access to connect, and anybody without edit access is
 * read-only on the server, so a modified client still cannot write. Changing
 * who can reach a doc drops its connections, and each one comes back under the
 * new rules or not at all.
 */

import type { IncomingMessage, Server as HttpServer } from 'node:http';
import type { Duplex } from 'node:stream';
import { Hocuspocus } from '@hocuspocus/server';
import { WebSocketServer } from 'ws';
import * as Y from 'yjs';
import { eq } from 'drizzle-orm';
import {
  applyMarkdownToYDoc,
  applyDocToYDoc,
  docToMarkdown,
  docToYDoc,
  markdownToDoc,
  sanitizeDoc,
  yDocToDoc,
  blockIdsOf,
  applyOps as applyDocOps,
  type ApplyOptions,
  type DocOp,
  type JSONContent,
  type OpResult,
} from '@open-artifact/doc';
import { checkSuggestOnlyUpdate } from './suggest-guard.js';
import type { Db } from '../db/index.js';
import { artifactYdocs, type UserRow } from '../db/schema.js';
import type { ArtifactService } from '../artifacts/service.js';
import type { SharingService } from '../artifacts/sharing.js';
import type { AuthService } from '../auth/service.js';
import type { CommentService } from '../comments/service.js';
import { canAccess } from '../artifacts/access.js';
import { readerCookieName, type ReaderService } from '../artifacts/readers.js';
import { SESSION_COOKIE } from '../http/cookies.js';
import { nowIso } from '../time.js';
import type { Logger } from '../logging.js';

export const REALTIME_PATH = '/realtime';

/** How long a doc stays quiet before its state becomes a version in history. */
export const IDLE_VERSION_MS = 2 * 60 * 1000;

interface ConnectionContext {
  user: UserRow | null;
  /**
   * A commenter: their connection is writable so suggestions land live, and
   * every update is checked to be suggestions only (see suggest-guard.ts).
   */
  suggestOnly?: boolean;
  /** The upgrade request's cookies, for a verified reader's pass. */
  cookies?: string;
}

export interface Realtime {
  /** Takes over websocket upgrades to /realtime on this HTTP server. */
  attach(server: HttpServer): void;
  /** Drops every connection to a doc so each reconnects under current access. */
  reauthorize(artifactId: string): void;
  /** Writes every pending change now. Called before the process exits. */
  flush(): Promise<void>;
  close(): Promise<void>;
  /**
   * Merges new Markdown into a doc's live state, as a minimal diff, so people
   * editing it keep their places. Works whether or not the doc is open.
   */
  applyMarkdown(artifactId: string, markdown: string): Promise<void>;
  /** For tests and agents: the live document, applied through the server. */
  hocuspocus: Hocuspocus<ConnectionContext>;
  /**
   * A doc as it stands right now, as JSON: the open live state if anybody has
   * it open, else the stored state, else parsed from its Markdown snapshot.
   */
  readDoc(artifactId: string): JSONContent;
  /**
   * Runs a change against a doc's live state through the server, so everybody
   * with it open sees it at once, and stores it. Loads the doc if nobody has it open.
   */
  transact<T>(artifactId: string, change: (document: Y.Doc) => T): Promise<T>;
  /**
   * Applies a batch of block ops (see @open-artifact/doc ops) to a doc's live
   * state, all or nothing. A batch that lands is stored at once and recorded as
   * a version, credited to the agent or the AI, so it can be found and undone.
   */
  applyOps(artifactId: string, ops: DocOp[], options: ApplyOptions): Promise<OpResult>;
}

export function createRealtime(options: {
  db: Db;
  artifacts: ArtifactService;
  sharing: SharingService;
  auth: AuthService;
  comments: CommentService;
  /** Reads a verified reader's pass on a link that requires verification. */
  readers?: ReaderService;
  /** True when a doc's page is locked: nobody writes until an editor unlocks it. */
  isLocked?: (artifactId: string) => boolean;
  baseUrl: string;
  logger: Logger;
  /** Overridable for tests. */
  idleVersionMs?: number;
  storeDebounceMs?: number;
}): Realtime {
  const { db, artifacts, sharing, auth, comments, logger } = options;
  const idleVersionMs = options.idleVersionMs ?? IDLE_VERSION_MS;
  const allowedOrigin = new URL(options.baseUrl).origin;
  const idleTimers = new Map<string, ReturnType<typeof setTimeout>>();

  /** Records a version once a doc has been quiet for a while. */
  function scheduleVersion(artifactId: string): void {
    clearTimeout(idleTimers.get(artifactId));
    idleTimers.set(
      artifactId,
      setTimeout(() => {
        idleTimers.delete(artifactId);
        recordVersion(artifactId);
      }, idleVersionMs),
    );
  }

  function recordVersion(artifactId: string, reason = 'idle', createdByUserId: string | null = null): void {
    try {
      const current = artifacts.get(artifactId);
      artifacts.writeSnapshot(artifactId, current.content, { version: true, reason, createdByUserId });
      comments.relocateAll(artifactId, current.content, 'doc');
    } catch (error) {
      // The doc may have been deleted while it was idle. Nothing to keep then.
      logger.debug('realtime.version_skipped', { artifactId, error: String(error) });
    }
  }

  function store(artifactId: string, document: Y.Doc): void {
    // Whatever a client sent, only safe links and images are kept. A client
    // could write any attribute straight into the Yjs state, bypassing the
    // editor that would normally refuse it.
    const json = yDocToDoc(document);
    const { doc: clean, report } = sanitizeDoc(json);
    if (report.droppedLinks + report.droppedImages + report.droppedBlocks > 0) {
      applyDocToYDoc(document, clean, 'server:sanitize');
      logger.info('realtime.sanitized', { artifactId, ...report });
    }

    const state = Buffer.from(Y.encodeStateAsUpdate(document));
    db.insert(artifactYdocs)
      .values({ artifactId, state, updatedAt: nowIso() })
      .onConflictDoUpdate({ target: artifactYdocs.artifactId, set: { state, updatedAt: nowIso() } })
      .run();

    artifacts.writeSnapshot(artifactId, docToMarkdown(clean), { version: false });
    // Block ids are stable, so this only notices blocks that were deleted (or restored).
    comments.relocateBlocks(artifactId, new Set(blockIdsOf(clean)));
    scheduleVersion(artifactId);
  }

  const hocuspocus = new Hocuspocus<ConnectionContext>({
    name: 'open-artifact',
    debounce: options.storeDebounceMs ?? 1500,
    maxDebounce: 10_000,
    quiet: true,

    async onAuthenticate({ documentName, context, connectionConfig }) {
      const artifact = artifacts.get(documentName); // Throws for an unknown id.
      const facts = sharing.accessFactsFor(artifact);
      if (facts.isPublic && facts.requireVerification && options.readers) {
        facts.verifiedReaderEmail = options.readers.emailForPass(
          artifact.id,
          cookieValue(context.cookies, readerCookieName(artifact.id)) ?? undefined,
        );
      }
      if (artifact.type !== 'doc' || !canAccess(context.user, facts, 'view')) {
        // The same answer whether it does not exist or is not theirs.
        throw new Error('not_found');
      }
      // Enforced by the server: a read-only connection's updates are dropped.
      // A commenter may write suggestions only, checked update by update below.
      const canEdit = canAccess(context.user, facts, 'edit');
      const canSuggest = !canEdit && canAccess(context.user, facts, 'comment');
      connectionConfig.readOnly = !canEdit && !canSuggest;
      context.suggestOnly = canSuggest;
      if (options.isLocked?.(artifact.id)) connectionConfig.readOnly = true;
      return context;
    },

    async beforeSync({ context, document, type, payload }) {
      // Sync step 2 and updates carry changes; step 1 only asks for them.
      if (!context.suggestOnly || type === 0 || !context.user) return;
      const problem = checkSuggestOnlyUpdate(document, payload, context.user.id);
      if (problem) {
        // Closing refuses the update before it is applied to anybody's copy.
        throw Object.assign(new Error(problem), { code: 4403, reason: 'suggest_only' });
      }
    },

    async onLoadDocument({ documentName, document }) {
      const stored = db
        .select()
        .from(artifactYdocs)
        .where(eq(artifactYdocs.artifactId, documentName))
        .get();
      if (stored) {
        Y.applyUpdate(document, new Uint8Array(stored.state));
        return document;
      }
      // First time live: seed it from the Markdown it was created with.
      const seed = docToYDoc(markdownToDoc(artifacts.get(documentName).content));
      Y.applyUpdate(document, Y.encodeStateAsUpdate(seed));
      return document;
    },

    async onStoreDocument({ documentName, document }) {
      store(documentName, document);
    },
  });

  const sockets = new WebSocketServer({ noServer: true, maxPayload: 16 * 1024 * 1024 });

  function onUpgrade(request: IncomingMessage, socket: Duplex, head: Buffer): void {
    const url = new URL(request.url ?? '/', allowedOrigin);
    if (url.pathname !== REALTIME_PATH) return; // Somebody else's upgrade.

    // A page on another site must not open a socket with this person's cookie.
    const origin = request.headers.origin;
    if (origin && origin !== allowedOrigin) {
      socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }

    const token = cookieValue(request.headers.cookie, SESSION_COOKIE);
    const user = token ? auth.authenticateSession(token) : null;

    sockets.handleUpgrade(request, socket, head, (ws) => {
      const headers = new Headers();
      for (const [key, value] of Object.entries(request.headers)) {
        if (typeof value === 'string') headers.set(key, value);
      }
      const fetchRequest = new Request(url, { headers });
      const connection = hocuspocus.handleConnection(ws, fetchRequest, { user, cookies: request.headers.cookie });
      // Hocuspocus 4 leaves the socket to us: hand it every message and the close.
      ws.binaryType = 'nodebuffer';
      ws.on('message', (data: Buffer) => {
        connection.handleMessage(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
      });
      ws.on('close', (code, reason) => {
        connection.handleClose({ code, reason: reason.toString() });
      });
      ws.on('error', () => ws.terminate());
    });
  }

  async function applyMarkdown(artifactId: string, markdown: string): Promise<void> {
    if (hocuspocus.documents.has(artifactId)) {
      const connection = await hocuspocus.openDirectConnection(artifactId, { user: null });
      try {
        await connection.transact((document) => applyMarkdownToYDoc(document, markdown, 'server:replace'));
      } finally {
        await connection.disconnect();
      }
      return;
    }
    // Not open: update the stored state, if there is one. Without one, the next
    // load seeds from the Markdown snapshot, which already holds this text.
    const stored = db.select().from(artifactYdocs).where(eq(artifactYdocs.artifactId, artifactId)).get();
    if (!stored) return;
    const document = new Y.Doc();
    Y.applyUpdate(document, new Uint8Array(stored.state));
    applyMarkdownToYDoc(document, markdown, 'server:replace');
    const state = Buffer.from(Y.encodeStateAsUpdate(document));
    db.update(artifactYdocs).set({ state, updatedAt: nowIso() }).where(eq(artifactYdocs.artifactId, artifactId)).run();
    comments.relocateBlocks(artifactId, new Set(blockIdsOf(yDocToDoc(document))));
  }

  function readDoc(artifactId: string): JSONContent {
    const open = hocuspocus.documents.get(artifactId);
    if (open) return yDocToDoc(open);
    const stored = db.select().from(artifactYdocs).where(eq(artifactYdocs.artifactId, artifactId)).get();
    if (stored) {
      const document = new Y.Doc();
      Y.applyUpdate(document, new Uint8Array(stored.state));
      const json = yDocToDoc(document);
      document.destroy();
      return json;
    }
    // Never live yet. Seed and keep its state now: parsing mints block ids, and
    // a comment placed on them must find the same ids when the doc first opens.
    const seed = docToYDoc(markdownToDoc(artifacts.get(artifactId).content));
    db.insert(artifactYdocs)
      .values({ artifactId, state: Buffer.from(Y.encodeStateAsUpdate(seed)), updatedAt: nowIso() })
      .onConflictDoNothing()
      .run();
    const json = yDocToDoc(seed);
    seed.destroy();
    return json;
  }

  async function transact<T>(artifactId: string, change: (document: Y.Doc) => T): Promise<T> {
    const connection = await hocuspocus.openDirectConnection(artifactId, { user: null });
    let result!: T;
    try {
      await connection.transact((document) => {
        result = change(document);
      });
    } finally {
      // Disconnecting the last direct connection stores the doc.
      await connection.disconnect();
    }
    return result;
  }

  async function applyOps(artifactId: string, ops: DocOp[], options: ApplyOptions): Promise<OpResult> {
    const result = await transact(artifactId, (document) => {
      const outcome = applyDocOps(document, ops, options);
      // Written now rather than at the next debounce, so the snapshot, the
      // version below and any reply about this change all agree.
      if (outcome.ok) store(artifactId, document);
      return outcome;
    });
    if (result.ok) {
      const reason = options.author.kind === 'user' ? 'saved' : options.author.kind;
      recordVersion(artifactId, reason, options.author.kind === 'user' ? options.author.id : null);
    }
    return result;
  }

  artifacts.onDocReplaced = (artifactId, markdown) => {
    applyMarkdown(artifactId, markdown).catch((error: unknown) => {
      logger.error('realtime.replace_failed', { artifactId, error: String(error) });
    });
  };

  return {
    applyMarkdown,
    readDoc,
    transact,
    applyOps,
    hocuspocus,
    attach(server) {
      server.on('upgrade', onUpgrade);
    },
    reauthorize(artifactId) {
      hocuspocus.closeConnections(artifactId);
    },
    async flush() {
      // Store every open doc now, synchronously, rather than wait for the
      // debounced stores, which would land after this returns.
      for (const [artifactId, document] of hocuspocus.documents) {
        try {
          store(artifactId, document);
        } catch (error) {
          logger.error('realtime.flush_failed', { artifactId, error: String(error) });
        }
      }
      for (const [artifactId, timer] of idleTimers) {
        clearTimeout(timer);
        recordVersion(artifactId);
      }
      idleTimers.clear();
    },
    async close() {
      await this.flush();
      hocuspocus.closeConnections();
      for (const client of sockets.clients) client.terminate();
      sockets.close();
    },
  };
}

function cookieValue(header: string | undefined, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(';')) {
    const [key, ...rest] = part.trim().split('=');
    if (key === name) return decodeURIComponent(rest.join('='));
  }
  return null;
}
