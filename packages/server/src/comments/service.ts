/**
 * Comments.
 *
 * A thread is a place in an artifact; the comments on it are what people said
 * there. There is exactly one level of nesting, and it is structural rather than
 * a rule: a reply is another comment on the same thread, and there is nowhere
 * for a reply to a reply to go.
 *
 * Who can do what:
 *
 *   comment   anybody the artifact is shared with, and the owner. Not a
 *             passer-by on a public artifact: reading is open to the world,
 *             a comment box open to the world is a different product.
 *   edit      the author of that comment, nobody else, ever.
 *   delete    the author, or the artifact's owner. An owner needs to be able to
 *             clear something off their own document.
 *   resolve   whoever started the thread, or the artifact's owner. The person
 *             who raised something and the person who owns the work are the two
 *             who can reasonably say it is settled.
 */

import type { ContentFormat } from '@open-artifact/shared';
import { eq, and, desc, asc, gt, inArray } from 'drizzle-orm';
import type { Db } from '../db/index.js';
import {
  commentThreads,
  comments,
  commentReactions,
  users,
  type CommentThreadRow,
  type CommentRow,
  type UserRow,
} from '../db/schema.js';
import { newId } from '../ids.js';
import { nowIso, parseIso } from '../time.js';
import { ApiError, notFound } from '../errors.js';
import {
  anchorForOccurrence,
  anchorAnywhere,
  DOCUMENT_ANCHOR,
  type Anchor,
  type BlockAnchor,
} from './anchors.js';
import type { DocBlock } from './doc-blocks.js';
import { anchorForElement, type ElementAnchor } from './html-source.js';
import {
  LIVE_POSITIONED_KINDS,
  TEXT_POSITIONED_KINDS,
  fromStored,
  parseStored,
  toStored,
  type AnyAnchor,
  type DatumAnchor,
  type SlideAnchor,
  type StoredAnchor,
  type WidgetAnchor,
} from './anchor-model.js';
import { findDriver } from '../types/registry.js';

/**
 * Where a comment is being attached, as the caller describes it.
 *
 * Which half applies is decided by the artifact's format rather than by the
 * shape of what arrived, so a Markdown position on an HTML document is refused
 * plainly instead of being half-understood.
 */
export type CommentPosition =
  /** Markdown: the passage the reader selected. */
  | { headingId?: string | null; snippet: string; occurrence: number }
  /** HTML: the element they selected, and what they had highlighted inside it. */
  | { elementId?: string | null; path?: string | null; snippet?: string | null }
  /** A doc: the block, by id, and optionally a character range of its text. */
  | { blockId: string; from?: number | null; to?: number | null }
  /** A dashboard: the widget, by id, and optionally one data point of it by its key. */
  | { widgetId: string; key?: string | null }
  /** A deck: the slide, by id, and optionally one object on it. */
  | { slideId: string; elementId?: string | null }
  /** A PDF: a 1-indexed page number with normalized rects for a text highlight or area pin. */
  | {
      pdfPage: number;
      mode: 'text' | 'area';
      rects: { x: number; y: number; w: number; h: number }[];
      snippet?: string | null;
      prefix?: string | null;
      suffix?: string | null;
    };

/** Where AI is in a thread. */
export type AiState = 'none' | 'asked' | 'waiting_agent' | 'answered';

/** Who wrote a comment: a person, the server's AI, or a person's connected agent. */
export type AuthorKind = 'user' | 'ai' | 'agent';

export interface ReactionView {
  emoji: string;
  users: { id: string; name: string }[];
}

/** The longest a single comment can be. Long enough for a paragraph of thought. */
export const MAX_COMMENT_LENGTH = 10_000;

/** What a deleted comment says in place of what it said. */
export const DELETED_PLACEHOLDER = 'This comment was deleted.';

/** What a comment by a closed account is attributed to. */
export const DELETED_AUTHOR = 'Deleted user';

export type ThreadStatus = 'open' | 'resolved';

export interface CommentView {
  id: string;
  threadId: string;
  author: { id: string; email: string; displayName: string | null } | null;
  body: string;
  createdAt: string;
  editedAt: string | null;
  /** True when the body is a placeholder rather than what was written. */
  deleted: boolean;
  /** 'ai' comments have no person as author; 'agent' ones are credited to the person. */
  authorKind: AuthorKind;
  /** What an agent calls itself, such as "Claude Code". */
  authorLabel: string | null;
  reactions: ReactionView[];
}

