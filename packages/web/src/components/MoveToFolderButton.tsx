/**
 * Top-bar "Move to folder" picker for any artifact (Doc, Spreadsheet, Dashboard, Deck, etc.).
 * Lets users move an artifact to Unfiled, any nested personal folder, or any editable Teamspace / subfolder.
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import {
  endpoints,
  type FolderListing,
  type TeamspaceListing,
} from '../api.js';

interface TreeNode {
  id: string;
  name: string;
  depth: number;
}

function flattenTree(
  items: { id: string; parentId: string | null; name: string; position: number }[],
): TreeNode[] {
  const byParent = new Map<string | null, typeof items>();
  for (const item of items) {
    const key = item.parentId ?? null;
    const list = byParent.get(key) ?? [];
    list.push(item);
    byParent.set(key, list);
  }
  for (const list of byParent.values()) {
    list.sort((a, b) => a.position - b.position || a.name.localeCompare(b.name));
  }
  const out: TreeNode[] = [];
  const walk = (parentId: string | null, depth: number) => {
    for (const item of byParent.get(parentId) ?? []) {
      out.push({ id: item.id, name: item.name, depth });
      walk(item.id, depth + 1);
    }
  };
  walk(null, 0);
  return out;
}

export function MoveToFolderButton({
  artifactId,
  isOwner,
}: {
  artifactId: string;
  isOwner: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [query, setQuery] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [folderData, setFolderData] = useState<FolderListing | null>(null);
  const [tsData, setTsData] = useState<TeamspaceListing | null>(null);
  const wrapRef = useRef<HTMLDivElement>(null);

  // Close on outside click or Escape
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!wrapRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);

  // Fetch folders & teamspaces whenever opened
  useEffect(() => {
    if (!open) return;
    let active = true;
    setLoading(true);
    setError(null);
    void Promise.all([
      endpoints.folders().catch(() => null),
      endpoints.teamspaces().catch(() => null),
    ]).then(([f, t]) => {
      if (!active) return;
      if (f) setFolderData(f);
      if (t) setTsData(t);
      setLoading(false);
    });
    return () => {
      active = false;
    };
  }, [open, artifactId]);

  const currentPersonalFolderId = useMemo(
    () => folderData?.items.find((i) => i.artifactId === artifactId)?.folderId ?? null,
    [folderData, artifactId],
  );

  const currentTsLoc = useMemo(() => {
    const found = tsData?.artifacts.find((a) => a.id === artifactId);
    return found ? { teamspaceId: found.teamspaceId, folderId: found.teamspaceFolderId } : null;
  }, [tsData, artifactId]);

  const personalTree = useMemo(
    () => (folderData ? flattenTree(folderData.folders) : []),
    [folderData],
  );

  const editableTeamspaces = useMemo(() => {
    if (!tsData || !isOwner) return [];
    return tsData.teamspaces
      .filter((ts) => ts.role === 'admin' || ts.role === 'editor')
      .map((ts) => ({
        ts,
        folders: flattenTree(tsData.folders.filter((f) => f.teamspaceId === ts.id)),
      }));
  }, [tsData, isOwner]);

  const q = query.trim().toLowerCase();

  const movePersonal = async (folderId: string | null) => {
    if (saving) return;
    setSaving(true);
    setError(null);
    try {
      if (currentTsLoc && isOwner) {
        await endpoints.moveArtifactToTeamspace(artifactId, null, null);
      }
      await endpoints.fileArtifact(artifactId, folderId);
      window.dispatchEvent(new CustomEvent('oa:artifacts-changed'));
      window.dispatchEvent(new Event('oa:folders-changed'));
      setOpen(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not move artifact.');
    } finally {
      setSaving(false);
    }
  };

  const moveTeamspace = async (teamspaceId: string, folderId: string | null) => {
    if (saving) return;
    setSaving(true);
    setError(null);
    try {
      await endpoints.moveArtifactToTeamspace(artifactId, teamspaceId, folderId);
      window.dispatchEvent(new CustomEvent('oa:artifacts-changed'));
      window.dispatchEvent(new Event('oa:folders-changed'));
      setOpen(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not move artifact to Teamspace.');
    } finally {
      setSaving(false);
    }
  };

  const isUnfiled = !currentTsLoc && currentPersonalFolderId === null;

  return (
    <div ref={wrapRef} className="relative">
      <button
        type="button"
        onClick={() => {
          setQuery('');
          setOpen((v) => !v);
        }}
        title="Move to folder"
        aria-label="Move to folder"
        aria-expanded={open}
        className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-[12px] font-medium text-ink-2 transition-colors hover:bg-sunken hover:text-ink"
      >
        <svg className="h-3.5 w-3.5" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
          <path d="M2 4.5A1.5 1.5 0 0 1 3.5 3h2.6l1.4 1.5h5A1.5 1.5 0 0 1 14 6v5.5a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 2 11.5v-7Z" />
        </svg>
        <span className="hidden md:inline">Move</span>
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="Move to folder"
          className="absolute right-0 top-[calc(100%+6px)] z-50 w-64 overflow-hidden rounded-lg border border-line bg-surface shadow-lg"
        >
          <div className="border-b border-line p-2">
            <input
              autoFocus
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Move to folder…"
              className="w-full rounded border border-line bg-canvas px-2 py-1 text-[12px] text-ink outline-none focus:border-accent"
            />
          </div>

          {error && (
            <div className="border-b border-line bg-red-50 px-2.5 py-1.5 text-[11.5px] text-red-700">
              {error}
            </div>
          )}

          <div className="max-h-72 overflow-y-auto p-1 text-[12px]">
            {loading && !folderData ? (
              <div className="px-2 py-3 text-center text-ink-3">Loading folders…</div>
            ) : (
              <>
                <div className="px-2 pb-1 pt-1 text-[10.5px] font-semibold uppercase tracking-wide text-ink-3">
                  My Folders
                </div>
                {(!q || 'unfiled'.includes(q)) && (
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => void movePersonal(null)}
                    className="flex w-full items-center justify-between rounded px-2 py-1.5 text-left text-ink hover:bg-sunken"
                  >
                    <span className="truncate text-ink-2">Unfiled</span>
                    {isUnfiled && <span className="text-accent">✓</span>}
                  </button>
                )}
                {personalTree
                  .filter((f) => !q || f.name.toLowerCase().includes(q))
                  .map((f) => {
                    const selected = !currentTsLoc && currentPersonalFolderId === f.id;
                    return (
                      <button
                        key={f.id}
                        type="button"
                        disabled={saving}
                        onClick={() => void movePersonal(f.id)}
                        style={{ paddingLeft: 8 + f.depth * 14 }}
                        className="flex w-full items-center justify-between rounded py-1.5 pr-2 text-left text-ink hover:bg-sunken"
                      >
                        <span className="truncate">{f.name}</span>
                        {selected && <span className="text-accent">✓</span>}
                      </button>
                    );
                  })}

                {editableTeamspaces.length > 0 && (
                  <>
                    <div className="mt-1 border-t border-line px-2 pb-1 pt-2 text-[10.5px] font-semibold uppercase tracking-wide text-ink-3">
                      Teamspaces
                    </div>
                    {editableTeamspaces.map(({ ts, folders }) => {
                      const matchingFolders = folders.filter((f) => !q || f.name.toLowerCase().includes(q) || ts.name.toLowerCase().includes(q));
                      const showRoot = !q || ts.name.toLowerCase().includes(q) || matchingFolders.length > 0;
                      if (!showRoot) return null;
                      const rootSelected = currentTsLoc?.teamspaceId === ts.id && currentTsLoc.folderId === null;
                      return (
                        <div key={ts.id}>
                          <button
                            type="button"
                            disabled={saving}
                            onClick={() => void moveTeamspace(ts.id, null)}
                            className="flex w-full items-center justify-between rounded px-2 py-1.5 text-left font-medium text-ink hover:bg-sunken"
                          >
                            <span className="truncate">{ts.name}</span>
                            {rootSelected && <span className="text-accent">✓</span>}
                          </button>
                          {matchingFolders.map((f) => {
                            const selected = currentTsLoc?.teamspaceId === ts.id && currentTsLoc.folderId === f.id;
                            return (
                              <button
                                key={f.id}
                                type="button"
                                disabled={saving}
                                onClick={() => void moveTeamspace(ts.id, f.id)}
                                style={{ paddingLeft: 20 + f.depth * 14 }}
                                className="flex w-full items-center justify-between rounded py-1.5 pr-2 text-left text-ink-2 hover:bg-sunken hover:text-ink"
                              >
                                <span className="truncate">{f.name}</span>
                                {selected && <span className="text-accent">✓</span>}
                              </button>
                            );
                          })}
                        </div>
                      );
                    })}
                  </>
                )}
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
