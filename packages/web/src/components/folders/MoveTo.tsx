/**
 * "Move to…": pick one of your folders for an artifact.
 *
 * Search narrows the list by any part of a folder's path, so two folders that
 * share a name are told apart by where they live. Choosing a row only selects
 * it; Move commits, so a stray click does not refile anything.
 */

import { useMemo, useState } from 'react';
import { useFolders } from './FoldersProvider.js';
import { buildTree, pathOf, type FolderNode } from './tree.js';
import { FolderGlyph, Glyph } from './icons.js';
import { Popover } from './Menu.js';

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
    <Popover anchor={anchor} open={open} onClose={onClose} label={`Move ${artifactTitle} to a folder`} width={320}>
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
  const current = folders.folderOf(artifactId);
  const [query, setQuery] = useState('');
  const [chosen, setChosen] = useState<string | null>(current);

  const rows = useMemo(() => {
    const flat: { node: FolderNode; path: string }[] = [];
    const walk = (nodes: FolderNode[]) => {
      for (const node of nodes) {
        flat.push({ node, path: pathOf(folders.listing.folders, node.folder.id) });
        walk(node.children);
      }
    };
    walk(buildTree(folders.listing.folders));
    const needle = query.trim().toLowerCase();
    return needle ? flat.filter((row) => row.path.toLowerCase().includes(needle)) : flat;
  }, [folders.listing.folders, query]);

  const move = () => {
    folders.fileArtifact(artifactId, chosen);
    onDone();
  };

  const createAndChoose = async () => {
    const created = await folders.createFolder({ name: query.trim() || 'New folder', parentId: null });
    if (created) {
      setChosen(created.id);
      setQuery('');
    }
  };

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
              if (event.key === 'Enter' && rows.length > 0 && query) {
                event.preventDefault();
                setChosen(rows[0]?.node.folder.id ?? null);
              }
            }}
            placeholder="Search folders"
            aria-label="Search folders"
            className="min-w-0 flex-1 bg-transparent text-[13px] outline-none placeholder:text-ink-3"
          />
        </label>
      </div>

      <div role="listbox" aria-label="Folders" className="oa-scroll max-h-64 overflow-y-auto px-1">
        {rows.length === 0 && (
          <p className="px-2.5 py-2 text-[12.5px] text-ink-3">
            {folders.listing.folders.length === 0 ? 'You have no folders yet.' : 'No folder matches.'}
          </p>
        )}
        {rows.map(({ node, path }) => {
          const selected = chosen === node.folder.id;
          return (
            <button
              key={node.folder.id}
              type="button"
              role="option"
              aria-selected={selected}
              title={path}
              onClick={() => setChosen(node.folder.id)}
              onDoubleClick={() => {
                setChosen(node.folder.id);
                folders.fileArtifact(artifactId, node.folder.id);
                onDone();
              }}
              className={[
                'flex w-full items-center gap-2 rounded-[--radius-sm] border py-[5px] pr-2 text-left text-[13px] outline-none',
                selected
                  ? 'border-accent/40 bg-accent-wash font-medium text-ink'
                  : 'border-transparent text-ink hover:bg-sunken focus-visible:bg-sunken',
              ].join(' ')}
              style={{ paddingLeft: 8 + (query ? 0 : node.depth * 16) }}
            >
              <FolderGlyph icon={node.folder.icon} color={node.folder.color} size={14} />
              <span className="min-w-0 flex-1 truncate">{query ? path : node.folder.name}</span>
              {current === node.folder.id && <span className="text-[11px] text-ink-3">Current</span>}
              {selected && <Glyph name="check" size={13} className="text-accent" />}
            </button>
          );
        })}
        {current !== null && (
          <button
            type="button"
            role="option"
            aria-selected={chosen === null}
            onClick={() => setChosen(null)}
            className={[
              'mt-0.5 flex w-full items-center gap-2 rounded-[--radius-sm] border px-2 py-[5px] text-left text-[13px] outline-none',
              chosen === null
                ? 'border-accent/40 bg-accent-wash text-ink'
                : 'border-transparent text-ink-2 hover:bg-sunken focus-visible:bg-sunken',
            ].join(' ')}
          >
            <Glyph name="out" size={14} className="text-ink-3" />
            <span className="flex-1">Remove from folder</span>
            {chosen === null && <Glyph name="check" size={13} className="text-accent" />}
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
          className="h-7 rounded-[--radius-sm] border border-line bg-surface px-2.5 text-[12.5px] font-medium hover:bg-sunken"
        >
          Cancel
        </button>
        <button
          type="button"
          onClick={move}
          disabled={chosen === current}
          className="h-7 rounded-[--radius-sm] bg-accent px-3 text-[12.5px] font-medium text-white hover:bg-accent-2 disabled:opacity-45"
        >
          Move
        </button>
      </div>
    </div>
  );
}
