/**
 * Artifact type drivers.
 *
 * Each kind of artifact (html, markdown, doc, and later dashboard) is one
 * driver, registered in one place (registry.ts). Code that used to ask
 * `type === 'doc'` asks the driver instead: is it live, may it be empty, does
 * it have pages, what ops does it take, what may a commenter change live.
 *
 * A new type is a new driver plus its own tools; the routes, the realtime
 * server, the ops kernel and comments do not change.
 */

import type * as Y from 'yjs';
import type { ZodType } from 'zod';
import type { ContentFormat } from '@open-artifact/shared';
import type { AnchorResolver } from '../comments/anchor-model.js';

/** A file an artifact can be exported as, from GET /api/artifacts/:id/export. */
export type ExportFormatName = 'md' | 'html' | 'docx' | 'pdf' | 'pptx';

/** Who made a change applied through ops, as recorded on suggestions and versions. */
export interface OpsAuthor {
  /** A user id, or the MCP connection id for a connected agent. */
  id: string;
  kind: 'user' | 'ai' | 'agent';
  name: string;
}

/** One problem with one op, worded so an agent can correct itself. */
export interface OpsError {
  /** The op's position in the batch; -1 for the batch as a whole. */
  index: number;
  /** A short rule name, such as 'unknown_block' or 'stale_revision'. */
  rule: string;
  message: string;
  /** The item the error is about (a block, a widget), when there is one. */
  target?: string;
  /** Kept for docs: the block an error is about. */
  blockId?: string;
}

export interface OpsApplyOptions {
  mode: 'suggest' | 'direct';
  author: OpsAuthor;
  /** The comment thread this batch answers. */
  threadId?: string;
  /** Refuse the whole batch unless the artifact is still at this revision. */
  baseRevision?: string;
}

/** What a driver's apply returns. Never throws for a bad op. */
export interface OpsOutcome {
  ok: boolean;
  applied: number;
  errors: OpsError[];
  /** The revision after the batch (or as it stands, when refused). */
  revision: string;
  /** Ids of items the batch created (blocks, widgets, datasets...). */
  created: string[];
  /** Ids of suggestions the batch created, in suggest mode. */
  suggestionIds: string[];
  /** A short sentence saying what changed, for agents. */
  summary?: string;
  /** Anything else the type reports about the batch (a dashboard's broken widgets), passed through to the caller. */
  extra?: Record<string, unknown>;
}

/** The ops a live type takes, defined once in Zod and applied to its Y.Doc. */
export interface OpsDriver<Op = unknown> {
  /** One op. MCP inputSchema, REST validation and OpenAPI come from this. */
  schema: ZodType<Op>;
  /** The most ops one batch may carry. */
  maxBatch: number;
  /** Shape errors in raw ops, before anything is applied. Empty when all are fine. */
  validate(raw: unknown[]): OpsError[];
  /** Applies a batch in one Yjs transaction: all of it, or none of it. */
  apply(document: Y.Doc, ops: Op[], options: OpsApplyOptions): OpsOutcome;
  /**
   * Ops an agent with edit access may apply directly even when the owner lets
   * agents only suggest, because they cannot be held as a suggestion at all
   * (a dashboard's data pushes). Given the raw, unchecked ops.
   */
  agentMayApplyDirectly?(ops: unknown[]): boolean;
}

/** Who is sending a live update that the guard checks. */
export interface GuardSubject {
  id: string;
  /** The name their account shows. */
  name: string;
  /** What their connection may do: a commenter, or an editor (only for types that guard editors). */
  role?: 'commenter' | 'editor';
}

/** How a live type's Y.Doc maps to the text kept in artifacts.content. */
export interface LiveDriver {
  /** A fresh Y.Doc for an artifact that has never been live, from its stored text. */
  seed(content: string): Y.Doc;
  /**
   * Runs before every store. Cleans the state server-side (whatever a client
   * wrote straight into the Yjs state, only what the type allows is kept),
   * then reads off what the rest of the server needs from it, in one pass.
   */
  settle(document: Y.Doc): {
    /** The text snapshot kept in artifacts.content. */
    snapshot: string;
    /** Ids comments can anchor to that exist now, to mark threads lost or found. */
    anchorTargets: Set<string>;
    /** Counts of what the clean-up dropped, or null when nothing was. */
    dropped: Record<string, number> | null;
  };
  /** The text snapshot of the live state as it stands, without changing it. */
  snapshot(document: Y.Doc): string;
  /** Replaces the whole content, as a minimal diff, so people editing keep their places. */
  replace(document: Y.Doc, content: string): void;
  /**
   * What a commenter may change live: null when the update only touches their
   * own suggestions, otherwise why not. Viewers never get a writable socket.
   */
  guard(before: Y.Doc, update: Uint8Array, subject: GuardSubject): string | null;
  /** A short fingerprint of the current state, for base_revision. */
  revision(document: Y.Doc): string;
  /**
   * Editors' live updates go through guard too, not only commenters'. A
   * dashboard's editor may not repoint its datasets over the socket.
   */
  guardsEditors?: boolean;
  /**
   * Only people who may comment join the live connection, because the live
   * state holds more than a viewer may see. Viewers read over REST.
   */
  commentersOnly?: boolean;
}

/** Title and plain text of the content, for lists, search and descriptions. */
export interface Projection {
  title: string | null;
  text: string;
}

export interface ArtifactTypeDriver<Op = unknown> {
  type: string;
  /** Edited live through the realtime server (has a Y.Doc), or plain stored text. */
  live: boolean;
  /** The format of the text in artifacts.content. */
  contentFormat: ContentFormat;
  /** What to call one in a sentence: "doc", "page", "document". */
  noun: string;
  /** A new one may start with no content. */
  allowsEmptyContent: boolean;
  /** The title shown when the content gives none. */
  fallbackTitle: string | null;
  /** Has sub-pages, page settings and a page lock. */
  pages: boolean;
  /** The server's AI may answer comment threads on it. */
  aiComments: boolean;
  /** What it can be exported as. Empty: no export. */
  exports: readonly ExportFormatName[];
  /**
   * The content as somebody who can only view may have it, for types whose
   * content holds more than that (a deck's speaker notes). Absent: all of it.
   */
  viewerContent?(content: string): string;
  /**
   * The words in the content, for search, link previews and plain reading, for
   * types whose content also holds their structure. Absent: the content.
   */
  readableText?(content: string, reader: { mayComment: boolean }): string;
  /** Comment anchors it supports, and how they are found again after a change. */
  anchors: AnchorResolver;
  /** Present for live types. */
  liveDoc?: LiveDriver;
  /** Present for types edited by ops (doc, dashboard). */
  ops?: OpsDriver<Op>;
  /** The authoring guide agents read before creating or editing one. */
  guide?(): string;
}
