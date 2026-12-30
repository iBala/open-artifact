/**
 * The folders section of the sidebar.
 *
 * Folders are yours alone until you share one; the section says what sharing
 * means where it matters (the share panel, deleting a shared folder), and
 * otherwise stays out of the way. Everything is
 * reachable by keyboard: each row is a button, its menu opens from a button,
 * and renaming is an ordinary text field. Drag and drop is the fast path, not
 * the only one, because "Move to…" does the same thing.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import type { FolderView } from '../../api.js';
import { FOLDER_COLORS, FOLDER_ICONS } from '../../api.js';
import { useRouter } from '../../router.jsx';
import { Button, Dialog } from '../primitives.js';
import { useFolders } from './FoldersProvider.js';
import { canNest, contentsOf, descendantsOf, type FolderNode } from './tree.js';
import { FOLDER_COLOR_LABEL, FOLDER_COLOR_VALUE, FOLDER_ICON_LABEL, FolderGlyph, Glyph } from './icons.js';
import { MenuItem, MenuSeparator, MenuLabel, Popover } from './Menu.js';
import { FolderShareDialog } from './FolderShareDialog.js';

/** What is being dragged, for the drop targets that cannot read it until the drop. */
export const ARTIFACT_DRAG = 'application/x-oa-artifact';
export const FOLDER_DRAG = 'application/x-oa-folder';
export const TEAMSPACE_FOLDER_DRAG = 'application/x-oa-teamspace-folder';

export type ActiveFolderDrag =
  | { kind: 'personal'; folderId: string }
  | { kind: 'teamspace'; teamspaceId: string; folderId: string };

let activeFolderDrag: ActiveFolderDrag | null = null;

export function getActiveFolderDrag(): ActiveFolderDrag | null {
  return activeFolderDrag;
}

export function clearFolderDrag(): void {
  activeFolderDrag = null;
}

export function startPersonalFolderDrag(event: React.DragEvent, folderId: string, name: string): void {
  activeFolderDrag = { kind: 'personal', folderId };
  event.dataTransfer.setData(FOLDER_DRAG, folderId);
  event.dataTransfer.setData('text/plain', name);
  event.dataTransfer.effectAllowed = 'move';
}

export function startTeamspaceFolderDrag(
  event: React.DragEvent,
  teamspaceId: string,
  folderId: string,
  name: string,
): void {
  activeFolderDrag = { kind: 'teamspace', teamspaceId, folderId };
  event.dataTransfer.setData(TEAMSPACE_FOLDER_DRAG, JSON.stringify({ teamspaceId, folderId }));
  event.dataTransfer.setData('text/plain', name);
  event.dataTransfer.effectAllowed = 'move';
}

export function readTeamspaceFolderDrag(
  event: React.DragEvent,
): { teamspaceId: string; folderId: string } | null {
  const raw = event.dataTransfer.getData(TEAMSPACE_FOLDER_DRAG);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as { teamspaceId?: unknown; folderId?: unknown };
    if (typeof parsed.teamspaceId === 'string' && typeof parsed.folderId === 'string') {
      return { teamspaceId: parsed.teamspaceId, folderId: parsed.folderId };
    }
    return null;
  } catch {
    return null;
  }
}

export function isFolderDrag(event: React.DragEvent): boolean {
  return event.dataTransfer.types.includes(FOLDER_DRAG);
}

export function isTeamspaceFolderDrag(event: React.DragEvent): boolean {
  return event.dataTransfer.types.includes(TEAMSPACE_FOLDER_DRAG);
}

export function startArtifactDrag(event: React.DragEvent, artifactId: string, title: string): void {
  event.dataTransfer.setData(ARTIFACT_DRAG, artifactId);
  event.dataTransfer.setData('text/plain', title);
  event.dataTransfer.effectAllowed = 'move';
}

export function isArtifactDrag(event: React.DragEvent): boolean {
  return event.dataTransfer.types.includes(ARTIFACT_DRAG);
}

