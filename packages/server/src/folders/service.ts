/**
 * A person's own folders.
 *
 * Folders are private filing, like stars. They are held against the person, not
 * the artifact, so nobody else can see them, and on their own they grant
 * nothing: you can only file what you can already open. Sharing a folder is
 * separate (folders/sharing.ts), and only ever reaches artifacts its owner
 * owns. Deleting a folder takes its subfolders with it but never an artifact;
 * what was in it simply becomes unfiled.
 */

import { and, eq, inArray, isNull } from 'drizzle-orm';
import type { Db } from '../db/index.js';
import { artifacts, folders, folderItems, folderShares, folderDomainShares, type FolderRow } from '../db/schema.js';
import { DEFAULT_WORKSPACE_ID } from '../workspaces/service.js';
import { newId } from '../ids.js';
import { nowIso } from '../time.js';
import { ApiError, notFound } from '../errors.js';

/** The glyphs a folder can show. A fixed set, so the client can draw every one. */
export const FOLDER_ICONS = [
  'folder',
  'flag',
  'users',
  'coin',
  'code',
  'book',
  'star',
  'rocket',
  'bolt',
  'heart',
] as const;
export const FOLDER_COLORS = ['gray', 'blue', 'purple', 'green', 'orange', 'red', 'teal', 'pink'] as const;

export const MAX_FOLDER_NAME_LENGTH = 100;
/** Deep enough for any real filing, shallow enough that the sidebar stays usable. */
export const MAX_FOLDER_DEPTH = 6;
export const MAX_FOLDERS_PER_USER = 500;

export interface FolderView {
  id: string;
  parentId: string | null;
  name: string;
  icon: string | null;
  color: string | null;
  position: number;
  /** Whether it is shared with anybody (in the listing only). */
  shared?: boolean;
}

export interface FolderItemView {
  artifactId: string;
  folderId: string;
  position: number;
}

export interface FolderChanges {
  name?: unknown;
  parentId?: unknown;
  icon?: unknown;
  color?: unknown;
  position?: unknown;
}

export class FolderService {
  private readonly db: Db;

  constructor(db: Db) {
    this.db = db;
  }

  /** The person's folders, in one workspace when given (each workspace has its own). */
  list(userId: string, workspaceId?: string | null): { folders: FolderView[]; items: FolderItemView[] } {
    const rows = this.db
      .select()
      .from(folders)
      .where(workspaceId ? and(eq(folders.userId, userId), eq(folders.workspaceId, workspaceId)) : eq(folders.userId, userId))
      .all();
    const inScope = new Set(rows.map((row) => row.id));
    const ids = [...inScope];
    const withShares = new Set(
      ids.length === 0
        ? []
        : [
            ...this.db.select({ id: folderShares.folderId }).from(folderShares).where(inArray(folderShares.folderId, ids)).all(),
            ...this.db
              .select({ id: folderDomainShares.folderId })
              .from(folderDomainShares)
              .where(inArray(folderDomainShares.folderId, ids))
              .all(),
          ].map((row) => row.id),
    );
    return {
      folders: rows.map((row) => ({
        ...toView(row),
        shared: row.isPublic === 1 || row.workspaceRole !== null || withShares.has(row.id),
      })),
      items: this.db
        .select()
        .from(folderItems)
        .where(eq(folderItems.userId, userId))
        .all()
        .filter((item) => inScope.has(item.folderId))
        .map((item) => ({
          artifactId: item.artifactId,
          folderId: item.folderId,
          position: item.position,
        })),
    };
  }

  create(userId: string, input: FolderChanges, workspaceId: string = DEFAULT_WORKSPACE_ID): FolderView {
    const count = this.db.select().from(folders).where(eq(folders.userId, userId)).all().length;
    if (count >= MAX_FOLDERS_PER_USER) {
      throw new ApiError(
        'validation_failed',
        `You have ${MAX_FOLDERS_PER_USER} folders, which is the most anybody can have. Delete one first.`,
      );
    }

    const parentId = this.requireParent(userId, input.parentId ?? null, null);
    if (parentId && this.requireOwn(userId, parentId).workspaceId !== workspaceId) {
      throw new ApiError('validation_failed', 'A folder goes inside a folder of the same workspace.');
    }
    const timestamp = nowIso();
    const row: FolderRow = {
      id: newId('fld'),
      userId,
      parentId,
      name: requireName(input.name),
      icon: optionalChoice('icon', input.icon, FOLDER_ICONS),
      color: optionalChoice('color', input.color, FOLDER_COLORS),
      position:
        input.position === undefined ? this.nextPosition(userId, parentId) : requirePosition(input.position),
      createdAt: timestamp,
      updatedAt: timestamp,
      workspaceId,
      isPublic: 0,
      expiresAt: null,
      workspaceRole: null,
    };
    this.db.insert(folders).values(row).run();
    return toView(row);
  }

  update(userId: string, folderId: string, changes: FolderChanges): FolderView {
    const existing = this.requireOwn(userId, folderId);
    const next: Partial<FolderRow> = { updatedAt: nowIso() };

    if (changes.name !== undefined) next.name = requireName(changes.name);
    if (changes.icon !== undefined) next.icon = optionalChoice('icon', changes.icon, FOLDER_ICONS);
    if (changes.color !== undefined) next.color = optionalChoice('color', changes.color, FOLDER_COLORS);
    if (changes.position !== undefined) next.position = requirePosition(changes.position);
    if (changes.parentId !== undefined) {
      next.parentId = this.requireParent(userId, changes.parentId, existing.id);
      if (next.parentId && this.requireOwn(userId, next.parentId).workspaceId !== existing.workspaceId) {
        throw new ApiError('validation_failed', 'A folder goes inside a folder of the same workspace.');
      }
    }

    this.db.update(folders).set(next).where(eq(folders.id, folderId)).run();
    return toView({ ...existing, ...next });
  }

