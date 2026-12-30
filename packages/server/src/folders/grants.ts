/**
 * What a shared folder grants on one artifact.
 *
 * Read by the access facts (artifacts/sharing.ts), so it has to be cheap and
 * self-contained: one indexed lookup for where the artifact's owner filed it,
 * then a short walk up that folder's parents. Only the owner's own filing
 * counts. Somebody else filing an artifact they were shared into one of their
 * folders, and sharing that folder, grants nothing on it: folder sharing never
 * re-shares what you do not own.
 */

import { and, eq } from 'drizzle-orm';
import type { Db } from '../db/index.js';
import {
  folderItems,
  folders,
  folderShares,
  folderDomainShares,
  teamspaceFolders,
  teamspaceFolderShares,
  teamspaceFolderDomainShares,
  type FolderRow,
  type TeamspaceFolderRow,
} from '../db/schema.js';
import { nowIso } from '../time.js';

/** Deeper than folders may go, so a cycle written by mistake still stops. */
const MAX_WALK = 12;

export interface FolderGrant {
  folder: FolderRow;
  people: { email: string; role: string }[];
  domains: { domain: string; role: string }[];
}

export interface TeamspaceFolderGrant {
  folder: TeamspaceFolderRow;
  people: { email: string; role: string }[];
  domains: { domain: string; role: string }[];
}

/** The folder this owner filed this artifact in, or null. */
export function ownerFolderOf(db: Db, artifactId: string, ownerId: string): string | null {
  return (
    db
      .select({ folderId: folderItems.folderId })
      .from(folderItems)
      .where(and(eq(folderItems.userId, ownerId), eq(folderItems.artifactId, artifactId)))
      .get()?.folderId ?? null
  );
}

/** A folder and the folders above it, nearest first. */
export function folderChain(db: Db, folderId: string | null): FolderRow[] {
  const chain: FolderRow[] = [];
  const seen = new Set<string>();
  let cursor = folderId;
  while (cursor && !seen.has(cursor) && chain.length < MAX_WALK) {
    seen.add(cursor);
    const row = db.select().from(folders).where(eq(folders.id, cursor)).get();
    if (!row) break;
    chain.push(row);
    cursor = row.parentId;
  }
  return chain;
}

export function isFolderExpired(folder: { expiresAt: string | null }): boolean {
  return folder.expiresAt !== null && folder.expiresAt <= nowIso();
}

/** A Teamspace folder and the folders above it, nearest first. */
export function teamspaceFolderChain(db: Db, folderId: string | null): TeamspaceFolderRow[] {
  const chain: TeamspaceFolderRow[] = [];
  const seen = new Set<string>();
  let cursor = folderId;
  while (cursor && !seen.has(cursor) && chain.length < MAX_WALK) {
    seen.add(cursor);
    const row = db.select().from(teamspaceFolders).where(eq(teamspaceFolders.id, cursor)).get();
    if (!row) break;
    chain.push(row);
    cursor = row.parentId;
  }
  return chain;
}

/**
 * Every live grant a Teamspace folder (or an ancestor Teamspace folder) puts
 * on an artifact filed inside it.
 */
export function teamspaceFolderGrantsFor(db: Db, teamspaceFolderId: string | null): TeamspaceFolderGrant[] {
  if (!teamspaceFolderId) return [];
  const grants: TeamspaceFolderGrant[] = [];
  for (const folder of teamspaceFolderChain(db, teamspaceFolderId)) {
    if (isFolderExpired(folder)) continue;
    const people = db
      .select({ email: teamspaceFolderShares.email, role: teamspaceFolderShares.role })
      .from(teamspaceFolderShares)
      .where(eq(teamspaceFolderShares.folderId, folder.id))
      .all();
    const domains = db
      .select({ domain: teamspaceFolderDomainShares.domain, role: teamspaceFolderDomainShares.role })
      .from(teamspaceFolderDomainShares)
      .where(eq(teamspaceFolderDomainShares.folderId, folder.id))
      .all();
    if (people.length === 0 && domains.length === 0 && folder.isPublic !== 1) continue;
    grants.push({ folder, people, domains });
  }
  return grants;
}

/**
 * Every live grant a folder (or a folder above it) puts on this artifact,
 * through where its owner filed it. An expired folder grants nothing, and
 * neither does one with no shares on it.
 */
export function folderGrantsFor(db: Db, artifactId: string, ownerId: string): FolderGrant[] {
  const grants: FolderGrant[] = [];
  for (const folder of folderChain(db, ownerFolderOf(db, artifactId, ownerId))) {
    // Defensive: a folder chain is always one person's, and it must be the owner's.
    if (folder.userId !== ownerId || isFolderExpired(folder)) continue;
    const people = db
      .select({ email: folderShares.email, role: folderShares.role })
      .from(folderShares)
      .where(eq(folderShares.folderId, folder.id))
      .all();
    const domains = db
      .select({ domain: folderDomainShares.domain, role: folderDomainShares.role })
      .from(folderDomainShares)
      .where(eq(folderDomainShares.folderId, folder.id))
      .all();
    if (people.length === 0 && domains.length === 0 && folder.isPublic !== 1 && !folder.workspaceRole) continue;
    grants.push({ folder, people, domains });
  }
  return grants;
}
