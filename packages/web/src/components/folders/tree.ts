/**
 * Folder logic with no React in it, so it can be tested on its own.
 *
 * Folders are a person's own and grant nothing: everything here only rearranges
 * how one person files what they can already open. The optimistic updates the
 * sidebar applies are these same functions, so what the screen shows before the
 * server answers is exactly what the server will be asked to do.
 */

import type { FolderListing, FolderView } from '../../api.js';

/** Matches the server's limit, so the picker never offers a move it will refuse. */
export const MAX_FOLDER_DEPTH = 6;

export interface FolderNode {
  folder: FolderView;
  children: FolderNode[];
  depth: number;
}

/** Pre-indexed O(1) lookup tables derived once per FolderListing change. */
export interface FolderIndex {
  folderByArtifactId: Map<string, string>;
  artifactsByFolderId: Map<string, string[]>;
  folderById: Map<string, FolderView>;
  sharedFolderIds: Set<string>;
  tree: FolderNode[];
}

export function buildFolderIndex(listing: FolderListing): FolderIndex {
  const folderById = new Map<string, FolderView>();
  for (const folder of listing.folders) {
    folderById.set(folder.id, folder);
  }

  const folderByArtifactId = new Map<string, string>();
  const itemsByFolder = new Map<string, FolderListing['items']>();
  for (const item of listing.items) {
    if (!folderByArtifactId.has(item.artifactId)) {
      folderByArtifactId.set(item.artifactId, item.folderId);
    }
    let bucket = itemsByFolder.get(item.folderId);
    if (!bucket) {
      bucket = [];
      itemsByFolder.set(item.folderId, bucket);
    }
    bucket.push(item);
  }

  const artifactsByFolderId = new Map<string, string[]>();
  for (const [folderId, bucket] of itemsByFolder) {
    bucket.sort((a, b) => a.position - b.position);
    artifactsByFolderId.set(
      folderId,
      bucket.map((item) => item.artifactId),
    );
  }

  // A folder is effectively shared when it or any ancestor folder is shared.
  const sharedFolderIds = new Set<string>();
  const sharedMemo = new Map<string, boolean>();
  const isShared = (id: string, visiting: Set<string>): boolean => {
    const cached = sharedMemo.get(id);
    if (cached !== undefined) return cached;
    if (visiting.has(id)) return false;
    const folder = folderById.get(id);
    if (!folder) return false;
    if (folder.shared) {
      sharedMemo.set(id, true);
      return true;
    }
    visiting.add(id);
    const result = folder.parentId ? isShared(folder.parentId, visiting) : false;
    visiting.delete(id);
    sharedMemo.set(id, result);
    return result;
  };
  for (const folder of listing.folders) {
    if (isShared(folder.id, new Set())) {
      sharedFolderIds.add(folder.id);
    }
  }

  const tree = buildTree(listing.folders);

  return {
    folderByArtifactId,
    artifactsByFolderId,
    folderById,
    sharedFolderIds,
    tree,
  };
}

/** Siblings in their saved order; a tie (two made at once) falls back to the name. */
function bySavedOrder(a: FolderView, b: FolderView): number {
  return a.position - b.position || a.name.localeCompare(b.name);
}

export function buildTree(folders: FolderView[]): FolderNode[] {
  const byParent = new Map<string | null, FolderView[]>();
  const ids = new Set(folders.map((folder) => folder.id));
  for (const folder of folders) {
    // A parent we do not have (deleted elsewhere a moment ago) puts it at the top.
    const parent = folder.parentId && ids.has(folder.parentId) ? folder.parentId : null;
    const siblings = byParent.get(parent) ?? [];
    siblings.push(folder);
    byParent.set(parent, siblings);
  }

  const visit = (parentId: string | null, depth: number, seen: Set<string>): FolderNode[] =>
    (byParent.get(parentId) ?? [])
      .slice()
      .sort(bySavedOrder)
      .filter((folder) => !seen.has(folder.id))
      .map((folder) => {
        const nextSeen = new Set(seen).add(folder.id);
        return { folder, depth, children: visit(folder.id, depth + 1, nextSeen) };
      });

  return visit(null, 0, new Set());
}

/** Every folder under this one, at any depth, not counting itself. */
export function descendantsOf(folders: FolderView[], folderId: string): Set<string> {
  const found = new Set<string>();
  const queue = [folderId];
  while (queue.length > 0) {
    const current = queue.shift() as string;
    for (const folder of folders) {
      if (folder.parentId === current && !found.has(folder.id)) {
        found.add(folder.id);
        queue.push(folder.id);
      }
    }
  }
  return found;
}

