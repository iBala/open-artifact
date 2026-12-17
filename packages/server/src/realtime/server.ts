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
 * new rules or not at all. Every open connection is also re-checked on a timer
 * and whenever sharing changes anywhere: a session signed out or revoked, an
 * account closed, a link that expired, or access lost through a parent page
 * all end the connection, not only the next one.
 */

import type { IncomingMessage, Server as HttpServer } from 'node:http';
import type { Duplex } from 'node:stream';
import { Hocuspocus, type Connection } from '@hocuspocus/server';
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
import { artifactYdocs, artifacts as artifactRows, type UserRow } from '../db/schema.js';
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

/** How often every open connection is re-checked against current access. */
export const REVALIDATE_MS = 30 * 1000;

/**
 * An edit this small is still let through when the owner is over their storage
 * allowance: typing and deleting keep working, so they can bring the doc back
 * under, but pasting a chapter in does not.
 */
export const SMALL_EDIT_BYTES = 1024;

interface ConnectionContext {
  user: UserRow | null;
  /**
   * A commenter: their connection is writable so suggestions land live, and
   * every update is checked to be suggestions only (see suggest-guard.ts).
   */
  suggestOnly?: boolean;
  /** The upgrade request's cookies, for a verified reader's pass. */
  cookies?: string;
  /** The session cookie the socket opened with, re-checked while it stays open. */
  sessionToken?: string | null;
}