function isExternalFileDrop(event: React.DragEvent): boolean {
  if (isArtifactDrag(event) || isFolderDrag(event) || isTeamspaceFolderDrag(event)) return false;
  return Array.from(event.dataTransfer.types).includes('Files');
}

export type DropZone = 'before' | 'inside' | 'after';

export function computeDropZone(event: React.DragEvent, allowInside: boolean): DropZone {
  const rect = event.currentTarget.getBoundingClientRect();
  const ratio = rect.height > 0 ? (event.clientY - rect.top) / rect.height : 0.5;
  if (!allowInside) return ratio < 0.5 ? 'before' : 'after';
  if (ratio < 0.25) return 'before';
  if (ratio > 0.75) return 'after';
  return 'inside';
}

const EXPANDED_KEY = 'oa.folders.expanded';

function readExpanded(): Set<string> {
  try {
    const raw = localStorage.getItem(EXPANDED_KEY);
    return new Set(raw ? (JSON.parse(raw) as string[]) : []);
  } catch {
    return new Set();
  }
}

export function FoldersSection({
  title = 'My Folders',
  renderArtifact,
  onNewDoc,
  onNewDashboard,
  onNewDeck,
  onUploadPdf,
  onDropPdfFiles,
  children,
}: {
  title?: string;
  /** Draws a filed artifact's row, or nothing if it is not one this person can see. */
  renderArtifact: (artifactId: string, depth: number) => React.ReactNode;
  onNewDoc: (folderId: string) => void;
  onNewDashboard?: (folderId: string) => void;
  onNewDeck?: (folderId: string) => void;
  onUploadPdf?: (folderId: string) => void;
  onDropPdfFiles?: (files: File[], folderId: string | null) => void;
  /** Root-level unfiled documents owned by this user, shown inside the root folder. */
  children?: React.ReactNode;
}) {
  const folders = useFolders();
  const [expanded, setExpanded] = useState<Set<string>>(readExpanded);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<FolderView | null>(null);
  const [sharing, setSharing] = useState<FolderView | null>(null);
  const [rootDrop, setRootDrop] = useState(false);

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

  const newFolder = async (parentId: string | null) => {
    const created = await folders.createFolder({ name: 'Untitled folder', parentId });
    if (!created) return;
    if (parentId) setOpen(parentId, true);
    setRenaming(created.id);
  };

  const { tree } = folders;

  return (
    <section className="mt-4">
      <div
        className={[
          'group/header flex items-center gap-1.5 rounded-[--radius-sm] py-1 pl-2.5 pr-1',
          rootDrop ? 'bg-accent-wash' : '',
        ].join(' ')}
        // Dropping a folder or artifact on the root header moves it to the top level.
        onDragOver={(event) => {
          if (!isFolderDrag(event) && !isTeamspaceFolderDrag(event) && !isArtifactDrag(event)) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = 'move';
          setRootDrop(true);
        }}
        onDragLeave={() => setRootDrop(false)}
        onDrop={(event) => {
          setRootDrop(false);
          const folderId = event.dataTransfer.getData(FOLDER_DRAG);
          if (folderId) {
            folders.moveFolder(folderId, null);
            return;
          }
          const tsFolder = readTeamspaceFolderDrag(event);
          if (tsFolder) {
            folders.moveTeamspaceFolderToPersonal(tsFolder.teamspaceId, tsFolder.folderId, null);
            return;
          }
          const artifactId = event.dataTransfer.getData(ARTIFACT_DRAG);
          if (artifactId) folders.fileArtifact(artifactId, null);
        }}
      >
        <h2 className="flex-1 text-[11px] font-semibold uppercase tracking-[0.09em] text-ink-3">{title}</h2>
        <button
          type="button"
          onClick={() => void newFolder(null)}
          aria-label="New folder"
          title="New folder"
          className="grid size-6 place-items-center rounded-[--radius-sm] text-ink-3 hover:bg-sidebar-hover hover:text-ink"
        >
          <Glyph name="plus" size={13} />
        </button>
      </div>

      {folders.error && (
        <div role="alert" className="mx-1 mb-1 flex items-start gap-2 rounded-[--radius-sm] bg-danger-wash px-2 py-1.5 text-[12px] text-danger">
          <span className="flex-1">{folders.error}</span>
          <button type="button" onClick={folders.dismissError} aria-label="Dismiss" className="shrink-0 opacity-70 hover:opacity-100">
            ×
          </button>
        </div>
      )}

      <div role="tree" aria-label={title} className="flex flex-col">
        {tree.map((node) => (
          <FolderRow
            key={node.folder.id}
            node={node}
            expanded={expanded}
            setOpen={setOpen}
            renaming={renaming}
            setRenaming={setRenaming}
            onDelete={setDeleting}
            onShare={setSharing}
            onNewSubfolder={(parentId) => void newFolder(parentId)}
            onNewDoc={onNewDoc}
            onNewDashboard={onNewDashboard}
            onNewDeck={onNewDeck}
            onUploadPdf={onUploadPdf}
            onDropPdfFiles={onDropPdfFiles}
            renderArtifact={renderArtifact}
          />
        ))}
      </div>

      {children && <div className="flex flex-col gap-px">{children}</div>}

      <button
        type="button"
        onClick={() => void newFolder(null)}
        className="flex w-full items-center gap-2 rounded-[--radius-sm] px-2.5 py-[5px] text-left text-[13.5px] text-ink-2 hover:bg-sidebar-hover hover:text-ink"
      >
        <Glyph name="plus" size={14} className="text-ink-3" />
        New folder…
      </button>

      <DeleteFolderDialog folder={deleting} onClose={() => setDeleting(null)} />
      {sharing && (
        <FolderShareDialog folder={sharing} open onClose={() => setSharing(null)} onChanged={folders.reload} />
      )}
    </section>
  );
}

