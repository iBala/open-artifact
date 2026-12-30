/**
 * Artifact storage: create, read, update, delete.
 *
 * Two rules worth knowing before reading the code:
 *
 * 1. Every write also writes a version row. Versions are internal — no UI, no CLI
 *    exposure — but they mean an accidental overwrite is recoverable and comment
 *    anchors have a previous text to re-match against.
 *
 * 2. Updates carry the version they were based on. If it does not match what is
 *    stored, the update is rejected. Two agents publishing to the same artifact is
 *    a realistic accident, and silently keeping only the last one loses work.
 */

import { eq, and, desc, sql } from 'drizzle-orm';
import type { ArtifactType, ShareRole } from '@open-artifact/shared';
import { isArtifactType } from '@open-artifact/shared';
import type { Db } from '../db/index.js';
import { artifacts, artifactVersions, artifactStars, assets, type ArtifactRow } from '../db/schema.js';
import { newId, newSlug } from '../ids.js';
import { nowIso } from '../time.js';
import { ApiError, notFound } from '../errors.js';
import { deriveTitle } from './title.js';
import { driverFor } from '../types/registry.js';
import { SYSTEM_ACTOR, type EventActor, type EventBus } from '../events/bus.js';

export interface CreateArtifactInput {
  ownerId: string;
  type: string;
  content: string;
  /** Optional. When given it is kept as-is and never re-derived on later updates. */
  title?: string | undefined;
  /**
   * The MCP connection that published this, stamped so the connection can later
   * find and edit its own work. Null, or left out, for the CLI and the web.
   */
  connectionId?: string | null;
  /**
   * The workspace it belongs to. Left out: the owner's default workspace (see
   * workspaceFor), so callers that predate workspaces keep working.
   */
  workspaceId?: string | null;
  /** Optional explicit workspace-wide role; when omitted, inherits the workspace's default share role. */
  workspaceRole?: ShareRole | null;
  /** Optional Teamspace placement (already authorized by caller). */
  teamspaceId?: string | null;
  teamspaceFolderId?: string | null;
  /** Who made it, for its event (actorOf(caller)). Left out: the owner. */
  actor?: EventActor;
}

export interface UpdateArtifactInput {
  content: string;
  type?: string | undefined;
  title?: string | undefined;
  /** The version the caller last saw. Anything else means someone got there first. */
  baseVersion: number;
  /** Who made the change, for its event (actorOf(caller)). Left out: the owner. */
  actor?: EventActor;
}

export interface ArtifactSummary {
  id: string;
  slug: string;
  ownerId: string;
  /** 1 when anybody with the link can read it. Kept as the stored 0/1. */
  isPublic: number;
  /** When everybody but the owner loses access. Null means never. */
  expiresAt: string | null;
  type: ArtifactType;
  title: string;
  version: number;
  createdAt: string;
  updatedAt: string;
  teamspaceId?: string | null;
  teamspaceFolderId?: string | null;
}

export interface ArtifactDetail extends ArtifactSummary {
  content: string;
}

export interface ArtifactServiceOptions {
  db: Db;
  maxArtifactBytes: number;
  /** How much one person may keep. Checked before every create. */
  maxArtifactsPerUser?: number;
  maxStorageBytesPerUser?: number;
  /**
   * Once existing Markdown has been converted to docs, new Markdown publishes
   * become docs too, so there is one kind of document from then on.
   */
  markdownPublishesAsDoc?: boolean;
}

export class ArtifactService {
  /**
   * Called after a doc's whole text is replaced through update(), by the API,
   * the CLI or an agent. The live-editing server sets it, so the new text merges
   * into the live document instead of being overwritten by its next store.
   */
  onDocReplaced: ((artifactId: string, content: string) => void) | null = null;


  /**
   * Where changes are announced (artifact.created, .updated, .deleted). Durable
   * subscribers (the webhook outbox) write inside the change's own transaction.
   */
  events: EventBus | null = null;

  /**
   * The workspace a new artifact lands in when the caller names none: the
   * owner's default. Set by the app; without it, the instance default.
   */
  workspaceFor: ((ownerId: string) => string | null) | null = null;