export interface ThreadView {
  id: string;
  artifactId: string;
  status: ThreadStatus;
  anchor: AnyAnchor;
  /** True when a re-publish could no longer find the passage this was about. */
  anchorLost: boolean;
  /**
   * True when an element's id held but the words under it changed. The thread
   * kept its place; what it is about may have moved underneath it.
   */
  anchorDrifted: boolean;
  createdAt: string;
  resolvedAt: string | null;
  /** Who started it, for the "Mine" filter. Null once their account is gone. */
  startedBy: string | null;
  ai: {
    state: AiState;
    /** For 'waiting_agent': whose agent, by name, for "Waiting for Bala's agent". */
    waitingFor: string | null;
    waitingForUserId: string | null;
  };
  comments: CommentView[];
}

export interface ListOptions {
  /** Only threads with activity after this UTC ISO-8601 timestamp. */
  since?: string | undefined;
  status?: ThreadStatus | undefined;
}

export class CommentService {
  private readonly db: Db;

  constructor(db: Db) {
    this.db = db;
  }

  // ---------------------------------------------------------------------------
  // Starting a conversation
  // ---------------------------------------------------------------------------

  /**
   * Starts a thread and posts its first comment.
   *
   * The anchor is worked out here from the artifact's own content, never taken
   * on trust from the caller. A client that could name its own anchor could
   * attach a comment to text that was never there.
   */
  startThread(input: {
    artifact: { id: string; type: string; content: string };
    author: UserRow;
    body: string;
    /**
     * Leave out entirely for a comment about the artifact as a whole.
     *
     * Within it, leave the heading out and the passage is looked for across the
     * whole document. Pass null for one that sits before the first heading.
     */
    position?: CommentPosition | undefined;
    /**
     * A doc's blocks as they stand now (id to plain text), read from its live
     * state by the caller. Needed for a block position; the anchor is still
     * worked out here against them, never taken on trust.
     */
    blocks?: Map<string, DocBlock> | undefined;
    /** A dashboard's widgets as they stand now (id to label), for a widget position. */
    widgets?: Map<string, string> | undefined;
    /** A deck's slides and objects as they stand now, for a slide position. */
    slides?: SlideTargets | undefined;
  }): ThreadView {
    const body = requireBody(input.body);
    const anchor =
      input.position && 'pdfPage' in input.position
        ? resolvePdfAnchor(input.artifact, input.position)
        : input.position && 'slideId' in input.position
          ? resolveSlideAnchor(input.artifact.type, input.slides, input.position)
        : input.position && 'widgetId' in input.position
        ? resolveWidgetAnchor(input.artifact.type, input.widgets, input.position)
        : input.position && 'blockId' in input.position
          ? resolveBlockAnchor(input.artifact.type, input.blocks, input.position)
          : this.resolveAnchor(input.artifact, input.position);
    const timestamp = nowIso();

    const thread: CommentThreadRow = {
      id: newId('thr'),
      artifactId: input.artifact.id,
      status: 'open',
      ...columnsFor(anchor),
      anchorLost: 0,
      anchorDrifted: 0,
      aiState: 'none',
      aiForUserId: null,
      createdAt: timestamp,
      createdByUserId: input.author.id,
      resolvedAt: null,
      resolvedByUserId: null,
    };

    this.db.transaction((tx) => {
      tx.insert(commentThreads).values(thread).run();
      tx.insert(comments)
        .values({
          id: newId('cmt'),
          threadId: thread.id,
          authorId: input.author.id,
          body,
          authorKind: 'user',
          authorLabel: null,
          createdAt: timestamp,
          editedAt: null,
          deletedAt: null,
        })
        .run();
    });

    return this.threadView(thread.id);
  }

  /**
   * A comment written by the server's AI (no person as author) or by a
   * person's connected agent (credited to that person, labelled as their agent).
   */
  postAs(
    threadId: string,
    author: { kind: 'ai'; label?: string | null } | { kind: 'agent'; userId: string; label: string },
    rawBody: string,
  ): CommentView {
    const thread = this.requireThread(threadId);
    const body = requireBody(rawBody);
    const comment: CommentRow = {
      id: newId('cmt'),
      threadId: thread.id,
      authorId: author.kind === 'agent' ? author.userId : null,
      body,
      authorKind: author.kind,
      authorLabel: author.label ?? null,
      createdAt: nowIso(),
      editedAt: null,
      deletedAt: null,
    };
    this.db.insert(comments).values(comment).run();
    const person = comment.authorId ? this.authorsOf([comment]).get(comment.authorId) : undefined;
    return this.commentView(comment, person, []);
  }

  /** Moves a thread along: asked of the AI, queued for an agent, or answered. */
  setAiState(threadId: string, state: AiState, forUserId: string | null = null): void {
    this.requireThread(threadId);
    this.db
      .update(commentThreads)
      .set({ aiState: state, aiForUserId: state === 'waiting_agent' ? forUserId : null })
      .where(eq(commentThreads.id, threadId))
      .run();
  }