function FolderRow({
  node,
  expanded,
  setOpen,
  renaming,
  setRenaming,
  onDelete,
  onShare,
  onNewSubfolder,
  onNewDoc,
  onNewDashboard,
  onNewDeck,
  onUploadPdf,
  onDropPdfFiles,
  renderArtifact,
}: {
  node: FolderNode;
  expanded: Set<string>;
  setOpen: (folderId: string, open: boolean) => void;
  renaming: string | null;
  setRenaming: (folderId: string | null) => void;
  onDelete: (folder: FolderView) => void;
  onShare: (folder: FolderView) => void;
  onNewSubfolder: (parentId: string) => void;
  onNewDoc: (folderId: string) => void;
  onNewDashboard?: (folderId: string) => void;
  onNewDeck?: (folderId: string) => void;
  onUploadPdf?: (folderId: string) => void;
  onDropPdfFiles?: (files: File[], folderId: string | null) => void;
  renderArtifact: (artifactId: string, depth: number) => React.ReactNode;
}) {
  const folders = useFolders();
  const { path, navigate } = useRouter();
  const { folder, children, depth } = node;
  const open = expanded.has(folder.id);
  const filed = folders.artifactIdsIn(folder.id);
  const hasContents = children.length > 0 || filed.length > 0;
  const isFolderActive = path === `/folder/${folder.id}`;
  const [dropZone, setDropZone] = useState<DropZone | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const menuButton = useRef<HTMLButtonElement>(null);
  const hoverExpandTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pending = folder.id.startsWith('pending_');

  const clearHoverExpand = () => {
    if (hoverExpandTimer.current) {
      clearTimeout(hoverExpandTimer.current);
      hoverExpandTimer.current = null;
    }
  };

  const resolveDropZone = (event: React.DragEvent): DropZone | null => {
    if (onDropPdfFiles && isExternalFileDrop(event)) return 'inside';
    if (isArtifactDrag(event) || isTeamspaceFolderDrag(event)) return 'inside';
    if (isFolderDrag(event)) {
      const dragged = getActiveFolderDrag();
      if (!dragged || dragged.kind !== 'personal' || dragged.folderId === folder.id) return null;
      const canPlaceSibling = canNest(folders.listing.folders, dragged.folderId, folder.parentId);
      const canPlaceInside = canNest(folders.listing.folders, dragged.folderId, folder.id);
      if (!canPlaceSibling && !canPlaceInside) return null;
      if (!canPlaceSibling) return 'inside';
      return computeDropZone(event, canPlaceInside);
    }
    return null;
  };

  return (
    <div role="treeitem" aria-expanded={hasContents ? open : undefined} aria-selected={false} data-folder-id={folder.id}>
      <div
        draggable={renaming !== folder.id && !pending}
        onDragStart={(event) => startPersonalFolderDrag(event, folder.id, folder.name)}
        onDragEnd={() => {
          clearFolderDrag();
          setDropZone(null);
        }}
        onDragOver={(event) => {
          const zone = resolveDropZone(event);
          if (!zone) return;
          event.preventDefault();
          event.stopPropagation();
          const externalFile = isExternalFileDrop(event);
          event.dataTransfer.dropEffect = externalFile ? 'copy' : 'move';
          setDropZone(zone);
          if (externalFile && !open && !hoverExpandTimer.current) {
            hoverExpandTimer.current = setTimeout(() => {
              hoverExpandTimer.current = null;
              setOpen(folder.id, true);
            }, 600);
          }
        }}
        onDragLeave={() => {
          clearHoverExpand();
          setDropZone(null);
        }}
        onDrop={(event) => {
          clearHoverExpand();
          const zone = resolveDropZone(event);
          setDropZone(null);
          event.preventDefault();
          event.stopPropagation();
          if (onDropPdfFiles && isExternalFileDrop(event)) {
            const files = Array.from(event.dataTransfer.files ?? []);
            if (files.length > 0) {
              setOpen(folder.id, true);
              onDropPdfFiles(files, folder.id);
            }
            return;
          }
          const artifactId = event.dataTransfer.getData(ARTIFACT_DRAG);
          if (artifactId) {
            folders.fileArtifact(artifactId, folder.id);
            setOpen(folder.id, true);
            return;
          }
          const tsFolder = readTeamspaceFolderDrag(event);
          if (tsFolder) {
            folders.moveTeamspaceFolderToPersonal(tsFolder.teamspaceId, tsFolder.folderId, folder.id);
            setOpen(folder.id, true);
            return;
          }
          const folderId = event.dataTransfer.getData(FOLDER_DRAG);
          if (!folderId || folderId === folder.id) return;
          if ((zone === 'before' || zone === 'after') && canNest(folders.listing.folders, folderId, folder.parentId)) {
            folders.reorderFolder(folderId, folder.parentId, folder.id, zone);
          } else if (canNest(folders.listing.folders, folderId, folder.id)) {
            folders.moveFolder(folderId, folder.id);
            setOpen(folder.id, true);
          }
        }}
        className={[
          'group relative flex items-center rounded-[--radius-sm] pr-1 transition-colors',
          dropZone === 'inside'
            ? 'bg-accent-wash outline outline-[1.5px] outline-accent'
            : isFolderActive
              ? 'bg-sidebar-active font-medium text-ink'
              : 'hover:bg-sidebar-hover',
          dropZone === 'before'
            ? 'before:pointer-events-none before:absolute before:inset-x-2 before:top-0 before:h-[2px] before:rounded-full before:bg-accent'
            : '',
          dropZone === 'after'
            ? 'after:pointer-events-none after:absolute after:inset-x-2 after:bottom-0 after:h-[2px] after:rounded-full after:bg-accent'
            : '',
          pending ? 'opacity-60' : '',
        ].join(' ')}
        style={{ paddingLeft: 4 + depth * 10 }}
      >
        <button
          type="button"
          onClick={() => setOpen(folder.id, !open)}
          aria-label={open ? `Collapse ${folder.name}` : `Expand ${folder.name}`}
          tabIndex={hasContents ? 0 : -1}
          className={[
            'grid size-5 shrink-0 place-items-center rounded-[--radius-xs] text-ink-3 hover:text-ink',
            hasContents ? '' : 'invisible',
          ].join(' ')}
        >
          <Glyph name="chevron" size={11} className={['transition-transform duration-150', open ? 'rotate-90' : ''].join(' ')} />
        </button>

        {renaming === folder.id ? (
          <RenameField
            folder={folder}
            onDone={(name) => {
              if (name !== null) folders.renameFolder(folder.id, name);
              setRenaming(null);
            }}
          />
        ) : (
          <button
            type="button"
            title={folder.name}
            onClick={() => navigate(`/folder/${folder.id}`)}
            onDoubleClick={() => setRenaming(folder.id)}
            onKeyDown={(event) => {
              if (event.key === 'F2') setRenaming(folder.id);
              if (event.key === 'ArrowRight' && hasContents) setOpen(folder.id, true);
              if (event.key === 'ArrowLeft') setOpen(folder.id, false);
            }}
            className="flex min-w-0 flex-1 items-center gap-1.5 py-[5px] pl-0.5 text-left text-[13.5px] text-ink"
          >
            <FolderGlyph icon={folder.icon} color={folder.color} />
            <span className="truncate">{folder.name}</span>
            {folder.shared && (
              <span title="Shared" className="shrink-0 text-ink-3">
                <Glyph name="share" size={11} />
                <span className="sr-only">(shared)</span>
              </span>
            )}
          </button>
        )}

        {!pending && renaming !== folder.id && (
          <>
            {filed.length > 0 && !menuOpen && (
              <span className="shrink-0 pr-1 text-[11px] tabular-nums text-ink-3 group-hover:hidden">
                {filed.length}
              </span>
            )}
            <button
              ref={menuButton}
              type="button"
              onClick={() => setMenuOpen((wasOpen) => !wasOpen)}
              aria-label={`Options for ${folder.name}`}
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              className={[
                'grid size-6 shrink-0 place-items-center rounded-[--radius-sm] text-ink-3 hover:bg-sidebar-active hover:text-ink focus-visible:grid',
                menuOpen ? 'bg-sidebar-active text-ink grid' : 'hidden group-hover:grid',
              ].join(' ')}
            >
              <Glyph name="dots" size={14} />
            </button>
          </>
        )}

        <FolderMenu
          anchor={menuButton.current}
          open={menuOpen}
          folder={folder}
          onClose={() => setMenuOpen(false)}
          onRename={() => setRenaming(folder.id)}
          onNewSubfolder={() => onNewSubfolder(folder.id)}
          onNewDoc={() => onNewDoc(folder.id)}
          onNewDashboard={onNewDashboard ? () => onNewDashboard(folder.id) : undefined}
          onNewDeck={onNewDeck ? () => onNewDeck(folder.id) : undefined}
          onUploadPdf={onUploadPdf ? () => onUploadPdf(folder.id) : undefined}
          onDelete={() => onDelete(folder)}
          onShare={() => onShare(folder)}
        />
      </div>

      {open && (
        <div role="group" className="relative">
          <span
            aria-hidden="true"
            className="pointer-events-none absolute bottom-1 top-0.5 w-px bg-line/70"
            style={{ left: 13 + depth * 10 }}
          />
          {children.map((child) => (
            <FolderRow
              key={child.folder.id}
              node={child}
              expanded={expanded}
              setOpen={setOpen}
              renaming={renaming}
              setRenaming={setRenaming}
              onDelete={onDelete}
              onShare={onShare}
              onNewSubfolder={onNewSubfolder}
              onNewDoc={onNewDoc}
              onNewDashboard={onNewDashboard}
              onNewDeck={onNewDeck}
              onUploadPdf={onUploadPdf}
              onDropPdfFiles={onDropPdfFiles}
              renderArtifact={renderArtifact}
            />
          ))}
          {filed.map((artifactId) => (
            <div key={artifactId}>{renderArtifact(artifactId, depth + 1)}</div>
          ))}
          {!hasContents && (
            <p className="py-1 text-[12px] text-ink-3" style={{ paddingLeft: 24 + depth * 10 }}>
              Empty. Drag something here.
            </p>
          )}
        </div>
      )}
    </div>
  );
}

