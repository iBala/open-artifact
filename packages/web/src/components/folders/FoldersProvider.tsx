/**
 * One person's folders, shared by every screen that shows them.
 *
 * Every change is drawn at once and sent afterwards. If the server refuses,
 * the folders are reloaded from it rather than rolled back to a snapshot: a
 * snapshot would also undo any other change that landed in between, and the
 * server is the one place that knows what actually stuck.
 */

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { endpoints, ApiError, type FolderListing, type FolderView, type FolderIcon, type FolderColor } from '../../api.js';
import {
  buildFolderIndex,
  nextPosition,
  withChanges,
  withFiled,
  withFolder,
  withoutFolder,
  type FolderNode,
} from './tree.js';

const EMPTY_IDS: string[] = [];

export interface FoldersApi {
  listing: FolderListing;
  loaded: boolean;
  /** The last thing the server refused, in its words, until dismissed. */
  error: string | null;
  dismissError: () => void;
  folderOf: (artifactId: string) => string | null;
  artifactIdsIn: (folderId: string) => string[];
  folderById: (folderId: string) => FolderView | undefined;
  isFolderShared: (folderId: string) => boolean;
  tree: FolderNode[];
  createFolder: (input: {
    name: string;
    parentId: string | null;
    icon?: FolderIcon | null;
    color?: FolderColor | null;
  }) => Promise<FolderView | null>;
  renameFolder: (folderId: string, name: string) => void;
  restyleFolder: (folderId: string, look: { icon?: FolderIcon | null; color?: FolderColor | null }) => void;
  moveFolder: (folderId: string, parentId: string | null) => void;
  reorderFolder: (folderId: string, parentId: string | null, targetId: string, placement: 'before' | 'after') => void;
  moveTeamspaceFolderToPersonal: (sourceTeamspaceId: string, folderId: string, targetParentId: string | null) => void;
  deleteFolder: (folderId: string) => void;
  fileArtifact: (artifactId: string, folderId: string | null) => void;
  /** Fetches the folders again, after something the optimistic path does not cover (sharing). */
  reload: () => void;
}

const EMPTY: FolderListing = { folders: [], items: [] };

const FoldersContext = createContext<FoldersApi | null>(null);

export function useFolders(): FoldersApi {
  const folders = useContext(FoldersContext);
  if (!folders) throw new Error('useFolders was called outside FoldersProvider');
  return folders;
}