  /**
   * Default workspace-wide share role stamped onto newly created artifacts in
   * a workspace (e.g. 'viewer', 'commenter', 'editor'), or null for private.
   */
  defaultWorkspaceRoleFor: ((workspaceId: string) => ShareRole | null) | null = null;

  private readonly db: Db;
  private readonly markdownPublishesAsDoc: boolean;
  private readonly maxArtifactBytes: number;
  private readonly maxArtifactsPerUser: number;
  private readonly maxStorageBytesPerUser: number;

  constructor({
    db,
    maxArtifactBytes,
    maxArtifactsPerUser = Number.MAX_SAFE_INTEGER,
    maxStorageBytesPerUser = Number.MAX_SAFE_INTEGER,
    markdownPublishesAsDoc = false,
  }: ArtifactServiceOptions) {
    this.markdownPublishesAsDoc = markdownPublishesAsDoc;
    this.db = db;
    this.maxArtifactBytes = maxArtifactBytes;
    this.maxArtifactsPerUser = maxArtifactsPerUser;
    this.maxStorageBytesPerUser = maxStorageBytesPerUser;
  }

  /**
   * What one person is currently using.
   *
   * Counted over current content rather than every version, because version
   * history is ours for recovering from an accident, not something to bill
   * somebody's quota for.
   */
  usageOf(ownerId: string): { artifacts: number; bytes: number } {
    const artifactStats = this.db
      .select({
        count: sql<number>`count(*)`,
        bytes: sql<number>`coalesce(sum(${artifacts.contentBytes}), 0)`,
      })
      .from(artifacts)
      .where(eq(artifacts.ownerId, ownerId))
      .get();

    const artifactCount = Number(artifactStats?.count ?? 0);
    const contentBytes = Number(artifactStats?.bytes ?? 0);
    if (artifactCount === 0) {
      return { artifacts: 0, bytes: 0 };
    }

    // Uploaded files count too: a person's storage is everything they keep here.
    const fileStats = this.db
      .select({
        bytes: sql<number>`coalesce(sum(${assets.bytes}), 0)`,
      })
      .from(assets)
      .innerJoin(artifacts, eq(assets.artifactId, artifacts.id))
      .where(eq(artifacts.ownerId, ownerId))
      .get();

    return {
      artifacts: artifactCount,
      bytes: contentBytes + Number(fileStats?.bytes ?? 0),
    };
  }

  /** Throws unless this person has room for this many more bytes, as for an upload. */
  requireStorage(ownerId: string, incomingBytes: number): void {
    const usage = this.usageOf(ownerId);
    if (usage.bytes + incomingBytes > this.maxStorageBytesPerUser) {
      throw new ApiError(
        'validation_failed',
        `That would put you over the ${formatBytes(this.maxStorageBytesPerUser)} this instance allows per person. Delete something first.`,
        { usedBytes: usage.bytes, limit: this.maxStorageBytesPerUser },
      );
    }
  }

  private requireRoom(ownerId: string, incomingBytes: number): void {
    const usage = this.usageOf(ownerId);

    if (usage.artifacts >= this.maxArtifactsPerUser) {
      throw new ApiError(
        'validation_failed',
        `You have ${usage.artifacts} artifacts, which is all this instance allows. Delete something first.`,
        { artifacts: usage.artifacts, limit: this.maxArtifactsPerUser },
      );
    }

    if (usage.bytes + incomingBytes > this.maxStorageBytesPerUser) {
      throw new ApiError(
        'validation_failed',
        `That would put you over the ${formatBytes(this.maxStorageBytesPerUser)} this instance allows per person. Delete something first.`,
        { usedBytes: usage.bytes, limit: this.maxStorageBytesPerUser },
      );
    }
  }