  /** Subfolders go with it; artifacts never do. They become unfiled. */
  delete(userId: string, folderId: string): void {
    this.requireOwn(userId, folderId);
    this.db.delete(folders).where(eq(folders.id, folderId)).run();
  }

  /**
   * Files an artifact in one of the person's folders, or unfiles it when
   * folderId is null. Moving it is the same call: an artifact sits in one
   * folder per person. The caller checks the person can view the artifact.
   */
  file(userId: string, artifactId: string, folderId: string | null, position?: unknown): void {
    if (folderId === null) {
      this.db
        .delete(folderItems)
        .where(and(eq(folderItems.userId, userId), eq(folderItems.artifactId, artifactId)))
        .run();
      return;
    }

    const folder = this.requireOwn(userId, folderId);
    const artifact = this.db
      .select({ workspaceId: artifacts.workspaceId })
      .from(artifacts)
      .where(eq(artifacts.id, artifactId))
      .get();
    if (artifact && artifact.workspaceId !== folder.workspaceId) {
      throw new ApiError('validation_failed', 'That artifact belongs to another workspace than this folder.');
    }
    const at = position === undefined ? this.nextItemPosition(folderId) : requirePosition(position);
    const existing = this.db
      .select()
      .from(folderItems)
      .where(and(eq(folderItems.userId, userId), eq(folderItems.artifactId, artifactId)))
      .get();

    if (existing) {
      this.db
        .update(folderItems)
        .set({ folderId, position: at })
        .where(eq(folderItems.id, existing.id))
        .run();
      return;
    }

    this.db
      .insert(folderItems)
      .values({ id: newId('fli'), userId, folderId, artifactId, position: at, createdAt: nowIso() })
      .run();
  }

  /** Where this person filed an artifact, or null. */
  folderOf(userId: string, artifactId: string): string | null {
    return (
      this.db
        .select()
        .from(folderItems)
        .where(and(eq(folderItems.userId, userId), eq(folderItems.artifactId, artifactId)))
        .get()?.folderId ?? null
    );
  }

  /** Someone else's folder, or one that does not exist, is the same "not found". */
  private requireOwn(userId: string, folderId: string): FolderRow {
    const row = this.db
      .select()
      .from(folders)
      .where(and(eq(folders.id, folderId), eq(folders.userId, userId)))
      .get();
    if (!row) throw notFound('folder');
    return row;
  }

  /**
   * A parent must be the person's own folder, must not be the folder itself or
   * anything inside it (that would detach a loop from the tree), and must not
   * push the tree past the depth limit.
   */
  private requireParent(userId: string, parentId: unknown, movingId: string | null): string | null {
    if (parentId === null) return null;
    if (typeof parentId !== 'string') {
      throw new ApiError('validation_failed', 'parentId must be a folder id or null.');
    }

    let depth = 1;
    let cursor: string | null = parentId;
    while (cursor !== null) {
      if (cursor === movingId) {
        throw new ApiError('validation_failed', 'A folder cannot go inside itself.');
      }
      cursor = this.requireOwn(userId, cursor).parentId;
      depth += 1;
    }
    if (depth + (movingId ? this.heightBelow(movingId) : 0) > MAX_FOLDER_DEPTH) {
      throw new ApiError(
        'validation_failed',
        `Folders go ${MAX_FOLDER_DEPTH} levels deep at most.`,
      );
    }
    return parentId;
  }

  /** How many levels of subfolders sit under this one. */
  private heightBelow(folderId: string): number {
    const children = this.db.select().from(folders).where(eq(folders.parentId, folderId)).all();
    return children.reduce((height, child) => Math.max(height, 1 + this.heightBelow(child.id)), 0);
  }

  private nextPosition(userId: string, parentId: string | null): number {
    const siblings = this.db
      .select()
      .from(folders)
      .where(
        and(
          eq(folders.userId, userId),
          parentId === null ? isNull(folders.parentId) : eq(folders.parentId, parentId),
        ),
      )
      .all();
    return siblings.reduce((max, folder) => Math.max(max, folder.position + 1), 0);
  }

  private nextItemPosition(folderId: string): number {
    const items = this.db.select().from(folderItems).where(eq(folderItems.folderId, folderId)).all();
    return items.reduce((max, item) => Math.max(max, item.position + 1), 0);
  }
}

function toView(row: FolderRow): FolderView {
  return {
    id: row.id,
    parentId: row.parentId,
    name: row.name,
    icon: row.icon,
    color: row.color,
    position: row.position,
  };
}

function requireName(value: unknown): string {
  const name = typeof value === 'string' ? value.trim() : '';
  if (!name) throw new ApiError('validation_failed', 'A folder needs a name.');
  if (name.length > MAX_FOLDER_NAME_LENGTH) {
    throw new ApiError(
      'validation_failed',
      `Folder names are ${MAX_FOLDER_NAME_LENGTH} characters at most.`,
    );
  }
  return name;
}

function optionalChoice(field: string, value: unknown, choices: readonly string[]): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string' || !choices.includes(value)) {
    throw new ApiError('validation_failed', `${field} must be one of: ${choices.join(', ')}.`);
  }
  return value;
}

function requirePosition(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 1_000_000) {
    throw new ApiError('validation_failed', 'position must be a whole number from 0.');
  }
  return value;
}