  /** Threads on an artifact queued for this person's agent, oldest first. */
  waitingForAgent(artifactId: string, userId: string): ThreadView[] {
    const rows = this.db
      .select()
      .from(commentThreads)
      .where(
        and(
          eq(commentThreads.artifactId, artifactId),
          eq(commentThreads.aiState, 'waiting_agent'),
          eq(commentThreads.aiForUserId, userId),
        ),
      )
      .orderBy(asc(commentThreads.createdAt))
      .all();
    return this.threadViewsFrom(rows);
  }

  // ---------------------------------------------------------------------------
  // Reactions
  // ---------------------------------------------------------------------------

  /** Adds or takes back one emoji reaction. Idempotent both ways. */
  react(commentId: string, user: UserRow, rawEmoji: string, on: boolean): ReactionView[] {
    const comment = this.requireComment(commentId);
    if (comment.deletedAt !== null) {
      throw new ApiError('validation_failed', 'That comment was deleted.');
    }
    const emoji = requireEmoji(rawEmoji);
    if (on) {
      this.db
        .insert(commentReactions)
        .values({ id: newId('rct'), commentId, userId: user.id, emoji, createdAt: nowIso() })
        .onConflictDoNothing()
        .run();
    } else {
      this.db
        .delete(commentReactions)
        .where(
          and(
            eq(commentReactions.commentId, commentId),
            eq(commentReactions.userId, user.id),
            eq(commentReactions.emoji, emoji),
          ),
        )
        .run();
    }
    return this.reactionsFor([commentId]).get(commentId) ?? [];
  }

  private resolveAnchor(
    artifact: { type: string; content: string },
    position: CommentPosition | undefined,
  ): Anchor {
    if (!position) return DOCUMENT_ANCHOR;

    // Which half of the position applies is decided by the document, not by what
    // arrived. An HTML artifact resolves an element against its source; a
    // Markdown one matches the passage the reader selected.
    if (formatOf(artifact.type) === 'html') {
      return this.resolveElementAnchor(artifact.content, position);
    }

    if (!('snippet' in position) || typeof position.snippet !== 'string') {
      throw new ApiError(
        'validation_failed',
        'A comment on a passage of a Markdown document needs the text that was selected.',
      );
    }

    const passage = position as { headingId?: string | null; snippet: string; occurrence?: number };
    const occurrence = passage.occurrence ?? 0;

    const built =
      passage.headingId === undefined
        ? anchorAnywhere(artifact.content, passage.snippet, occurrence)
        : anchorForOccurrence(artifact.content, passage.headingId, passage.snippet, occurrence);

    if (!built.ok) {
      throw new ApiError('validation_failed', explainAnchorProblem(built.reason));
    }
    return built.anchor;
  }

  private resolveElementAnchor(html: string, position: CommentPosition): ElementAnchor {
    const elementId = 'elementId' in position ? position.elementId : undefined;
    const path = 'path' in position ? position.path : undefined;

    if (!elementId && !path) {
      throw new ApiError(
        'validation_failed',
        'A comment on part of an HTML artifact needs the element it is about, as elementId or path. Leave the position out entirely for a comment on the whole document.',
      );
    }

    const built = anchorForElement(html, {
      elementId,
      path,
      snippet: 'snippet' in position ? position.snippet : undefined,
    });

    if (!built.ok) {
      throw new ApiError('validation_failed', explainElementProblem(built.reason));
    }
    return built.anchor;
  }

  reply(threadId: string, author: UserRow, rawBody: string): CommentView {
    const thread = this.requireThread(threadId);
    const body = requireBody(rawBody);

    const comment: CommentRow = {
      id: newId('cmt'),
      threadId: thread.id,
      authorId: author.id,
      body,
      authorKind: 'user',
      authorLabel: null,
      createdAt: nowIso(),
      editedAt: null,
      deletedAt: null,
    };
    this.db.insert(comments).values(comment).run();

    return this.commentView(comment, author);
  }

  // ---------------------------------------------------------------------------
  // Changing what was said
  // ---------------------------------------------------------------------------

  edit(commentId: string, actor: UserRow, rawBody: string): CommentView {
    const comment = this.requireComment(commentId);

    // Only the author, whoever else is asking. Editing somebody else's words is
    // not a thing this product does, not even for the artifact's owner.
    if (comment.authorId !== actor.id) throw notFound('comment');
    if (comment.deletedAt !== null) {
      throw new ApiError('validation_failed', 'That comment was deleted.');
    }

    const body = requireBody(rawBody);
    const editedAt = nowIso();

    this.db.update(comments).set({ body, editedAt }).where(eq(comments.id, commentId)).run();

    return this.commentView({ ...comment, body, editedAt }, actor);
  }