  create(input: CreateArtifactInput): ArtifactDetail {
    const asked = this.requireType(input.type);
    const type = asked === 'markdown' && this.markdownPublishesAsDoc ? 'doc' : asked;
    // A new doc may start blank; text types need something to show.
    const content = this.requireContent(input.content, { allowEmpty: driverFor(type).allowsEmptyContent });
    const fallbackTitle = driverFor(type).fallbackTitle;
    const explicitTitle = normaliseGivenTitle(input.title);
    const isFallbackPlaceholder = explicitTitle !== null && explicitTitle === fallbackTitle;
    const contentBytes = Buffer.byteLength(content, 'utf8');
    this.requireRoom(input.ownerId, contentBytes);

    const timestamp = nowIso();
    const workspaceId = input.workspaceId ?? this.workspaceFor?.(input.ownerId) ?? 'wsp_default';
    const workspaceRole =
      input.workspaceRole !== undefined ? input.workspaceRole : (this.defaultWorkspaceRoleFor?.(workspaceId) ?? null);
    const row = {
      id: newId('art'),
      slug: newSlug(),
      ownerId: input.ownerId,
      connectionId: input.connectionId ?? null,
      type,
      title: explicitTitle ?? deriveTitle(type, content),
      titleIsExplicit: explicitTitle === null || isFallbackPlaceholder ? 0 : 1,
      content,
      contentBytes,
      currentVersion: 1,
      isPublic: 0,
      // Nobody else can reach it yet, so there is nothing to expire. The
      // deadline is stamped when it is first shared.
      expiresAt: null,
      createdAt: timestamp,
      updatedAt: timestamp,
      workspaceId,
      workspaceRole,
      teamspaceId: input.teamspaceId ?? null,
      teamspaceFolderId: input.teamspaceFolderId ?? null,
    };

    const event = this.db.transaction((tx) => {
      tx.insert(artifacts).values(row).run();
      tx.insert(artifactVersions)
        .values({
          id: newId('ver'),
          artifactId: row.id,
          version: 1,
          type: row.type,
          title: row.title,
          content: row.content,
          createdAt: timestamp,
        })
        .run();
      return this.events?.record(tx, 'artifact.created', { artifactId: row.id, type: row.type, ownerId: row.ownerId }, input.actor ?? ownerActor(row.ownerId));
    });

    if (event) this.events?.dispatch(event);
    return toDetail(row as ArtifactRow);
  }

  update(id: string, input: UpdateArtifactInput): ArtifactDetail {
    const existing = this.requireRow(id);
    const type = input.type === undefined ? existing.type : this.requireType(input.type);
    if (driverFor(existing.type).live !== driverFor(type).live) {
      // A doc's source of truth is its live document, not this text. Turning one
      // into the other would orphan comments and the live state, so it is a
      // separate, explicit conversion rather than a side effect of an update.
      throw new ApiError(
        'unsupported_type',
        driverFor(existing.type).live
          ? 'This is a doc. Send Markdown without changing the type, or create a new artifact for HTML.'
          : 'An existing artifact cannot become a doc by updating it. Create a new doc instead.',
      );
    }
    const content = this.requireContent(input.content, { allowEmpty: driverFor(type).allowsEmptyContent });
    const explicitTitle = normaliseGivenTitle(input.title);

    if (!Number.isInteger(input.baseVersion)) {
      throw new ApiError(
        'validation_failed',
        'baseVersion is required and must be the version number you last saw.',
      );
    }

    if (input.baseVersion !== existing.currentVersion) {
      throw new ApiError(
        'version_conflict',
        `This artifact has changed since you last read it. You based this update on version ${input.baseVersion}, but it is now at version ${existing.currentVersion}. Read it again and re-apply your change.`,
        { currentVersion: existing.currentVersion, baseVersion: input.baseVersion },
      );
    }

    const titleIsExplicit = explicitTitle !== null || existing.titleIsExplicit === 1;
    const title =
      explicitTitle ??
      // A title someone chose on purpose survives content updates; a derived one
      // follows the content.
      (existing.titleIsExplicit === 1 ? existing.title : deriveTitle(type as ArtifactType, content));

    const version = existing.currentVersion + 1;
    const timestamp = nowIso();
    const contentBytes = Buffer.byteLength(content, 'utf8');

    const event = this.db.transaction((tx) => {
      tx.update(artifacts)
        .set({
          type,
          content,
          contentBytes,
          title,
          titleIsExplicit: titleIsExplicit ? 1 : 0,
          currentVersion: version,
          updatedAt: timestamp,
        })
        // Guarding on the version here too closes the gap between the read above
        // and this write when two requests arrive at the same moment.
        .where(and(eq(artifacts.id, id), eq(artifacts.currentVersion, existing.currentVersion)))
        .run();

      tx.insert(artifactVersions)
        .values({
          id: newId('ver'),
          artifactId: id,
          version,
          type,
          title,
          content,
          createdAt: timestamp,
        })
        .run();
      return this.events?.record(tx, 'artifact.updated', { artifactId: id, type, version, versioned: true }, input.actor ?? ownerActor(existing.ownerId));
    });

    if (driverFor(type).live) {
      this.onDocReplaced?.(id, content);
    }
    if (event) this.events?.dispatch(event);
    return this.get(id);
  }

