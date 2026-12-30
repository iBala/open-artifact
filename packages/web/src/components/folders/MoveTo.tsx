/**
 * "Move to…": pick a personal folder, Unfiled, or any editable Teamspace /
 * Teamspace folder for an artifact.
 *
 * Search narrows across both personal folders and Teamspaces by full path.
 * Choosing a row selects it; Move (or double-clicking) commits.
 */

import { useEffect, useMemo, useState } from 'react';
import { endpoints, ApiError, type TeamspaceListing } from '../../api.js';
import { useFolders } from './FoldersProvider.js';
import { buildTree, pathOf, type FolderNode } from './tree.js';
import { FolderGlyph, Glyph } from './icons.js';
import { Popover } from './Menu.js';

type MoveTarget =
  | { kind: 'personal'; folderId: string | null }
  | { kind: 'teamspace'; teamspaceId: string; folderId: string | null };

function sameTarget(a: MoveTarget, b: MoveTarget): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === 'personal' && b.kind === 'personal') return a.folderId === b.folderId;
  if (a.kind === 'teamspace' && b.kind === 'teamspace') {
    return a.teamspaceId === b.teamspaceId && a.folderId === b.folderId;
  }
  return false;
}

interface TsFolderNode {
  id: string;
  name: string;
  depth: number;
  path: string;
}

function flattenTsFolders(
  items: { id: string; parentId: string | null; name: string; position: number }[],
  teamspaceName: string,
): TsFolderNode[] {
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
  const out: TsFolderNode[] = [];
  const walk = (parentId: string | null, depth: number, prefix: string) => {
    for (const item of byParent.get(parentId) ?? []) {
      const full = `${prefix} / ${item.name}`;
      out.push({ id: item.id, name: item.name, depth, path: full });
      walk(item.id, depth + 1, full);
    }
  };
  walk(null, 1, teamspaceName);
  return out;
}

export function MoveToPopover({
  anchor,
  open,
  onClose,
  artifactId,
  artifactTitle,
}: {
  anchor: HTMLElement | null;
  open: boolean;
  onClose: () => void;
  artifactId: string;
  artifactTitle: string;
}) {
  return (
    <Popover anchor={anchor} open={open} onClose={onClose} label={`Move ${artifactTitle} to a folder or teamspace`} width={340}>
      {open && <MoveToPanel artifactId={artifactId} artifactTitle={artifactTitle} onDone={onClose} />}
    </Popover>
  );
}