  /**
   * Deletes a comment.
   *
   * The row survives when replies came after it, so the conversation keeps its
   * shape and a reply never becomes an answer to nothing. When nothing followed
   * it, and it was the only thing on the thread, the thread goes too.
   */
  delete(commentId: string, actor: UserRow, artifactOwnerId: string): { threadDeleted: boolean } {
    const comment = this.requireComment(commentId);

    const isAuthor = comment.authorId === actor.id;
    const isArtifactOwner = actor.id === artifactOwnerId;
    if (!isAuthor && !isArtifactOwner) throw notFound('comment');

    const onThread = this.commentsOn(comment.threadId);
    const isOnlyComment = onThread.length === 1;

    if (isOnlyComment) {
      // Nothing is left to keep the shape of, so take the thread with it rather
      // than leaving a placeholder nobody can reply to usefully.
      this.db.delete(commentThreads).where(eq(commentThreads.id, comment.threadId)).run();
      return { threadDeleted: true };
    }

    this.db.update(comments).set({ deletedAt: nowIso() }).where(eq(comments.id, commentId)).run();
    return { threadDeleted: false };
  }

  // ---------------------------------------------------------------------------
  // Settling it
  // ---------------------------------------------------------------------------

  setStatus(
    threadId: string,
    actor: UserRow,
    artifactOwnerId: string,
    status: ThreadStatus,
  ): ThreadView {
    const thread = this.requireThread(threadId);

    const startedIt = thread.createdByUserId === actor.id;
    const ownsTheArtifact = actor.id === artifactOwnerId;
    if (!startedIt && !ownsTheArtifact) {
      throw new ApiError(
        'forbidden',
        'Only the person who started this thread, or whoever owns the artifact, can settle it.',
      );
    }

    this.db
      .update(commentThreads)
      .set({
        status,
        resolvedAt: status === 'resolved' ? nowIso() : null,
        resolvedByUserId: status === 'resolved' ? actor.id : null,
      })
      .where(eq(commentThreads.id, threadId))
      .run();

    return this.threadView(threadId);
  }

  // ---------------------------------------------------------------------------
  // Reading
  // ---------------------------------------------------------------------------

  /**
   * Threads on an artifact, newest first, replies within each oldest first.
   *
   * `since` is what makes the agent loop work: an agent asks for everything that
   * has happened since it last looked, rather than re-reading the lot. It matches
   * on the newest comment in the thread, not the thread's own creation time, so
   * a reply to an old thread still shows up.
   */
  list(artifactId: string, options: ListOptions = {}): ThreadView[] {
    const since = options.since === undefined ? null : parseIso(options.since);
    if (options.since !== undefined && since === null) {
      throw new ApiError(
        'validation_failed',
        'since must be a UTC timestamp, for example 2026-07-22T09:41:07.000Z',
      );
    }

    if (options.status !== undefined && options.status !== 'open' && options.status !== 'resolved') {
      throw new ApiError('validation_failed', 'status must be "open" or "resolved".');
    }

    const rows = this.db
      .select()
      .from(commentThreads)
      .where(
        options.status
          ? and(
              eq(commentThreads.artifactId, artifactId),
              eq(commentThreads.status, options.status),
            )
          : eq(commentThreads.artifactId, artifactId),
      )
      .orderBy(desc(commentThreads.createdAt))
      .all();

    return this.threadViewsFrom(rows).filter((thread) => {
      if (since === null) return true;
      const newest = thread.comments.at(-1)?.createdAt ?? thread.createdAt;
      return newest > since;
    });
  }

  threadView(threadId: string): ThreadView {
    return this.threadViewFrom(this.requireThread(threadId));
  }

  /** Everybody who has said something on a thread, for telling them about a reply. */
  participantsOn(threadId: string): string[] {
    return [
      ...new Set(
        this.commentsOn(threadId)
          .map((comment) => comment.authorId)
          .filter((id): id is string => id !== null),
      ),
    ];
  }

  /** The artifact a thread belongs to, so callers can check access against it. */
  artifactIdFor(threadId: string): string {
    return this.requireThread(threadId).artifactId;
  }

  artifactIdForComment(commentId: string): string {
    return this.requireThread(this.requireComment(commentId).threadId).artifactId;
  }

  // ---------------------------------------------------------------------------
  // Keeping up with the document
  // ---------------------------------------------------------------------------