  get(id: string): ArtifactDetail {
    return toDetail(this.requireRow(id));
  }

  /** Records fresh activity (e.g. a dashboard dataset refresh) on an artifact's updatedAt timestamp. */
  touchUpdatedAt(id: string, timestamp: string = nowIso()): void {
    this.db.update(artifacts).set({ updatedAt: timestamp }).where(eq(artifacts.id, id)).run();
  }

  /**
   * Writes a doc's Markdown snapshot, derived from its live document.
   *
   * Unlike update(), there is no baseVersion: the live document already merged
   * every editor's changes, so there is nothing to conflict with. Most writes
   * refresh the text only. With `version: true` (the document went idle, or an
   * agent's batch landed) it also records a version, so history holds
   * meaningful states rather than one row per keystroke.
   */
  writeSnapshot(
    id: string,
    content: string,
    options: {
      version: boolean;
      /** Why a version is recorded: 'idle', 'agent', 'ai'. Kept on the version row. */
      reason?: string;
      /** The person a version is credited to, if any. */
      createdByUserId?: string | null;
      /** Who made the change, for its event. Left out: the person credited, or the server. */
      actor?: EventActor;
    },
  ): ArtifactDetail {
    const existing = this.requireRow(id);
    if (!driverFor(existing.type).live) {
      throw new ApiError('unsupported_type', 'Only a doc has a live snapshot.');
    }
    const fallbackTitle = driverFor(existing.type).fallbackTitle;
    const lockedExplicit = existing.titleIsExplicit === 1 && existing.title !== fallbackTitle;
    const title = lockedExplicit ? existing.title : deriveTitle(existing.type as ArtifactType, content);
    const unchanged = content === existing.content && title === existing.title;

    // A version is due when the text differs from the last one recorded, not
    // from the live snapshot, which earlier quiet writes already brought up to date.
    const lastRecorded = this.db
      .select({ content: artifactVersions.content, title: artifactVersions.title })
      .from(artifactVersions)
      .where(and(eq(artifactVersions.artifactId, id), eq(artifactVersions.version, existing.currentVersion)))
      .get();
    const versionDue =
      options.version && (lastRecorded?.content !== content || lastRecorded?.title !== title);
    if (unchanged && !versionDue) return toDetail(existing);

    const timestamp = nowIso();
    const version = versionDue ? existing.currentVersion + 1 : existing.currentVersion;
    const contentBytes = Buffer.byteLength(content, 'utf8');

    const event = this.db.transaction((tx) => {
      tx.update(artifacts)
        .set({
          content,
          contentBytes,
          title,
          ...(lockedExplicit ? {} : { titleIsExplicit: 0 }),
          currentVersion: version,
          updatedAt: unchanged ? existing.updatedAt : timestamp,
        })
        .where(eq(artifacts.id, id))
        .run();
      if (version !== existing.currentVersion) {
        tx.insert(artifactVersions)
          .values({
            id: newId('ver'),
            artifactId: id,
            version,
            type: existing.type,
            title,
            content,
            createdAt: timestamp,
            reason: options.reason ?? null,
            createdByUserId: options.createdByUserId ?? null,
          })
          .run();
      }
      return this.events?.record(
        tx,
        'artifact.updated',
        { artifactId: id, type: existing.type, version, versioned: version !== existing.currentVersion },
        options.actor ?? (options.createdByUserId ? { userId: options.createdByUserId, via: 'session' } : SYSTEM_ACTOR),
      );
    });
    if (event) this.events?.dispatch(event);
    return this.get(id);
  }

  /** Update the stored title for a live artifact (e.g. sheet `set_title` op) and keep future snapshots derived. */
  renameTitle(id: string, title: string): void {
    const clean = title.trim().slice(0, 300);
    if (!clean) return;
    this.db
      .update(artifacts)
      .set({ title: clean, titleIsExplicit: 0, updatedAt: nowIso() })
      .where(eq(artifacts.id, id))
      .run();
  }