function MoveToPanel({
  artifactId,
  artifactTitle,
  onDone,
}: {
  artifactId: string;
  artifactTitle: string;
  onDone: () => void;
}) {
  const folders = useFolders();
  const currentPersonal = folders.folderOf(artifactId);
  const [tsListing, setTsListing] = useState<TeamspaceListing | null>(null);
  const [query, setQuery] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    endpoints
      .teamspaces()
      .then((data) => {
        if (active) setTsListing(data);
      })
      .catch(() => {
        if (active) setTsListing({ teamspaces: [], folders: [], artifacts: [] });
      });
    return () => {
      active = false;
    };
  }, [artifactId]);

  const currentTsLoc = useMemo(() => {
    const found = tsListing?.artifacts.find((a) => a.id === artifactId);
    return found ? { teamspaceId: found.teamspaceId, folderId: found.teamspaceFolderId } : null;
  }, [tsListing, artifactId]);

  const current: MoveTarget = useMemo(
    () =>
      currentTsLoc
        ? { kind: 'teamspace', teamspaceId: currentTsLoc.teamspaceId, folderId: currentTsLoc.folderId }
        : { kind: 'personal', folderId: currentPersonal },
    [currentTsLoc, currentPersonal],
  );

  const [chosen, setChosen] = useState<MoveTarget>(current);
  const [userPicked, setUserPicked] = useState(false);

  // Sync initial selection once teamspace location loads, unless user already picked.
  useEffect(() => {
    if (!userPicked) setChosen(current);
  }, [current, userPicked]);

  const needle = query.trim().toLowerCase();

  const personalRows = useMemo(() => {
    const flat: { node: FolderNode; path: string }[] = [];
    const walk = (nodes: FolderNode[]) => {
      for (const node of nodes) {
        flat.push({ node, path: pathOf(folders.listing.folders, node.folder.id) });
        walk(node.children);
      }
    };
    walk(buildTree(folders.listing.folders));
    return needle ? flat.filter((row) => row.path.toLowerCase().includes(needle)) : flat;
  }, [folders.listing.folders, needle]);

  const teamspaceRows = useMemo(() => {
    if (!tsListing) return [];
    const editable = tsListing.teamspaces.filter((ts) => ts.role === 'admin' || ts.role === 'editor');
    const out: {
      teamspaceId: string;
      teamspaceName: string;
      folderId: string | null;
      label: string;
      path: string;
      depth: number;
    }[] = [];
    for (const ts of editable) {
      const rootEntry = {
        teamspaceId: ts.id,
        teamspaceName: ts.name,
        folderId: null as string | null,
        label: ts.name,
        path: ts.name,
        depth: 0,
      };
      const subFolders = flattenTsFolders(
        tsListing.folders.filter((f) => f.teamspaceId === ts.id),
        ts.name,
      );
      if (!needle) {
        out.push(rootEntry);
        for (const f of subFolders) {
          out.push({
            teamspaceId: ts.id,
            teamspaceName: ts.name,
            folderId: f.id,
            label: f.name,
            path: f.path,
            depth: f.depth,
          });
        }
      } else {
        if (rootEntry.path.toLowerCase().includes(needle)) out.push(rootEntry);
        for (const f of subFolders) {
          if (f.path.toLowerCase().includes(needle)) {
            out.push({
              teamspaceId: ts.id,
              teamspaceName: ts.name,
              folderId: f.id,
              label: f.name,
              path: f.path,
              depth: f.depth,
            });
          }
        }
      }
    }
    return out;
  }, [tsListing, needle]);

  const commit = async (target: MoveTarget) => {
    if (saving || sameTarget(target, current)) return;
    setSaving(true);
    setError(null);
    try {
      if (target.kind === 'teamspace') {
        await endpoints.moveArtifactToTeamspace(artifactId, target.teamspaceId, target.folderId);
      } else {
        if (current.kind === 'teamspace') {
          await endpoints.moveArtifactToTeamspace(artifactId, null, null);
        }
        folders.fileArtifact(artifactId, target.folderId);
      }
      window.dispatchEvent(new CustomEvent('oa:artifacts-changed'));
      window.dispatchEvent(new Event('oa:folders-changed'));
      onDone();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not move artifact.');
      setSaving(false);
    }
  };

  const createAndChoose = async () => {
    const created = await folders.createFolder({ name: query.trim() || 'New folder', parentId: null });
    if (created) {
      setUserPicked(true);
      setChosen({ kind: 'personal', folderId: created.id });
      setQuery('');
    }
  };

  const select = (target: MoveTarget) => {
    setUserPicked(true);
    setChosen(target);
  };

  const hasNothing = personalRows.length === 0 && teamspaceRows.length === 0;

  return (
    <div>
      <div className="px-3 pb-1.5 pt-1.5 text-[10.5px] font-semibold uppercase tracking-[0.08em] text-ink-3">
        Move <span className="normal-case tracking-normal text-ink">{artifactTitle}</span> to
      </div>
      <div className="px-2 pb-1.5">
        <label className="flex h-8 items-center gap-2 rounded-[--radius-sm] border border-accent px-2 ring-2 ring-accent-wash">
          <Glyph name="search" size={13} className="text-ink-3" />
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && query) {
                event.preventDefault();
                if (teamspaceRows.length > 0) {
                  const first = teamspaceRows[0]!;
                  select({ kind: 'teamspace', teamspaceId: first.teamspaceId, folderId: first.folderId });
                } else if (personalRows.length > 0) {
                  select({ kind: 'personal', folderId: personalRows[0]!.node.folder.id });
                }
              }
            }}
            placeholder="Search folders or teamspaces"
            aria-label="Search folders or teamspaces"
            className="min-w-0 flex-1 bg-transparent text-[13px] outline-none placeholder:text-ink-3"
          />
        </label>
      </div>

      {error && (
        <p role="alert" className="mx-2 mb-1.5 rounded-[--radius-sm] bg-danger-wash px-2 py-1 text-[12px] text-danger">
          {error}
        </p>
      )}

      <div role="listbox" aria-label="Folders and teamspaces" className="oa-scroll max-h-72 overflow-y-auto px-1">
        {hasNothing && (
          <p className="px-2.5 py-2 text-[12.5px] text-ink-3">
            {needle ? 'No matching folders or teamspaces.' : 'You have no folders or teamspaces yet.'}
          </p>
        )}

        {/* Teamspaces */}
        {teamspaceRows.length > 0 && (
          <div className="mb-1.5">
            <p className="px-2 pb-0.5 pt-1 text-[10.5px] font-semibold uppercase tracking-[0.08em] text-ink-3">
              Teamspaces
            </p>
            {teamspaceRows.map((row) => {
              const target: MoveTarget = {
                kind: 'teamspace',
                teamspaceId: row.teamspaceId,
                folderId: row.folderId,
              };
              const selected = sameTarget(chosen, target);
              const isCurrent = sameTarget(current, target);
              return (
                <button
                  key={`${row.teamspaceId}:${row.folderId ?? 'root'}`}
                  type="button"
                  role="option"
                  aria-selected={selected}
                  title={row.path}
                  onClick={() => select(target)}
                  onDoubleClick={() => void commit(target)}
                  className={[
                    'flex w-full items-center gap-2 rounded-[--radius-sm] border py-[5px] pr-2 text-left text-[13px] outline-none',
                    selected
                      ? 'border-accent/40 bg-accent-wash font-medium text-ink'
                      : 'border-transparent text-ink hover:bg-sunken focus-visible:bg-sunken',
                  ].join(' ')}
                  style={{ paddingLeft: 8 + (needle ? 0 : row.depth * 16) }}
                >
                  {row.folderId === null ? (
                    <span
                      aria-hidden="true"
                      className="grid size-4 shrink-0 place-items-center rounded-[4px] bg-accent/15 text-[10px] font-semibold text-accent"
                    >
                      {row.teamspaceName.slice(0, 1).toUpperCase()}
                    </span>
                  ) : (
                    <FolderGlyph icon="folder" color="gray" size={14} />
                  )}
                  <span className="min-w-0 flex-1 truncate">{needle ? row.path : row.label}</span>
                  {isCurrent && <span className="text-[11px] text-ink-3">Current</span>}
                  {selected && <Glyph name="check" size={13} className="text-accent" />}
                </button>
              );
            })}
          </div>
        )}

        {/* Personal folders */}
        {personalRows.length > 0 && (
          <div>
            {teamspaceRows.length > 0 && (
              <p className="px-2 pb-0.5 pt-1 text-[10.5px] font-semibold uppercase tracking-[0.08em] text-ink-3">
                My Folders
              </p>
            )}
            {personalRows.map(({ node, path }) => {
              const target: MoveTarget = { kind: 'personal', folderId: node.folder.id };
              const selected = sameTarget(chosen, target);
              const isCurrent = sameTarget(current, target);
              return (
                <button
                  key={node.folder.id}
                  type="button"
                  role="option"
                  aria-selected={selected}
                  title={path}
                  onClick={() => select(target)}
                  onDoubleClick={() => void commit(target)}
                  className={[
                    'flex w-full items-center gap-2 rounded-[--radius-sm] border py-[5px] pr-2 text-left text-[13px] outline-none',
                    selected
                      ? 'border-accent/40 bg-accent-wash font-medium text-ink'
                      : 'border-transparent text-ink hover:bg-sunken focus-visible:bg-sunken',
                  ].join(' ')}
                  style={{ paddingLeft: 8 + (needle ? 0 : node.depth * 16) }}
                >
                  <FolderGlyph icon={node.folder.icon} color={node.folder.color} size={14} />
                  <span className="min-w-0 flex-1 truncate">{needle ? path : node.folder.name}</span>
                  {isCurrent && <span className="text-[11px] text-ink-3">Current</span>}
                  {selected && <Glyph name="check" size={13} className="text-accent" />}
                </button>
              );
            })}
          </div>
        )}

        {(current.kind === 'teamspace' || current.folderId !== null) && (
          <button
            type="button"
            role="option"
            aria-selected={sameTarget(chosen, { kind: 'personal', folderId: null })}
            onClick={() => select({ kind: 'personal', folderId: null })}
            className={[
              'mt-1 flex w-full items-center gap-2 rounded-[--radius-sm] border px-2 py-[5px] text-left text-[13px] outline-none',
              sameTarget(chosen, { kind: 'personal', folderId: null })
                ? 'border-accent/40 bg-accent-wash text-ink'
                : 'border-transparent text-ink-2 hover:bg-sunken focus-visible:bg-sunken',
            ].join(' ')}
          >
            <Glyph name="out" size={14} className="text-ink-3" />
            <span className="flex-1">
              {current.kind === 'teamspace' ? 'Move to Unfiled (personal)' : 'Remove from folder'}
            </span>
            {sameTarget(chosen, { kind: 'personal', folderId: null }) && (
              <Glyph name="check" size={13} className="text-accent" />
            )}
          </button>
        )}
      </div>

      <div className="mt-1 flex items-center gap-2 border-t border-line-2 px-2 pb-1 pt-2">
        <button
          type="button"
          onClick={() => void createAndChoose()}
          className="flex items-center gap-1.5 rounded-[--radius-sm] px-1.5 py-1 text-[12.5px] text-ink-2 hover:bg-sunken hover:text-ink"
        >
          <Glyph name="plus" size={12} />
          {query.trim() ? `New folder “${query.trim()}”` : 'New folder'}
        </button>
        <span className="flex-1" />
        <button
          type="button"
          onClick={onDone}
          disabled={saving}
          className="h-7 rounded-[--radius-sm] border border-line bg-surface px-2.5 text-[12.5px] font-medium hover:bg-sunken disabled:opacity-45"
        >
          Cancel
        </button>
        <button
          type="button"
          onClick={() => void commit(chosen)}
          disabled={saving || sameTarget(chosen, current)}
          className="h-7 rounded-[--radius-sm] bg-accent px-3 text-[12.5px] font-medium text-white hover:bg-accent-2 disabled:opacity-45"
        >
          {saving ? 'Moving…' : 'Move'}
        </button>
      </div>
    </div>
  );
}