  /**
   * Re-checks every anchored thread against new content, after a re-publish.
   *
   * Threads whose passage is still there are untouched. Threads whose passage is
   * gone become document-level and are marked as having lost their place, which
   * the UI says out loud. Nothing is ever moved to different text.
   *
   * Returns how many lost their place, for the log.
   */
  relocateAll(artifactId: string, newContent: string, artifactType: string): number {
    // Every positioned thread, including ones already marked lost. Losing a
    // place must not be one-way: an agent that drops an id in one version and
    // restores it in the next should get the thread back, and it only can if we
    // keep looking for it.
    const positioned = this.db
      .select()
      .from(commentThreads)
      .where(
        and(
          eq(commentThreads.artifactId, artifactId),
          inArray(commentThreads.anchorKind, [...TEXT_POSITIONED_KINDS]),
        ),
      )
      .all();

    let lostCount = 0;

    for (const thread of positioned) {
      const outcome = this.relocateOne(thread, newContent, artifactType);
      if (!outcome.found) lostCount += 1;

      const wasLost = thread.anchorLost === 1;
      const wasDrifted = thread.anchorDrifted === 1;
      const nowLost = !outcome.found;
      const nowDrifted = outcome.found && outcome.drifted;

      // Only write when something actually changed. Most threads on most
      // re-publishes are untouched, and a write per thread per version would
      // make a busy document expensive for no reason.
      if (wasLost === nowLost && wasDrifted === nowDrifted && !outcome.refreshed) continue;

      this.db
        .update(commentThreads)
        .set({
          anchorLost: nowLost ? 1 : 0,
          anchorDrifted: nowDrifted ? 1 : 0,
          ...(outcome.refreshed ?? {}),
        })
        .where(eq(commentThreads.id, thread.id))
        .run();
    }

    return lostCount;
  }

  /**
   * Re-checks a live artifact's threads on blocks (or widgets) against the ids
   * it has now. Ids are stable, so a thread is lost only when its block was
   * deleted, and found again if an undo brings it back. Returns how many are lost.
   */
  relocateLiveTargets(artifactId: string, presentIds: Set<string>): number {
    const anchored = this.db
      .select()
      .from(commentThreads)
      .where(and(eq(commentThreads.artifactId, artifactId), inArray(commentThreads.anchorKind, [...LIVE_POSITIONED_KINDS])))
      .all();
    let lost = 0;
    for (const thread of anchored) {
      const nowLost = !presentIds.has(thread.anchorTarget);
      if (nowLost) lost += 1;
      if ((thread.anchorLost === 1) === nowLost) continue;
      this.db
        .update(commentThreads)
        .set({ anchorLost: nowLost ? 1 : 0 })
        .where(eq(commentThreads.id, thread.id))
        .run();
    }
    return lost;
  }

  /** The name docs used before live types were generic. */
  relocateBlocks(artifactId: string, presentIds: Set<string>): number {
    return this.relocateLiveTargets(artifactId, presentIds);
  }

  /**
   * One thread against one new version of the document.
   *
   * A thread whose kind does not match the document is lost outright: an agent
   * can change an artifact from HTML to Markdown, and an element anchor on a
   * Markdown document points at nothing. It stays lost rather than being
   * deleted, so switching the format back brings it home.
   */
  private relocateOne(
    thread: CommentThreadRow,
    newContent: string,
    artifactType: string,
  ): { found: boolean; drifted: boolean; refreshed?: Partial<CommentThreadRow> } {
    const stored = storedOf(thread);
    const resolver = findDriver(artifactType)?.anchors;
    // A kind the type has no content for (an element on Markdown, a passage on
    // HTML) is lost, never deleted: switching the format back brings it home.
    if (!resolver || !resolver.kinds.includes(stored.kind)) return { found: false, drifted: false };
    const outcome = resolver.relocate(stored, newContent);
    if (!outcome.found) return { found: false, drifted: false };
    return {
      found: true,
      drifted: outcome.drifted,
      ...(outcome.anchor ? { refreshed: { anchorData: JSON.stringify(outcome.anchor.data) } } : {}),
    };
  }

  // ---------------------------------------------------------------------------
  // Internals
  // ---------------------------------------------------------------------------

  private requireThread(threadId: string): CommentThreadRow {
    const row = this.db
      .select()
      .from(commentThreads)
      .where(eq(commentThreads.id, threadId))
      .get();
    if (!row) throw notFound('comment thread');
    return row;
  }

  private requireComment(commentId: string): CommentRow {
    const row = this.db.select().from(comments).where(eq(comments.id, commentId)).get();
    if (!row) throw notFound('comment');
    return row;
  }