export function FoldersProvider({ children }: { children: React.ReactNode }) {
  const [listing, setListing] = useState<FolderListing>(EMPTY);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Read inside callbacks without making them change on every update.
  const current = useRef(listing);
  current.current = listing;

  const reload = useCallback(() => {
    endpoints
      .folders()
      .then((fresh) => {
        setListing(fresh);
        setLoaded(true);
      })
      .catch(() => setLoaded(true));
  }, []);

  useEffect(reload, [reload]);

  useEffect(() => {
    const onExternal = () => reload();
    window.addEventListener('oa:folders-changed', onExternal);
    return () => window.removeEventListener('oa:folders-changed', onExternal);
  }, [reload]);

  /** Shows the change now, sends it, and on refusal says why and resyncs. */
  const optimistic = useCallback(
    (next: FolderListing, send: () => Promise<unknown>) => {
      setListing(next);
      send().catch((failure: unknown) => {
        setError(failure instanceof ApiError ? failure.message : 'That did not save. Try again.');
        reload();
      });
    },
    [reload],
  );

  const index = useMemo(() => buildFolderIndex(listing), [listing]);
  const currentIndex = useRef(index);
  currentIndex.current = index;

  const folderOf = useCallback(
    (artifactId: string) => index.folderByArtifactId.get(artifactId) ?? null,
    [index],
  );
  const artifactIdsIn = useCallback(
    (folderId: string) => index.artifactsByFolderId.get(folderId) ?? EMPTY_IDS,
    [index],
  );
  const folderById = useCallback(
    (folderId: string) => index.folderById.get(folderId),
    [index],
  );
  const isFolderShared = useCallback(
    (folderId: string) => index.sharedFolderIds.has(folderId),
    [index],
  );

  const api = useMemo<FoldersApi>(
    () => ({
      listing,
      loaded,
      error,
      dismissError: () => setError(null),
      reload,
      folderOf,
      artifactIdsIn,
      folderById,
      isFolderShared,
      tree: index.tree,

      async createFolder({ name, parentId, icon = null, color = null }) {
        const placeholder: FolderView = {
          id: `pending_${Math.random().toString(36).slice(2)}`,
          parentId,
          name,
          icon,
          color,
          position: nextPosition(current.current.folders, parentId),
        };
        setListing((before) => withFolder(before, placeholder));
        try {
          const created = await endpoints.createFolder({ name, parentId, icon, color, position: placeholder.position });
          setListing((before) => withFolder(withoutFolder(before, placeholder.id), created));
          return created;
        } catch (failure) {
          setListing((before) => withoutFolder(before, placeholder.id));
          setError(failure instanceof ApiError ? failure.message : 'The folder was not made. Try again.');
          return null;
        }
      },

      renameFolder(folderId, name) {
        const trimmed = name.trim();
        if (!trimmed) return;
        optimistic(withChanges(current.current, folderId, { name: trimmed }), () =>
          endpoints.updateFolder(folderId, { name: trimmed }),
        );
      },

      restyleFolder(folderId, look) {
        optimistic(withChanges(current.current, folderId, look), () => endpoints.updateFolder(folderId, look));
      },

      moveFolder(folderId, parentId) {
        const position = nextPosition(current.current.folders, parentId);
        optimistic(withChanges(current.current, folderId, { parentId, position }), () =>
          endpoints.updateFolder(folderId, { parentId, position }),
        );
      },

      reorderFolder(folderId, parentId, targetId, placement) {
        if (folderId === targetId) return;
        const moving = current.current.folders.find((f) => f.id === folderId);
        if (!moving) return;
        const siblings = current.current.folders
          .filter((f) => f.parentId === parentId && f.id !== folderId)
          .sort((a, b) => a.position - b.position || a.name.localeCompare(b.name));
        const targetIdx = siblings.findIndex((f) => f.id === targetId);
        if (targetIdx === -1) return;
        const insertIdx = placement === 'before' ? targetIdx : targetIdx + 1;
        siblings.splice(insertIdx, 0, { ...moving, parentId });

        const updates: { id: string; parentId?: string | null; position: number }[] = [];
        const posById = new Map<string, number>();
        siblings.forEach((f, idx) => {
          posById.set(f.id, idx);
          if (f.id === folderId) {
            updates.push({ id: f.id, parentId, position: idx });
          } else if (f.position !== idx) {
            updates.push({ id: f.id, position: idx });
          }
        });

        const nextListing: FolderListing = {
          ...current.current,
          folders: current.current.folders.map((f) => {
            if (f.id === folderId) return { ...f, parentId, position: posById.get(f.id) ?? f.position };
            const pos = posById.get(f.id);
            return pos !== undefined ? { ...f, position: pos } : f;
          }),
        };

        optimistic(nextListing, async () => {
          for (const u of updates) {
            await endpoints.updateFolder(u.id, {
              ...(u.parentId !== undefined ? { parentId: u.parentId } : {}),
              position: u.position,
            });
          }
        });
      },

      moveTeamspaceFolderToPersonal(sourceTeamspaceId, folderId, targetParentId) {
        endpoints
          .moveTeamspaceFolder(sourceTeamspaceId, folderId, null, targetParentId)
          .then(() => {
            reload();
            window.dispatchEvent(new Event('oa:artifacts-changed'));
          })
          .catch((failure: unknown) => {
            setError(failure instanceof ApiError ? failure.message : 'Could not move folder out of Teamspace.');
          });
      },

      deleteFolder(folderId) {
        optimistic(withoutFolder(current.current, folderId), () => endpoints.deleteFolder(folderId));
      },

      fileArtifact(artifactId, folderId) {
        if ((currentIndex.current.folderByArtifactId.get(artifactId) ?? null) === folderId) return;
        optimistic(withFiled(current.current, artifactId, folderId), () =>
          endpoints.fileArtifact(artifactId, folderId),
        );
      },
    }),
    [listing, loaded, error, optimistic, reload, folderOf, artifactIdsIn, folderById, isFolderShared, index.tree],
  );

  return <FoldersContext.Provider value={api}>{children}</FoldersContext.Provider>;
}