/** How many levels down a folder sits: a top-level folder is 1. */
export function depthOf(folders: FolderView[], folderId: string | null): number {
  let depth = 0;
  let current = folderId;
  const seen = new Set<string>();
  while (current && !seen.has(current)) {
    seen.add(current);
    depth += 1;
    current = folders.find((folder) => folder.id === current)?.parentId ?? null;
  }
  return depth;
}

/** Levels below a folder, counting itself: a folder with no subfolders is 1. */
function heightOf(folders: FolderView[], folderId: string): number {
  const children = folders.filter((folder) => folder.parentId === folderId);
  return 1 + Math.max(0, ...children.map((child) => heightOf(folders, child.id)));
}

/**
 * Whether a folder may move under a new parent: never into itself or anything
 * inside it, and never deeper than the server allows.
 */
export function canNest(folders: FolderView[], folderId: string, parentId: string | null): boolean {
  if (parentId === null) return true;
  if (parentId === folderId) return false;
  if (descendantsOf(folders, folderId).has(parentId)) return false;
  return depthOf(folders, parentId) + heightOf(folders, folderId) <= MAX_FOLDER_DEPTH;
}

/** "Q1 launch / Research", for a picker that needs to tell two "Research" folders apart. */
export function pathOf(folders: FolderView[], folderId: string): string {
  const names: string[] = [];
  let current: string | null = folderId;
  const seen = new Set<string>();
  while (current && !seen.has(current)) {
    seen.add(current);
    const folder = folders.find((candidate) => candidate.id === current);
    if (!folder) break;
    names.unshift(folder.name);
    current = folder.parentId;
  }
  return names.join(' / ');
}

export function folderOf(listing: FolderListing, artifactId: string): string | null {
  return listing.items.find((item) => item.artifactId === artifactId)?.folderId ?? null;
}

/** Artifacts in a folder, in the order they were filed. */
export function artifactIdsIn(listing: FolderListing, folderId: string): string[] {
  return listing.items
    .filter((item) => item.folderId === folderId)
    .sort((a, b) => a.position - b.position)
    .map((item) => item.artifactId);
}

/** Folders and artifacts directly and indirectly inside, for the delete warning. */
export function contentsOf(listing: FolderListing, folderId: string): { folders: number; artifacts: number } {
  const inside = descendantsOf(listing.folders, folderId);
  const all = new Set([folderId, ...inside]);
  return {
    folders: inside.size,
    artifacts: listing.items.filter((item) => all.has(item.folderId)).length,
  };
}

// ---------------------------------------------------------------------------
// Optimistic changes: what the listing becomes once the server agrees.
// ---------------------------------------------------------------------------

export function withFolder(listing: FolderListing, folder: FolderView): FolderListing {
  const others = listing.folders.filter((existing) => existing.id !== folder.id);
  return { ...listing, folders: [...others, folder] };
}

export function withChanges(
  listing: FolderListing,
  folderId: string,
  changes: Partial<Omit<FolderView, 'id'>>,
): FolderListing {
  return {
    ...listing,
    folders: listing.folders.map((folder) => (folder.id === folderId ? { ...folder, ...changes } : folder)),
  };
}

/** Subfolders go with it; the artifacts in any of them become unfiled. */
export function withoutFolder(listing: FolderListing, folderId: string): FolderListing {
  const gone = new Set([folderId, ...descendantsOf(listing.folders, folderId)]);
  return {
    folders: listing.folders.filter((folder) => !gone.has(folder.id)),
    items: listing.items.filter((item) => !gone.has(item.folderId)),
  };
}

/** Files an artifact (at the end of the folder), moves it, or unfiles it with null. */
export function withFiled(listing: FolderListing, artifactId: string, folderId: string | null): FolderListing {
  const others = listing.items.filter((item) => item.artifactId !== artifactId);
  if (folderId === null) return { ...listing, items: others };
  const position = others
    .filter((item) => item.folderId === folderId)
    .reduce((max, item) => Math.max(max, item.position + 1), 0);
  return { ...listing, items: [...others, { artifactId, folderId, position }] };
}

/** The position a new folder takes: after its last sibling. */
export function nextPosition(folders: FolderView[], parentId: string | null): number {
  return folders
    .filter((folder) => folder.parentId === parentId)
    .reduce((max, folder) => Math.max(max, folder.position + 1), 0);
}