export interface Realtime {
  /** Takes over websocket upgrades to /realtime on this HTTP server. */
  attach(server: HttpServer): void;
  /**
   * Drops every connection to a doc so each reconnects under current access,
   * and re-checks every other open connection, since sub-pages inherit sharing.
   */
  reauthorize(artifactId: string): void;
  /** Ends every live connection a person has: their account closed. */
  disconnectUser(userId: string): void;
  /** Ends the live connections opened with one session cookie: signed out. */
  disconnectSession(sessionToken: string): void;
  /** Re-checks every open connection now; ends any that lost access or changed role. */
  revalidate(): void;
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
  /**
   * The largest a doc's live Yjs state may grow. The state carries history as
   * well as text, so this is a few times maxArtifactBytes rather than equal to
   * it. An update that would take it past this is refused, and the doc as it
   * was stays.
   */
  maxStateBytes?: number;
  /** Overridable for tests. */
  idleVersionMs?: number;
  storeDebounceMs?: number;
  revalidateMs?: number;
}): Realtime {
  const { db, artifacts, sharing, auth, comments, logger } = options;
  const idleVersionMs = options.idleVersionMs ?? IDLE_VERSION_MS;
  const allowedOrigin = new URL(options.baseUrl).origin;
  const idleTimers = new Map<string, ReturnType<typeof setTimeout>>();
  /** Bytes of each open doc's state as last stored, plus what was let in since. */
  const docSizes = new Map<string, number>();
  /** Open docs whose owner is over their storage allowance, as of the last store. */
  const overQuota = new Set<string>();

  /**
   * What a person may do on a doc right now: null for nothing, else whether
   * their connection is read-only and whether it may write suggestions only.
   * The one rule for opening a socket and for keeping one open.
   */
  function accessFor(
    artifactId: string,
    user: UserRow | null,
    cookies: string | undefined,
  ): { readOnly: boolean; suggestOnly: boolean } | null {
    let artifact;
    try {
      artifact = artifacts.get(artifactId);
    } catch {
      return null; // Deleted, or never existed.
    }
    const facts = sharing.accessFactsFor(artifact);
    if (facts.isPublic && facts.requireVerification && options.readers) {
      facts.verifiedReaderEmail = options.readers.emailForPass(
        artifact.id,
        cookieValue(cookies, readerCookieName(artifact.id)) ?? undefined,
      );
    }
    if (artifact.type !== 'doc' || !canAccess(user, facts, 'view')) return null;
    // Enforced by the server: a read-only connection's updates are dropped.
    // A commenter may write suggestions only, checked update by update.
    const canEdit = canAccess(user, facts, 'edit');
    const suggestOnly = !canEdit && canAccess(user, facts, 'comment');
    const locked = options.isLocked?.(artifact.id) ?? false;
    return { readOnly: locked || (!canEdit && !suggestOnly), suggestOnly: !locked && suggestOnly };
  }

  function end(connection: Connection<ConnectionContext>, reason: string): void {
    connection.close({ code: 4403, reason });
  }

  function openConnections(): Connection<ConnectionContext>[] {
    const found: Connection<ConnectionContext>[] = [];
    for (const document of hocuspocus.documents.values()) {
      for (const connection of document.getConnections()) found.push(connection as Connection<ConnectionContext>);
    }
    return found;
  }

  function revalidate(): void {
    for (const connection of openConnections()) {
      const context = connection.context;
      if (!context) continue;
      // The session it opened with must still be good, and still be the same
      // person: signed out, revoked, expired or the account closed all end it.
      const user = context.sessionToken ? auth.sessionUser(context.sessionToken) : null;
      if (context.user && user?.id !== context.user.id) {
        end(connection, 'signed_out');
        continue;
      }
      const now = accessFor(connection.document.name, context.user, context.cookies);
      if (!now) {
        end(connection, 'no_access');
        continue;
      }
      // A different role means a different kind of connection: it comes back
      // as what it now is, read-only, suggesting or editing.
      if (now.readOnly !== connection.readOnly || now.suggestOnly !== Boolean(context.suggestOnly)) {
        end(connection, 'access_changed');
      }
    }
  }

  const revalidateTimer = setInterval(() => {
    try {
      revalidate();
    } catch (error) {
      logger.error('realtime.revalidate_failed', { error: String(error) });
    }
  }, options.revalidateMs ?? REVALIDATE_MS);
  revalidateTimer.unref?.();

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
    // Deleted while open: closing its connections stores it one last time, and
    // there is no longer a row for the state to belong to.
    if (!db.select({ id: artifactRows.id }).from(artifactRows).where(eq(artifactRows.id, artifactId)).get()) {
      clearTimeout(idleTimers.get(artifactId));
      idleTimers.delete(artifactId);
      docSizes.delete(artifactId);
      overQuota.delete(artifactId);
      return;
    }
    // Whatever a client sent, only safe links and images are kept. A client
    // could write any attribute straight into the Yjs state, bypassing the
    // editor that would normally refuse it.
    const json = yDocToDoc(document);
    const { doc: clean, report } = sanitizeDoc(json);
    if (report.droppedLinks + report.droppedImages + report.droppedBlocks > 0) {
      applyDocToYDoc(document, clean, 'server:sanitize');
      logger.info('realtime.sanitized', { artifactId, ...report });
    }

    // Stored whatever its size: what people already typed is never thrown
    // away here. Growth past the limits is refused as it arrives (beforeSync).
    const state = Buffer.from(Y.encodeStateAsUpdate(document));
    db.insert(artifactYdocs)
      .values({ artifactId, state, updatedAt: nowIso() })
      .onConflictDoUpdate({ target: artifactYdocs.artifactId, set: { state, updatedAt: nowIso() } })
      .run();
    docSizes.set(artifactId, state.byteLength);

    const written = artifacts.writeSnapshot(artifactId, docToMarkdown(clean), { version: false });
    try {
      artifacts.requireStorage(written.ownerId, 0);
      overQuota.delete(artifactId);
    } catch {
      overQuota.add(artifactId);
    }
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
      const access = accessFor(documentName, context.user, context.cookies);
      // The same answer whether it does not exist or is not theirs.
      if (!access) throw new Error('not_found');
      connectionConfig.readOnly = access.readOnly;
      context.suggestOnly = access.suggestOnly;
      return context;
    },

    async beforeSync({ context, document, documentName, connection, type, payload }) {
      // Sync step 2 and updates carry changes; step 1 only asks for them.
      if (type === 0 || connection.readOnly || payload.byteLength === 0) return;

      // Size first: a doc may not grow past the instance's limit, and an owner
      // over their allowance may only make small edits. Refused updates never
      // reach anybody's copy; the doc as stored is untouched.
      const size = (docSizes.get(documentName) ?? 0) + payload.byteLength;
      if (options.maxStateBytes !== undefined && size > options.maxStateBytes) {
        throw Object.assign(new Error('This doc is as large as this instance allows.'), {
          code: 4413,
          reason: 'too_large',
        });
      }
      if (overQuota.has(documentName) && payload.byteLength > SMALL_EDIT_BYTES) {
        throw Object.assign(new Error("The doc's owner is out of storage on this instance."), {
          code: 4413,
          reason: 'over_quota',
        });
      }

      if (context.suggestOnly && context.user) {
        const problem = checkSuggestOnlyUpdate(document, payload, {
          id: context.user.id,
          name: context.user.displayName ?? context.user.email,
        });
        if (problem) {
          // Closing refuses the update before it is applied to anybody's copy.
          throw Object.assign(new Error(problem), { code: 4403, reason: 'suggest_only' });
        }
      }
      docSizes.set(documentName, size);
    },

    async onLoadDocument({ documentName, document }) {
      const stored = db
        .select()
        .from(artifactYdocs)
        .where(eq(artifactYdocs.artifactId, documentName))
        .get();
      if (stored) {
        Y.applyUpdate(document, new Uint8Array(stored.state));
        docSizes.set(documentName, stored.state.byteLength);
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

    async afterUnloadDocument({ documentName }) {
      docSizes.delete(documentName);
      overQuota.delete(documentName);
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
      const connection = hocuspocus.handleConnection(ws, fetchRequest, {
        user,
        cookies: request.headers.cookie,
        sessionToken: token,
      });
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
      // Sub-pages inherit sharing, and a deleted parent takes that with it, so
      // anybody else open anywhere is checked again under the new rules.
      revalidate();
    },
    disconnectUser(userId) {
      for (const connection of openConnections()) {
        if (connection.context?.user?.id === userId) end(connection, 'signed_out');
      }
    },
    disconnectSession(sessionToken) {
      for (const connection of openConnections()) {
        if (connection.context?.sessionToken === sessionToken) end(connection, 'signed_out');
      }
    },
    revalidate,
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
      clearInterval(revalidateTimer);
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