  /** Null when there is no such artifact, for callers that must not throw. */
  findBySlug(slug: string): ArtifactDetail | null {
    const row = this.db.select().from(artifacts).where(eq(artifacts.slug, slug)).get();
    return row ? toDetail(row) : null;
  }

  getBySlug(slug: string): ArtifactDetail {
    const row = this.db.select().from(artifacts).where(eq(artifacts.slug, slug)).get();
    if (!row) throw notFound();
    return toDetail(row);
  }

  /** Everything this person published, newest change first; in one workspace when given. */
  listOwnedBy(ownerId: string, workspaceId?: string | null): ArtifactSummary[] {
    return this.db
      .select(ARTIFACT_SUMMARY_COLUMNS)
      .from(artifacts)
      .where(workspaceId ? and(eq(artifacts.workspaceId, workspaceId), eq(artifacts.ownerId, ownerId)) : eq(artifacts.ownerId, ownerId))
      .orderBy(desc(artifacts.updatedAt))
      .all()
      .map(toSummary);
  }

  /** The workspace an artifact belongs to, or null when there is no such artifact. */
  workspaceOf(id: string): string | null {
    return this.db.select({ id: artifacts.workspaceId }).from(artifacts).where(eq(artifacts.id, id)).get()?.id ?? null;
  }

  /** Everything one MCP connection published, newest change first. */
  listByConnection(connectionId: string, limit?: number): ArtifactSummary[] {
    const query = this.db
      .select(ARTIFACT_SUMMARY_COLUMNS)
      .from(artifacts)
      .where(eq(artifacts.connectionId, connectionId))
      .orderBy(desc(artifacts.updatedAt));
    const rows = limit === undefined ? query.all() : query.limit(limit).all();
    return rows.map(toSummary);
  }

  /**
   * The connection that created an artifact, for scoping the MCP tools. Returns
   * null for a CLI or web publish, and undefined when there is no such artifact —
   * so a caller can tell "not yours" apart from "does not exist" and word the two
   * differently.
   */
  connectionIdOf(id: string): string | null | undefined {
    const row = this.db
      .select({ connectionId: artifacts.connectionId })
      .from(artifacts)
      .where(eq(artifacts.id, id))
      .get();
    return row === undefined ? undefined : row.connectionId;
  }

  // -------------------------------------------------------------------------
  // Stars
  //
  // A star is one person's private bookmark. Access is checked by the route
  // before any of these run — you can only star what you can already see — so
  // these methods just record the fact.
  // -------------------------------------------------------------------------

  /**
   * Star or unstar an artifact for one person. Idempotent either way: starring
   * what is already starred, or unstarring what is not, both leave one honest
   * state and never throw. Returns whether it is starred afterwards.
   */
  setStar(userId: string, artifactId: string, starred: boolean): boolean {
    if (starred) {
      const existing = this.db
        .select({ id: artifactStars.id })
        .from(artifactStars)
        .where(and(eq(artifactStars.userId, userId), eq(artifactStars.artifactId, artifactId)))
        .get();
      if (!existing) {
        this.db
          .insert(artifactStars)
          .values({
            id: newId('star'),
            userId,
            artifactId,
            createdAt: nowIso(),
          })
          .run();
      }
    } else {
      this.db
        .delete(artifactStars)
        .where(and(eq(artifactStars.userId, userId), eq(artifactStars.artifactId, artifactId)))
        .run();
    }
    return starred;
  }

  /** Whether one person has starred one artifact. */
  isStarredBy(userId: string, artifactId: string): boolean {
    return (
      this.db
        .select({ id: artifactStars.id })
        .from(artifactStars)
        .where(and(eq(artifactStars.userId, userId), eq(artifactStars.artifactId, artifactId)))
        .get() !== undefined
    );
  }

  /**
   * The ids this person has starred, as a set for O(1) lookup while annotating a
   * list. One query rather than one per row.
   */
  starredArtifactIdsFor(userId: string): Set<string> {
    const rows = this.db
      .select({ artifactId: artifactStars.artifactId })
      .from(artifactStars)
      .where(eq(artifactStars.userId, userId))
      .all();
    return new Set(rows.map((row) => row.artifactId));
  }