function RenameField({ folder, onDone }: { folder: FolderView; onDone: (name: string | null) => void }) {
  const [value, setValue] = useState(folder.name);
  const input = useRef<HTMLInputElement>(null);
  const finished = useRef(false);

  useEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, []);

  const finish = (name: string | null) => {
    if (finished.current) return;
    finished.current = true;
    onDone(name && name.trim() && name.trim() !== folder.name ? name : null);
  };

  return (
    <span className="flex min-w-0 flex-1 items-center gap-2 py-[3px] pl-0.5">
      <FolderGlyph icon={folder.icon} color={folder.color} />
      <input
        ref={input}
        value={value}
        maxLength={100}
        aria-label="Folder name"
        onChange={(event) => setValue(event.target.value)}
        onBlur={() => finish(value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter') finish(value);
          if (event.key === 'Escape') finish(null);
        }}
        className="h-6 min-w-0 flex-1 rounded-[--radius-xs] border border-accent bg-surface px-1.5 text-[13.5px] outline-none ring-2 ring-accent-wash"
      />
    </span>
  );
}

function FolderMenu({
  anchor,
  open,
  folder,
  onClose,
  onRename,
  onNewSubfolder,
  onNewDoc,
  onNewDashboard,
  onNewDeck,
  onUploadPdf,
  onDelete,
  onShare,
}: {
  anchor: HTMLElement | null;
  open: boolean;
  folder: FolderView;
  onClose: () => void;
  onRename: () => void;
  onNewSubfolder: () => void;
  onNewDoc: () => void;
  onNewDashboard?: () => void;
  onNewDeck?: () => void;
  onUploadPdf?: () => void;
  onDelete: () => void;
  onShare: () => void;
}) {
  const folders = useFolders();
  const [view, setView] = useState<'menu' | 'look'>('menu');

  useEffect(() => {
    if (!open) setView('menu');
  }, [open]);

  const run = (action: () => void) => () => {
    onClose();
    action();
  };

  return (
    <Popover anchor={anchor} open={open} onClose={onClose} label={`Options for ${folder.name}`} width={view === 'look' ? 248 : 236}>
      {view === 'menu' ? (
        <>
          <MenuItem icon="pencil" onSelect={run(onRename)}>Rename</MenuItem>
          <MenuItem icon="share" onSelect={run(onShare)}>{folder.shared ? 'Sharing…' : 'Share…'}</MenuItem>
          <MenuItem icon="palette" onSelect={() => setView('look')}>Change icon and colour</MenuItem>
          <MenuSeparator />
          <MenuItem icon="doc" onSelect={run(onNewDoc)}>New doc in folder</MenuItem>
          {onNewDashboard && <MenuItem icon="dashboard" onSelect={run(onNewDashboard)}>New dashboard in folder</MenuItem>}
          {onNewDeck && <MenuItem icon="deck" onSelect={run(onNewDeck)}>New deck in folder</MenuItem>}
          {onUploadPdf && <MenuItem icon="doc" onSelect={run(onUploadPdf)}>Upload PDF to folder</MenuItem>}
          <MenuItem icon="subfolder" onSelect={run(onNewSubfolder)}>New subfolder</MenuItem>
          <MenuSeparator />
          <MenuItem icon="trash" tone="danger" onSelect={run(onDelete)}>Delete folder</MenuItem>
          <p className="px-3 pb-1.5 pt-0.5 text-[11px] leading-snug text-ink-3">
            What is inside leaves the folder. Nothing is deleted.
          </p>
        </>
      ) : (
        <div className="px-2 pb-2">
          <MenuLabel>Icon</MenuLabel>
          <div className="grid grid-cols-5 gap-1 px-1">
            {FOLDER_ICONS.map((icon) => (
              <button
                key={icon}
                type="button"
                role="menuitem"
                aria-label={FOLDER_ICON_LABEL[icon]}
                aria-pressed={(folder.icon ?? 'folder') === icon}
                onClick={() => folders.restyleFolder(folder.id, { icon })}
                className={[
                  'grid h-8 place-items-center rounded-[--radius-sm] outline-none hover:bg-sunken focus-visible:ring-2 focus-visible:ring-accent',
                  (folder.icon ?? 'folder') === icon ? 'bg-accent-wash ring-1 ring-accent/40' : '',
                ].join(' ')}
              >
                <FolderGlyph icon={icon} color={folder.color} />
              </button>
            ))}
          </div>
          <MenuLabel>Colour</MenuLabel>
          <div className="flex flex-wrap gap-1.5 px-1">
            {FOLDER_COLORS.map((color) => (
              <button
                key={color}
                type="button"
                role="menuitem"
                aria-label={FOLDER_COLOR_LABEL[color]}
                aria-pressed={folder.color === color}
                onClick={() => folders.restyleFolder(folder.id, { color })}
                className={[
                  'size-6 rounded-full outline-none ring-offset-2 ring-offset-surface focus-visible:ring-2 focus-visible:ring-accent',
                  folder.color === color ? 'ring-2 ring-ink' : '',
                ].join(' ')}
                style={{ background: FOLDER_COLOR_VALUE[color] }}
              />
            ))}
          </div>
          <div className="mt-2 flex justify-end gap-1.5 border-t border-line-2 pt-2">
            <button
              type="button"
              onClick={() => setView('menu')}
              className="h-7 rounded-[--radius-sm] px-2.5 text-[12.5px] text-ink-2 hover:bg-sunken"
            >
              Back
            </button>
            <button
              type="button"
              onClick={onClose}
              className="h-7 rounded-[--radius-sm] bg-accent px-3 text-[12.5px] font-medium text-white hover:bg-accent-2"
            >
              Done
            </button>
          </div>
        </div>
      )}
    </Popover>
  );
}