  private commentsOn(threadId: string): CommentRow[] {
    return this.db
      .select()
      .from(comments)
      .where(eq(comments.threadId, threadId))
      .orderBy(asc(comments.createdAt))
      .all();
  }

  private threadViewFrom(row: CommentThreadRow): ThreadView {
    return this.threadViewsFrom([row])[0]!;
  }

  /**
   * Hydrates a batch of threads with their comments, authors, waiting-agent
   * users and reactions using batched IN queries rather than 3N+1 per thread.
   */
  private threadViewsFrom(rows: CommentThreadRow[]): ThreadView[] {
    if (rows.length === 0) return [];

    const threadIds = rows.map((row) => row.id);
    const allComments: CommentRow[] = [];
    for (let i = 0; i < threadIds.length; i += 500) {
      const chunk = threadIds.slice(i, i + 500);
      allComments.push(
        ...this.db
          .select()
          .from(comments)
          .where(inArray(comments.threadId, chunk))
          .orderBy(asc(comments.createdAt))
          .all(),
      );
    }

    const commentsByThread = new Map<string, CommentRow[]>();
    for (const comment of allComments) {
      const list = commentsByThread.get(comment.threadId);
      if (list) list.push(comment);
      else commentsByThread.set(comment.threadId, [comment]);
    }

    const userIds = [
      ...new Set([
        ...allComments.map((comment) => comment.authorId).filter(isString),
        ...rows.map((row) => row.aiForUserId).filter(isString),
      ]),
    ];
    const usersById = new Map<string, UserRow>();
    for (let i = 0; i < userIds.length; i += 500) {
      const chunk = userIds.slice(i, i + 500);
      for (const user of this.db.select().from(users).where(inArray(users.id, chunk)).all()) {
        usersById.set(user.id, user);
      }
    }

    const reactions = this.reactionsFor(allComments.map((comment) => comment.id));

    return rows.map((row) => {
      const onThread = commentsByThread.get(row.id) ?? [];
      const waiting = row.aiForUserId ? usersById.get(row.aiForUserId) : undefined;
      return {
        id: row.id,
        artifactId: row.artifactId,
        status: row.status as ThreadStatus,
        anchor: fromStored(storedOf(row)),
        anchorLost: row.anchorLost === 1,
        anchorDrifted: row.anchorDrifted === 1,
        createdAt: row.createdAt,
        resolvedAt: row.resolvedAt,
        startedBy: row.createdByUserId,
        ai: {
          state: (row.aiState as AiState) ?? 'none',
          waitingFor: waiting ? (waiting.displayName ?? waiting.email) : null,
          waitingForUserId: row.aiForUserId,
        },
        comments: onThread.map((comment) =>
          this.commentView(
            comment,
            comment.authorId ? usersById.get(comment.authorId) : undefined,
            reactions.get(comment.id) ?? [],
          ),
        ),
      };
    });
  }

  /** Reactions on these comments, grouped by emoji, in the order first used. */
  private reactionsFor(commentIds: string[]): Map<string, ReactionView[]> {
    const result = new Map<string, ReactionView[]>();
    if (commentIds.length === 0) return result;
    for (let i = 0; i < commentIds.length; i += 500) {
      const chunk = commentIds.slice(i, i + 500);
      const rows = this.db
        .select({
          commentId: commentReactions.commentId,
          emoji: commentReactions.emoji,
          userId: commentReactions.userId,
          email: users.email,
          displayName: users.displayName,
        })
        .from(commentReactions)
        .innerJoin(users, eq(users.id, commentReactions.userId))
        .where(inArray(commentReactions.commentId, chunk))
        .orderBy(asc(commentReactions.createdAt))
        .all();
      for (const row of rows) {
        const list = result.get(row.commentId) ?? [];
        let group = list.find((entry) => entry.emoji === row.emoji);
        if (!group) {
          group = { emoji: row.emoji, users: [] };
          list.push(group);
        }
        group.users.push({ id: row.userId, name: row.displayName ?? row.email });
        result.set(row.commentId, list);
      }
    }
    return result;
  }

  /** One lookup for every author on a thread, rather than one per comment. */
  private authorsOf(onThread: CommentRow[]): Map<string, UserRow> {
    const ids = [...new Set(onThread.map((comment) => comment.authorId).filter(isString))];
    if (ids.length === 0) return new Map();

    return new Map(
      this.db
        .select()
        .from(users)
        .where(inArray(users.id, ids))
        .all()
        .map((user) => [user.id, user]),
    );
  }

