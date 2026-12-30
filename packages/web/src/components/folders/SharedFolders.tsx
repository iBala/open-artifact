/**
 * Folders other people shared with you, in the sidebar.
 *
 * Read-only: you can open what is in them, star it, or file it in one of your
 * own folders, but the folder is its owner's, so there is nothing to rename,
 * move or delete here. Each tree starts at the folder that was shared with
 * you, however deep its owner keeps it, and says whose it is.
 */

import { useCallback, useEffect, useState } from 'react';
import { endpoints, type SharedArtifact, type SharedFolderListing } from '../../api.js';
import { useRouter } from '../../router.jsx';
import { artifactIdsIn, buildTree, type FolderNode } from './tree.js';
import { FolderGlyph, Glyph } from './icons.js';

const EXPANDED_KEY = 'oa.sharedFolders.expanded';

function readExpanded(): Set<string> {
  try {
    const raw = localStorage.getItem(EXPANDED_KEY);
    return new Set(raw ? (JSON.parse(raw) as string[]) : []);
  } catch {
    return new Set();
  }
}

/** The folders shared with you, fetched again whenever `refreshKey` changes. */
export function useSharedFolders(refreshKey: string): SharedFolderListing | null {
  const [listing, setListing] = useState<SharedFolderListing | null>(null);
  useEffect(() => {
    let live = true;
    endpoints
      .sharedFolders()
      .then((fresh) => live && setListing(fresh))
      .catch(() => live && setListing((before) => before ?? { folders: [], items: [], artifacts: [] }));
    return () => {
      live = false;
    };
  }, [refreshKey]);
  return listing;
}

export function SharedFoldersSection({
  listing,
  renderArtifact,
  embedded = false,
}: {
  listing: SharedFolderListing;
  renderArtifact: (artifact: SharedArtifact, depth: number) => React.ReactNode;
  embedded?: boolean;
}) {
  const [expanded, setExpanded] = useState<Set<string>>(readExpanded);
  const setOpen = useCallback((folderId: string, open: boolean) => {
    setExpanded((before) => {
      const next = new Set(before);
      if (open) next.add(folderId);
      else next.delete(folderId);
      try {
        localStorage.setItem(EXPANDED_KEY, JSON.stringify([...next]));
      } catch {
        // Not remembering which folders were open is a small loss.
      }
      return next;
    });
  }, []);

  if (listing.folders.length === 0) return null;

  const byId = new Map(listing.artifacts.map((artifact) => [artifact.id, artifact]));
  const owners = new Map(listing.folders.map((folder) => [folder.id, folder.ownerName ?? folder.ownerEmail]));
  const tree = buildTree(listing.folders);

  const treeView = (
    <div role="tree" aria-label="Folders shared with you" className="flex flex-col">
      {tree.map((node) => (
        <SharedFolderRow
          key={node.folder.id}
          node={node}
          owner={owners.get(node.folder.id) ?? null}
          listing={listing}
          byId={byId}
          expanded={expanded}
          setOpen={setOpen}
          renderArtifact={renderArtifact}
        />
      ))}
    </div>
  );

  if (embedded) return treeView;

  return (
    <section className="mt-4">
      <div className="flex items-center gap-1.5 px-2.5 py-1">
        <h2 className="text-[11px] font-semibold uppercase tracking-[0.09em] text-ink-3">Shared folders</h2>
        <span className="text-[11px] tabular-nums text-ink-3">{tree.length}</span>
      </div>
      {treeView}
    </section>
  );
}

function SharedFolderRow({
  node,
  owner,
  listing,
  byId,
  expanded,
  setOpen,
  renderArtifact,
}: {
  node: FolderNode;
  /** Shown on the top row of each tree only. */
  owner: string | null;
  listing: SharedFolderListing;
  byId: Map<string, SharedArtifact>;
  expanded: Set<string>;
  setOpen: (folderId: string, open: boolean) => void;
  renderArtifact: (artifact: SharedArtifact, depth: number) => React.ReactNode;
}) {
  const { path, navigate } = useRouter();
  const { folder, children, depth } = node;
  const open = expanded.has(folder.id);
  const filed = artifactIdsIn(listing, folder.id)
    .map((id) => byId.get(id))
    .filter((artifact): artifact is SharedArtifact => artifact !== undefined);
  const hasContents = children.length > 0 || filed.length > 0;
  const folderUrl = `/folder/${folder.id}`;
  const isFolderActive = path === folderUrl;

  return (
    <div role="treeitem" aria-expanded={hasContents ? open : undefined} aria-selected={isFolderActive}>
      <div
        className={[
          'group flex items-center gap-0.5 rounded-[--radius-sm] pr-1.5 transition-colors',
          isFolderActive ? 'bg-sidebar-active font-medium text-ink' : 'text-ink hover:bg-sidebar-hover',
        ].join(' ')}
        style={{ paddingLeft: 4 + depth * 10 }}
      >
        <button
          type="button"
          onClick={() => setOpen(folder.id, !open)}
          aria-label={`${open ? 'Collapse' : 'Expand'} ${folder.name}`}
          tabIndex={hasContents ? 0 : -1}
          className={[
            'grid size-5 shrink-0 place-items-center rounded-[--radius-xs] text-ink-3 hover:text-ink',
            hasContents ? '' : 'invisible',
          ].join(' ')}
        >
          <Glyph name="chevron" size={11} className={['transition-transform duration-150', open ? 'rotate-90' : ''].join(' ')} />
        </button>
        <button
          type="button"
          title={folder.name}
          onClick={() => navigate(folderUrl)}
          onKeyDown={(event) => {
            if (event.key === 'ArrowRight' && hasContents) setOpen(folder.id, true);
            if (event.key === 'ArrowLeft') setOpen(folder.id, false);
          }}
          className="flex min-w-0 flex-1 items-center gap-1.5 py-[5px] pl-0.5 text-left text-[13.5px]"
        >
          <FolderGlyph icon={folder.icon} color={folder.color} />
          <span className="min-w-0 flex-1">
            <span className="block truncate">{folder.name}</span>
            {depth === 0 && owner && <span className="block truncate text-[11px] text-ink-3">{owner}</span>}
          </span>
        </button>
        {filed.length > 0 && (
          <span className="shrink-0 text-[11px] tabular-nums text-ink-3">{filed.length}</span>
        )}
      </div>

      {open && (
        <div role="group" className="relative">
          <span
            aria-hidden="true"
            className="pointer-events-none absolute bottom-1 top-0.5 w-px bg-line/70"
            style={{ left: 13 + depth * 10 }}
          />
          {children.map((child) => (
            <SharedFolderRow
              key={child.folder.id}
              node={child}
              owner={null}
              listing={listing}
              byId={byId}
              expanded={expanded}
              setOpen={setOpen}
              renderArtifact={renderArtifact}
            />
          ))}
          {filed.map((artifact) => (
            <div key={artifact.id}>{renderArtifact(artifact, depth + 1)}</div>
          ))}
          {!hasContents && (
            <p className="py-1 text-[12px] text-ink-3" style={{ paddingLeft: 30 + depth * 14 }}>
              Nothing in it you can open yet.
            </p>
          )}
        </div>
      )}
    </div>
  );
}