function DeleteFolderDialog({ folder, onClose }: { folder: FolderView | null; onClose: () => void }) {
  const folders = useFolders();
  // Kept while the dialog closes, so its text does not blank out mid-animation.
  const [shown, setShown] = useState<FolderView | null>(folder);
  useEffect(() => {
    if (folder) setShown(folder);
  }, [folder]);

  const counts = shown ? contentsOf(folders.listing, shown.id) : { folders: 0, artifacts: 0 };
  const parts = [
    counts.folders > 0 ? `${counts.folders} subfolder${counts.folders === 1 ? '' : 's'} go with it` : null,
    counts.artifacts > 0
      ? `${counts.artifacts} item${counts.artifacts === 1 ? '' : 's'} inside become${counts.artifacts === 1 ? 's' : ''} unfiled`
      : null,
  ].filter(Boolean);

  return (
    <Dialog
      open={folder !== null}
      onClose={onClose}
      title={shown ? `Delete “${shown.name}”?` : 'Delete folder?'}
      description={
        (parts.length > 0 ? `${parts.join(', and ')}. ` : '') +
        (shown && sharedHere(folders.listing.folders, shown.id)
          ? 'No document is deleted. The people it was shared with lose what the folder gave them; anything shared with them directly stays shared.'
          : 'No document is deleted, and nobody loses access: neither this folder nor any above it is shared.')
      }
      width={420}
      footer={
        <>
          <Button size="sm" onClick={onClose}>
            Cancel
          </Button>
          <Button
            size="sm"
            tone="danger"
            onClick={() => {
              if (shown) folders.deleteFolder(shown.id);
              onClose();
            }}
          >
            Delete folder
          </Button>
        </>
      }
    />
  );
}

/** Whether a folder, a folder above it, or one below it is shared: deleting it can then take access away. */
function sharedHere(all: FolderView[], folderId: string): boolean {
  const byId = new Map(all.map((folder) => [folder.id, folder]));
  const seen = new Set<string>();
  let cursor: string | null = folderId;
  while (cursor && !seen.has(cursor)) {
    seen.add(cursor);
    const folder = byId.get(cursor);
    if (!folder) break;
    if (folder.shared) return true;
    cursor = folder.parentId;
  }
  return [...descendantsOf(all, folderId)].some((id) => byId.get(id)?.shared);
}