  private commentView(
    comment: CommentRow,
    author: UserRow | undefined,
    reactions: ReactionView[] = [],
  ): CommentView {
    const deleted = comment.deletedAt !== null;

    return {
      id: comment.id,
      threadId: comment.threadId,
      // A closed account keeps its place in the conversation without its name.
      author:
        author && !author.deletedAt
          ? { id: author.id, email: author.email, displayName: author.displayName }
          : null,
      // The body of a deleted comment is never served, not even to whoever
      // deleted it. There is no screen that should show it again.
      body: deleted ? DELETED_PLACEHOLDER : comment.body,
      createdAt: comment.createdAt,
      editedAt: comment.editedAt,
      deleted,
      authorKind: (comment.authorKind as AuthorKind) ?? 'user',
      authorLabel: comment.authorLabel,
      reactions: deleted ? [] : reactions,
    };
  }
}

/** What can be commented on in a deck: each slide's label, and each object's slide and label. */
export interface SlideTargets {
  slides: Map<string, string>;
  elements: Map<string, { slideId: string; label: string }>;
}

/** Builds a slide (or object) anchor against the deck as it stands now. */
function resolveSlideAnchor(artifactType: string, targets: SlideTargets | undefined, position: { slideId: string; elementId?: string | null }): SlideAnchor {
  if (!findDriver(artifactType)?.anchors.kinds.includes('slide')) throw new ApiError('validation_failed', 'Only a deck has slides to comment on.');
  const element = position.elementId ? targets?.elements.get(position.elementId) : undefined;
  if (position.elementId && !element) throw new ApiError('validation_failed', 'That object is not in the deck as it stands now. It may have been deleted.');
  const slideId = element?.slideId ?? position.slideId;
  const label = element?.label ?? targets?.slides.get(slideId);
  if (label === undefined) throw new ApiError('validation_failed', 'That slide is not in the deck as it stands now. It may have been deleted.');
  return { kind: 'slide', slideId, elementId: position.elementId ?? null, snippet: label.replace(/\s+/g, ' ').trim().slice(0, 280) };
}

/** Builds a PDF page highlight or area-pin anchor. */
function resolvePdfAnchor(
  artifact: { type: string; content: string },
  position: {
    pdfPage: number;
    mode: 'text' | 'area';
    rects: { x: number; y: number; w: number; h: number }[];
    snippet?: string | null;
    prefix?: string | null;
    suffix?: string | null;
  },
): AnyAnchor {
  if (!findDriver(artifact.type)?.anchors.kinds.includes('pdf')) {
    throw new ApiError('validation_failed', 'Only a PDF has pages to comment on.');
  }
  let pageCount = 0;
  try {
    const parsed = JSON.parse(artifact.content) as { pageCount?: unknown };
    if (typeof parsed.pageCount === 'number') pageCount = parsed.pageCount;
  } catch {
    // ignore malformed manifest
  }
  if (pageCount > 0 && (position.pdfPage < 1 || position.pdfPage > pageCount)) {
    throw new ApiError('validation_failed', `Page ${position.pdfPage} is out of range for this PDF.`);
  }
  const cleanSnippet = (position.snippet ?? '').replace(/\s+/g, ' ').trim().slice(0, 280) || `Page ${position.pdfPage}`;
  const cleanPrefix = (position.prefix ?? '').replace(/\s+/g, ' ').trim().slice(0, 80);
  const cleanSuffix = (position.suffix ?? '').replace(/\s+/g, ' ').trim().slice(0, 80);
  return {
    kind: 'pdf',
    page: position.pdfPage,
    mode: position.mode,
    rects: position.rects,
    snippet: cleanSnippet,
    ...(cleanPrefix ? { prefix: cleanPrefix } : {}),
    ...(cleanSuffix ? { suffix: cleanSuffix } : {}),
  };
}

/** Builds a widget (or data point) anchor against the dashboard's widgets as they stand now. */
function resolveWidgetAnchor(
  artifactType: string,
  widgets: Map<string, string> | undefined,
  position: { widgetId: string; key?: string | null },
): WidgetAnchor | DatumAnchor {
  const kinds = findDriver(artifactType)?.anchors.kinds ?? [];
  if (!kinds.includes('widget')) {
    throw new ApiError('validation_failed', 'Only a dashboard has widgets to comment on.');
  }
  const label = widgets?.get(position.widgetId);
  if (label === undefined) {
    throw new ApiError('validation_failed', 'That widget is not on the dashboard as it stands now. It may have been deleted.');
  }
  const snippet = label.replace(/\s+/g, ' ').trim().slice(0, 280);
  if (position.key !== undefined && position.key !== null) {
    if (!kinds.includes('datum')) throw new ApiError('validation_failed', 'This artifact has no data points to comment on.');
    const key = String(position.key).slice(0, 500);
    if (!key) throw new ApiError('validation_failed', 'position.key must name the data point, such as its category.');
    return { kind: 'datum', widgetId: position.widgetId, key, snippet };
  }
  return { kind: 'widget', widgetId: position.widgetId, snippet };
}