  /** actor: who deleted it, for its event (actorOf(caller)). Left out: the owner. */
  delete(id: string, actor?: EventActor): void {
    const existing = this.requireRow(id);
    // Version rows and any stars go with it: the foreign keys cascade.
    const event = this.db.transaction((tx) => {
      // Recorded first, in the same transaction, so the event still knows the
      // artifact's workspace and a webhook payload can still say what it was.
      const recorded = this.events?.record(
        tx,
        'artifact.deleted',
        { artifactId: existing.id, type: existing.type, ownerId: existing.ownerId },
        actor ?? ownerActor(existing.ownerId),
      );
      tx.delete(artifacts).where(eq(artifacts.id, existing.id)).run();
      return recorded;
    });
    if (event) this.events?.dispatch(event);
  }

  /** How many versions an artifact has. Internal; used by tests and by anchor re-matching. */
  versionCount(id: string): number {
    return this.db
      .select()
      .from(artifactVersions)
      .where(eq(artifactVersions.artifactId, id))
      .all().length;
  }

  private requireRow(id: string): ArtifactRow {
    const row = this.db.select().from(artifacts).where(eq(artifacts.id, id)).get();
    if (!row) throw notFound();
    return row;
  }

  private requireType(type: string): ArtifactType {
    if (!isArtifactType(type)) {
      throw new ApiError(
        'unsupported_type',
        `Artifacts can be "markdown", "html" or "doc". Got "${type}".`,
      );
    }
    return type;
  }

  private requireContent(content: string, options: { allowEmpty?: boolean } = {}): string {
    if (typeof content !== 'string' || (content.length === 0 && !options.allowEmpty)) {
      throw new ApiError('validation_failed', 'content is required and cannot be empty.');
    }
    const bytes = Buffer.byteLength(content, 'utf8');
    if (bytes > this.maxArtifactBytes) {
      throw new ApiError(
        'payload_too_large',
        `This artifact is ${formatBytes(bytes)}. This instance accepts up to ${formatBytes(this.maxArtifactBytes)}.`,
        { bytes, maxBytes: this.maxArtifactBytes },
      );
    }
    return content;
  }
}

function normaliseGivenTitle(title: string | undefined): string | null {
  if (title === undefined) return null;
  const trimmed = title.replace(/\s+/g, ' ').trim();
  if (trimmed.length === 0) {
    throw new ApiError('validation_failed', 'title cannot be blank. Leave it out to derive one.');
  }
  return trimmed.slice(0, 200);
}

const ARTIFACT_SUMMARY_COLUMNS = {
  id: artifacts.id,
  slug: artifacts.slug,
  ownerId: artifacts.ownerId,
  isPublic: artifacts.isPublic,
  expiresAt: artifacts.expiresAt,
  type: artifacts.type,
  title: artifacts.title,
  currentVersion: artifacts.currentVersion,
  createdAt: artifacts.createdAt,
  updatedAt: artifacts.updatedAt,
  teamspaceId: artifacts.teamspaceId,
  teamspaceFolderId: artifacts.teamspaceFolderId,
};

type ArtifactSummaryRow = Pick<
  ArtifactRow,
  | 'id'
  | 'slug'
  | 'ownerId'
  | 'isPublic'
  | 'expiresAt'
  | 'type'
  | 'title'
  | 'currentVersion'
  | 'createdAt'
  | 'updatedAt'
  | 'teamspaceId'
  | 'teamspaceFolderId'
>;

function toSummary(row: ArtifactSummaryRow): ArtifactSummary {
  return {
    id: row.id,
    slug: row.slug,
    ownerId: row.ownerId,
    isPublic: row.isPublic,
    expiresAt: row.expiresAt,
    type: row.type as ArtifactType,
    title: row.title,
    version: row.currentVersion,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    teamspaceId: row.teamspaceId ?? null,
    teamspaceFolderId: row.teamspaceFolderId ?? null,
  };
}

function toDetail(row: ArtifactRow): ArtifactDetail {
  return { ...toSummary(row), content: row.content };
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} bytes`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** The actor when a caller named none: the owner, in the browser. */
function ownerActor(ownerId: string): EventActor {
  return { userId: ownerId, via: 'session' };
}