/** Builds a block anchor against the doc's blocks as they stand now. */
function resolveBlockAnchor(
  artifactType: string,
  blocks: Map<string, DocBlock> | undefined,
  position: { blockId: string; from?: number | null; to?: number | null },
): BlockAnchor {
  if (!findDriver(artifactType)?.anchors.kinds.includes('block')) {
    throw new ApiError('validation_failed', 'Only a doc has blocks to comment on. Use a passage or an element.');
  }
  const block = blocks?.get(position.blockId);
  if (block === undefined) {
    throw new ApiError(
      'validation_failed',
      'That block is not in the doc as it stands now. It may have been deleted; select it again.',
    );
  }
  const from = position.from ?? null;
  const to = position.to ?? null;
  if ((from === null) !== (to === null)) {
    throw new ApiError('validation_failed', 'Give both from and to for a range, or neither for the whole block.');
  }
  if (from !== null && to !== null) {
    if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to <= from || to > block.counted.length) {
      throw new ApiError('validation_failed', `The range must sit inside the block's ${block.counted.length} characters.`);
    }
  }
  const snippet = (from !== null && to !== null ? block.counted.slice(from, to) : block.text || block.label).replace(/\s+/g, ' ').trim().slice(0, 280);
  return { kind: 'block', blockId: position.blockId, from, to, snippet };
}

const EMOJI = /^(?:\p{Extended_Pictographic}|\p{Emoji_Presentation})/u;

function requireEmoji(value: string): string {
  const emoji = value.trim();
  if (!emoji || emoji.length > 16 || !EMOJI.test(emoji)) {
    throw new ApiError('validation_failed', 'A reaction is a single emoji, such as 👍.');
  }
  return emoji;
}

function requireBody(body: unknown): string {
  if (typeof body !== 'string' || body.trim().length === 0) {
    throw new ApiError('validation_failed', 'A comment needs something in it.');
  }
  if (body.length > MAX_COMMENT_LENGTH) {
    throw new ApiError(
      'validation_failed',
      `A comment can be up to ${MAX_COMMENT_LENGTH} characters. That one is ${body.length}.`,
    );
  }
  return body.trim();
}

function explainAnchorProblem(
  reason: 'too-short' | 'too-long' | 'not-found' | 'ambiguous',
): string {
  switch (reason) {
    case 'too-short':
      return 'Select a few more words. A very short passage appears too often to be found again after an edit.';
    case 'too-long':
      return 'That selection is too long to anchor to. Pick a sentence or two.';
    case 'not-found':
      return 'That passage is not in the artifact as it stands now. Read it again and quote from the current version.';
    case 'ambiguous':
      return 'That text appears under more than one heading, so it does not say which one you mean. Name the heading, or quote a longer passage that only appears once.';
  }
}

function explainElementProblem(
  reason: 'not-found' | 'no-source-position' | 'repeated-id',
): string {
  switch (reason) {
    case 'not-found':
      return 'That element is not in the artifact as it stands now. Read it again and point at something in the current version.';
    case 'no-source-position':
      return 'That element was added by the parser rather than written in the page, so there is nothing in the source to point at. Pick the element around it.';
    case 'repeated-id':
      return 'The page uses that id more than once, so it does not say which element you mean. Point at it by path instead.';
  }
}

/**
 * The anchor columns for a thread, from the anchor it was given. One place, so
 * a new anchor kind cannot half-land.
 */
function columnsFor(anchor: Anchor | AnyAnchor): Pick<CommentThreadRow, 'anchorKind' | 'anchorTarget' | 'anchorData'> {
  const stored = toStored(anchor);
  return { anchorKind: stored.kind, anchorTarget: stored.target, anchorData: JSON.stringify(stored.data) };
}

/** The stored anchor of a row. */
export function storedOf(row: Pick<CommentThreadRow, 'anchorKind' | 'anchorTarget' | 'anchorData'>): StoredAnchor {
  return parseStored(row.anchorKind, row.anchorTarget, row.anchorData);
}

function isString(value: string | null): value is string {
  return value !== null;
}

/** Re-exported so callers do not need to reach into the anchor module. */
export { gt };

/**
 * The format of an artifact's text, from its type's driver. A doc's text is its
 * Markdown snapshot, so its comments anchor like Markdown. Unknown types are
 * treated as HTML, the stricter path, as they always were.
 */
function formatOf(type: string): ContentFormat {
  return findDriver(type)?.contentFormat ?? 'html';
}
