/**
 * TEAMSPACES section in the sidebar.
 *
 * Lets a user stay in one unified interface (same sidebar, search, Home,
 * notifications, MCP) while collaborating in shared org/team spaces alongside
 * their private "My Folders" and "Unfiled".
 */

import { Fragment, useCallback, useEffect, useRef, useState, type DragEvent, type ReactNode } from 'react';
import type { ShareRole } from '@open-artifact/shared';
import {
  ApiError,
  endpoints,
  type ArtifactSummary,
  type TeamspaceArtifactView,
  type TeamspaceFolderView,
  type TeamspaceListing,
  type TeamspaceMemberView,
  type TeamspaceRole,
  type TeamspaceView,
} from '../api.js';
import { useAccount } from '../App.jsx';
import { useRouter } from '../router.jsx';
import { pdfApi } from '../pdf/api.js';
import { extractPdfFiles, isExternalFileDrag } from './folders/new-pdf.js';
import {
  ARTIFACT_DRAG,
  FOLDER_DRAG,
  clearFolderDrag,
  computeDropZone,
  getActiveFolderDrag,
  isArtifactDrag,
  isFolderDrag,
  isTeamspaceFolderDrag,
  readTeamspaceFolderDrag,
  startTeamspaceFolderDrag,
  type DropZone,
} from './folders/FolderTree.js';
import { MAX_FOLDER_DEPTH } from './folders/tree.js';
import { FolderGlyph } from './folders/icons.js';
import { FolderShareDialog } from './folders/FolderShareDialog.js';
import { Popover, MenuItem, MenuSeparator } from './folders/Menu.js';
import { Badge, Button, Dialog, TextInput } from './primitives.js';

function Chevron({ open }: { open: boolean }) {
  return (
    <svg
      width="12"
      height="12"
      viewBox="0 0 12 12"
      fill="none"
      aria-hidden="true"
      className={['shrink-0 text-ink-3 transition-transform duration-100', open ? 'rotate-90' : ''].join(' ')}
    >
      <path d="M4.25 2.5L7.75 6L4.25 9.5" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function RowMenu({
  label,
  count,
  children,
}: {
  label: string;
  count?: number;
  children: (close: () => void) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const btn = useRef<HTMLButtonElement>(null);
  return (
    <>
      {count !== undefined && count > 0 && !open && (
        <span className="shrink-0 pr-0.5 text-[11px] tabular-nums text-ink-3 group-hover:hidden">
          {count}
        </span>
      )}
      <button
        ref={btn}
        type="button"
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={(e) => {
          e.stopPropagation();
          setOpen((was) => !was);
        }}
        className={[
          'size-5 shrink-0 place-items-center rounded text-ink-3 transition-opacity hover:bg-sidebar-active hover:text-ink focus:grid',
          open ? 'grid bg-sidebar-active text-ink' : 'hidden group-hover:grid',
        ].join(' ')}
      >
        ···
      </button>
      <Popover anchor={btn.current} open={open} onClose={() => setOpen(false)} label={label}>
        {children(() => setOpen(false))}
      </Popover>
    </>
  );
}

const CONSUMER_DOMAINS = new Set([
  'gmail.com',
  'googlemail.com',
  'yahoo.com',
  'yahoo.co.in',
  'yahoo.co.uk',
  'outlook.com',
  'hotmail.com',
  'live.com',
  'msn.com',
  'icloud.com',
  'me.com',
  'mac.com',
  'proton.me',
  'protonmail.com',
  'aol.com',
  'zoho.com',
  'yandex.com',
  'mail.com',
  'gmx.com',
  'hey.com',
  'foxmail.com',
  'qq.com',
  '163.com',
  '126.com',
]);

const OPEN_STORAGE_KEY = 'oa:teamspaces-open';

function readOpenSet(): Set<string> {
  try {
    const raw = localStorage.getItem(OPEN_STORAGE_KEY);
    if (!raw) return new Set();
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? new Set(arr.filter((x): x is string => typeof x === 'string')) : new Set();
  } catch {
    return new Set();
  }
}

function saveOpenSet(ids: Set<string>): void {
  try {
    localStorage.setItem(OPEN_STORAGE_KEY, JSON.stringify([...ids]));
  } catch {
    // ignore storage errors
  }
}

function orgDomainOf(email: string | undefined): string | null {
  if (!email) return null;
  const at = email.lastIndexOf('@');
  if (at <= 0 || at === email.length - 1) return null;
  const d = email.slice(at + 1).trim().toLowerCase();
  return CONSUMER_DOMAINS.has(d) ? null : d;
}

function toSummary(a: TeamspaceArtifactView): ArtifactSummary {
  return {
    id: a.id,
    slug: a.slug,
    ownerId: a.ownerId,
    isPublic: a.isPublic,
    expiresAt: null,
    type: a.type,
    title: a.title,
    version: a.version,
    url: `/a/${a.slug}`,
    shared: true,
    teamspaceId: a.teamspaceId,
    teamspaceFolderId: a.teamspaceFolderId,
    createdAt: a.createdAt,
    updatedAt: a.updatedAt,
  };
}

export function TeamspacesSection({
  refreshKey,
  onChanged,
  renderArtifact,
}: {
  refreshKey: string;
  onChanged: () => void;
  renderArtifact: (artifact: ArtifactSummary, depth: number) => ReactNode;
}) {
  const { user } = useAccount();
  const { path, navigate } = useRouter();
  const [listing, setListing] = useState<TeamspaceListing>({ teamspaces: [], folders: [], artifacts: [] });
  const [openIds, setOpenIds] = useState<Set<string>>(readOpenSet);
  const [creating, setCreating] = useState(false);
  const [managing, setManaging] = useState<TeamspaceView | null>(null);
  const [newFolderTarget, setNewFolderTarget] = useState<{ teamspaceId: string; parentId: string | null } | null>(null);

  useEffect(() => {
    const onTitle = (event: Event) => {
      const detail = (event as CustomEvent<{ id: string; title: string }>).detail;
      if (!detail?.id || !detail.title) return;
      setListing((current) =>
        current.artifacts.some((a) => a.id === detail.id && a.title !== detail.title)
          ? {
              ...current,
              artifacts: current.artifacts.map((a) => (a.id === detail.id ? { ...a, title: detail.title } : a)),
            }
          : current,
      );
    };
    window.addEventListener('oa:artifact-title', onTitle);
    return () => window.removeEventListener('oa:artifact-title', onTitle);
  }, []);
  const [renameTarget, setRenameTarget] = useState<TeamspaceFolderView | null>(null);
  const [sharingFolder, setSharingFolder] = useState<{ teamspaceId: string; folder: TeamspaceFolderView } | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    endpoints
      .teamspaces()
      .then((res) => {
        setListing(res);
      })
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    load();
  }, [load, refreshKey]);

  const showToast = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast((cur) => (cur === msg ? null : cur)), 3200);
  };

  const toggleOpen = (id: string) => {
    setOpenIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      saveOpenSet(next);
      return next;
    });
  };

  const ensureOpen = (id: string) => {
    setOpenIds((prev) => {
      if (prev.has(id)) return prev;
      const next = new Set(prev);
      next.add(id);
      saveOpenSet(next);
      return next;
    });
  };

  const createInTeamspace = async (
    teamspaceId: string,
    folderId: string | null,
    type: 'doc' | 'dashboard',
  ) => {
    if (busy) return;
    setBusy(true);
    try {
      const created = await endpoints.createArtifactInTeamspace({
        type,
        content: type === 'doc' ? '' : JSON.stringify({ version: 1, title: 'Untitled dashboard', widgets: [], filters: [], sections: [] }),
        ...(type === 'doc' ? {} : { title: 'Untitled dashboard' }),
        teamspaceId,
        teamspaceFolderId: folderId,
      });
      ensureOpen(teamspaceId);
      if (folderId) ensureOpen(folderId);
      onChanged();
      navigate(`/a/${created.slug}`);
    } catch (err) {
      showToast(err instanceof ApiError ? err.message : 'Could not create artifact.');
    } finally {
      setBusy(false);
    }
  };

  const canNestTsFolder = (
    allInTs: TeamspaceFolderView[],
    movingId: string,
    targetParentId: string | null,
  ): boolean => {
    if (targetParentId === null) return true;
    if (targetParentId === movingId) return false;
    // Cycle check: targetParentId cannot be a descendant of movingId
    const queue = [movingId];
    const descendants = new Set<string>();
    while (queue.length > 0) {
      const cur = queue.shift()!;
      for (const f of allInTs) {
        if (f.parentId === cur && !descendants.has(f.id)) {
          descendants.add(f.id);
          queue.push(f.id);
        }
      }
    }
    if (descendants.has(targetParentId)) return false;
    // Depth check
    let parentDepth = 0;
    let cursor: string | null = targetParentId;
    const seen = new Set<string>();
    while (cursor && !seen.has(cursor)) {
      seen.add(cursor);
      parentDepth += 1;
      cursor = allInTs.find((f) => f.id === cursor)?.parentId ?? null;
    }
    const heightOf = (id: string): number => {
      const kids = allInTs.filter((f) => f.parentId === id);
      return 1 + Math.max(0, ...kids.map((k) => heightOf(k.id)));
    };
    return parentDepth + heightOf(movingId) <= MAX_FOLDER_DEPTH;
  };

  const reorderTsFolder = async (
    ts: TeamspaceView,
    movingId: string,
    parentId: string | null,
    targetId: string,
    placement: 'before' | 'after',
  ) => {
    const allInTs = foldersByTs.get(ts.id) ?? [];
    const moving = allInTs.find((f) => f.id === movingId);
    if (!moving) return;
    const siblings = allInTs
      .filter((f) => f.parentId === parentId && f.id !== movingId)
      .sort((a, b) => a.position - b.position || a.name.localeCompare(b.name));
    const targetIdx = siblings.findIndex((f) => f.id === targetId);
    if (targetIdx === -1) return;
    const insertIdx = placement === 'before' ? targetIdx : targetIdx + 1;
    siblings.splice(insertIdx, 0, { ...moving, parentId });

    try {
      for (let i = 0; i < siblings.length; i += 1) {
        const f = siblings[i]!;
        if (f.id === movingId) {
          await endpoints.updateTeamspaceFolder(ts.id, f.id, { parentId, position: i });
        } else if (f.position !== i) {
          await endpoints.updateTeamspaceFolder(ts.id, f.id, { position: i });
        }
      }
      onChanged();
    } catch (err) {
      showToast(err instanceof ApiError ? err.message : 'Could not reorder folder.');
    }
  };

  const handleDropOnTeamspace = async (
    event: DragEvent,
    teamspace: TeamspaceView,
    targetFolder: TeamspaceFolderView | null,
    zone: DropZone,
  ) => {
    event.preventDefault();
    event.stopPropagation();

    // 0. External PDF file(s) dropped from OS
    if (isExternalFileDrag(event)) {
      const pdfs = extractPdfFiles(event);
      if (pdfs.length === 0) {
        showToast('Only PDF files (.pdf) can be dropped here.');
        return;
      }
      try {
        let lastSlug: string | null = null;
        for (const file of pdfs) {
          const uploaded = await pdfApi.upload(file, {
            teamspaceId: teamspace.id,
            teamspaceFolderId: targetFolder?.id ?? null,
          });
          lastSlug = uploaded.slug;
        }
        ensureOpen(teamspace.id);
        if (targetFolder) ensureOpen(targetFolder.id);
        onChanged();
        showToast(
          pdfs.length === 1
            ? `Uploaded PDF to ${targetFolder ? targetFolder.name : teamspace.name}`
            : `Uploaded ${pdfs.length} PDFs to ${targetFolder ? targetFolder.name : teamspace.name}`,
        );
        if (lastSlug) navigate(`/a/${lastSlug}`);
      } catch (err) {
        showToast(err instanceof ApiError ? err.message : 'Could not upload PDF into Teamspace.');
      }
      return;
    }

    // 1. Artifact dropped
    if (isArtifactDrag(event)) {
      const artifactId = event.dataTransfer.getData(ARTIFACT_DRAG);
      if (!artifactId) return;
      try {
        await endpoints.moveArtifactToTeamspace(artifactId, teamspace.id, targetFolder?.id ?? null);
        ensureOpen(teamspace.id);
        if (targetFolder) ensureOpen(targetFolder.id);
        onChanged();
        showToast(`Moved to ${teamspace.name} — shared with team`);
      } catch (err) {
        showToast(err instanceof ApiError ? err.message : 'Could not move artifact into Teamspace.');
      }
      return;
    }

    // 2. Personal folder dropped into Teamspace
    if (isFolderDrag(event)) {
      const personalFolderId = event.dataTransfer.getData(FOLDER_DRAG);
      if (!personalFolderId) return;
      try {
        const targetParentId = targetFolder?.id ?? null;
        await endpoints.movePersonalFolderToTeamspace(personalFolderId, teamspace.id, targetParentId);
        ensureOpen(teamspace.id);
        if (targetFolder) ensureOpen(targetFolder.id);
        onChanged();
        window.dispatchEvent(new Event('oa:folders-changed'));
        showToast(`Moved folder to ${teamspace.name} — shared with team`);
      } catch (err) {
        showToast(err instanceof ApiError ? err.message : 'Could not move folder into Teamspace.');
      }
      return;
    }

    // 3. Teamspace subfolder dropped
    const tsFolder = readTeamspaceFolderDrag(event);
    if (!tsFolder) return;

    // Same Teamspace: reorder or reparent
    if (tsFolder.teamspaceId === teamspace.id) {
      if (targetFolder && tsFolder.folderId === targetFolder.id) return;
      const allInTs = foldersByTs.get(teamspace.id) ?? [];
      if (targetFolder && (zone === 'before' || zone === 'after')) {
        if (!canNestTsFolder(allInTs, tsFolder.folderId, targetFolder.parentId)) return;
        await reorderTsFolder(teamspace, tsFolder.folderId, targetFolder.parentId, targetFolder.id, zone);
        return;
      }
      const nextParentId = targetFolder?.id ?? null;
      if (!canNestTsFolder(allInTs, tsFolder.folderId, nextParentId)) return;
      try {
        const nextPos = allInTs
          .filter((f) => f.parentId === nextParentId)
          .reduce((max, f) => Math.max(max, f.position + 1), 0);
        await endpoints.updateTeamspaceFolder(teamspace.id, tsFolder.folderId, {
          parentId: nextParentId,
          position: nextPos,
        });
        ensureOpen(teamspace.id);
        if (targetFolder) ensureOpen(targetFolder.id);
        onChanged();
      } catch (err) {
        showToast(err instanceof ApiError ? err.message : 'Could not move folder.');
      }
      return;
    }

    // Cross-Teamspace move
    try {
      await endpoints.moveTeamspaceFolder(
        tsFolder.teamspaceId,
        tsFolder.folderId,
        teamspace.id,
        targetFolder?.id ?? null,
      );
      ensureOpen(teamspace.id);
      if (targetFolder) ensureOpen(targetFolder.id);
      onChanged();
      showToast(`Moved folder to ${teamspace.name}`);
    } catch (err) {
      showToast(err instanceof ApiError ? err.message : 'Could not move folder to Teamspace.');
    }
  };

  const foldersByTs = new Map<string, TeamspaceFolderView[]>();
  for (const f of listing.folders) {
    const arr = foldersByTs.get(f.teamspaceId) ?? [];
    arr.push(f);
    foldersByTs.set(f.teamspaceId, arr);
  }

  const artifactsByKey = new Map<string, TeamspaceArtifactView[]>();
  for (const a of listing.artifacts) {
    const key = a.teamspaceFolderId ? `f:${a.teamspaceFolderId}` : `ts:${a.teamspaceId}`;
    const arr = artifactsByKey.get(key) ?? [];
    arr.push(a);
    artifactsByKey.set(key, arr);
  }

  const renderSubfolders = (ts: TeamspaceView, parentId: string | null, depth: number): ReactNode => {
    const all = foldersByTs.get(ts.id) ?? [];
    const children = all
      .filter((f) => f.parentId === parentId)
      .slice()
      .sort((a, b) => a.position - b.position || a.name.localeCompare(b.name));
    const canEdit = ts.role === 'admin' || ts.role === 'editor';
    return children.map((folder) => {
      const isOpen = openIds.has(folder.id);
      const folderArts = artifactsByKey.get(`f:${folder.id}`) ?? [];
      const hasSubfolders = all.some((f) => f.parentId === folder.id);
      const hasKids = hasSubfolders || folderArts.length > 0;
      const folderUrl = `/teamspace/${ts.id}/folder/${folder.id}`;
      const isFolderActive = path === folderUrl;
      return (
        <Fragment key={folder.id}>
          <TeamspaceDropRow
            depth={depth}
            active={isFolderActive}
            canDrop={canEdit}
            draggable={canEdit}
            onDragStart={(e) => startTeamspaceFolderDrag(e, ts.id, folder.id, folder.name)}
            onDragEnd={clearFolderDrag}
            resolveZone={(e) => {
              if (!canEdit) return null;
              if (isExternalFileDrag(e) || isArtifactDrag(e) || isFolderDrag(e)) return 'inside';
              if (isTeamspaceFolderDrag(e)) {
                const dragged = getActiveFolderDrag();
                if (!dragged || dragged.kind !== 'teamspace') return 'inside';
                if (dragged.teamspaceId !== ts.id) return 'inside';
                if (dragged.folderId === folder.id) return null;
                const canPlaceSibling = canNestTsFolder(all, dragged.folderId, folder.parentId);
                const canPlaceInside = canNestTsFolder(all, dragged.folderId, folder.id);
                if (!canPlaceSibling && !canPlaceInside) return null;
                if (!canPlaceSibling) return 'inside';
                return computeDropZone(e, canPlaceInside);
              }
              return null;
            }}
            onDrop={(e, zone) => void handleDropOnTeamspace(e, ts, folder, zone)}
          >
            <button
              type="button"
              onClick={() => toggleOpen(folder.id)}
              aria-label={isOpen ? `Collapse ${folder.name}` : `Expand ${folder.name}`}
              tabIndex={hasKids ? 0 : -1}
              className={[
                'grid size-5 shrink-0 place-items-center rounded-[--radius-xs] text-ink-3 hover:text-ink',
                hasKids ? '' : 'invisible',
              ].join(' ')}
            >
              <Chevron open={isOpen} />
            </button>
            <button
              type="button"
              title={folder.name}
              onClick={() => navigate(folderUrl)}
              className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
            >
              <FolderGlyph icon="folder" color="gray" size={14} />
              <span
                className={[
                  'truncate text-[13px]',
                  isFolderActive ? 'font-medium text-ink' : 'text-ink-2 group-hover:text-ink',
                ].join(' ')}
              >
                {folder.name}
              </span>
            </button>
            {canEdit ? (
              <RowMenu label={`Actions for ${folder.name}`} count={folderArts.length}>
                {(close) => (
                  <>
                    <MenuItem icon="doc" onSelect={() => { close(); void createInTeamspace(ts.id, folder.id, 'doc'); }}>
                      New doc
                    </MenuItem>
                    <MenuItem icon="dashboard" onSelect={() => { close(); void createInTeamspace(ts.id, folder.id, 'dashboard'); }}>
                      New dashboard
                    </MenuItem>
                    <MenuItem
                      icon="doc"
                      onSelect={() => {
                        close();
                        const input = document.createElement('input');
                        input.type = 'file';
                        input.accept = '.pdf,application/pdf';
                        input.multiple = true;
                        input.onchange = async () => {
                          const files = Array.from(input.files ?? []);
                          if (files.length === 0) return;
                          try {
                            let lastSlug: string | null = null;
                            for (const file of files) {
                              const uploaded = await pdfApi.upload(file, {
                                teamspaceId: ts.id,
                                teamspaceFolderId: folder.id,
                              });
                              lastSlug = uploaded.slug;
                            }
                            ensureOpen(ts.id);
                            ensureOpen(folder.id);
                            onChanged();
                            if (lastSlug) navigate(`/a/${lastSlug}`);
                          } catch (err) {
                            showToast(err instanceof ApiError ? err.message : 'Could not upload PDF.');
                          }
                        };
                        input.click();
                      }}
                    >
                      Upload PDF
                    </MenuItem>
                    <MenuItem icon="subfolder" onSelect={() => { close(); setNewFolderTarget({ teamspaceId: ts.id, parentId: folder.id }); }}>
                      New subfolder
                    </MenuItem>
                    <MenuSeparator />
                    <MenuItem icon="share" onSelect={() => { close(); setSharingFolder({ teamspaceId: ts.id, folder }); }}>
                      Share…
                    </MenuItem>
                    <MenuItem onSelect={() => { close(); setRenameTarget(folder); }}>Rename</MenuItem>
                    <MenuItem
                      tone="danger"
                      onSelect={async () => {
                        close();
                        try {
                          await endpoints.deleteTeamspaceFolder(ts.id, folder.id);
                          onChanged();
                        } catch (err) {
                          showToast(err instanceof ApiError ? err.message : 'Could not delete folder.');
                        }
                      }}
                    >
                      Delete folder
                    </MenuItem>
                  </>
                )}
              </RowMenu>
            ) : (
              folderArts.length > 0 && (
                <span className="shrink-0 pr-0.5 text-[11px] tabular-nums text-ink-3">
                  {folderArts.length}
                </span>
              )
            )}
          </TeamspaceDropRow>
          {isOpen && (
            <div className="relative">
              <span
                aria-hidden="true"
                className="pointer-events-none absolute bottom-1 top-0.5 w-px bg-line/70"
                style={{ left: 13 + depth * 10 }}
              />
              {renderSubfolders(ts, folder.id, depth + 1)}
              {folderArts.map((a) => renderArtifact(toSummary(a), depth + 1))}
            </div>
          )}
        </Fragment>
      );
    });
  };

  return (
    <div className="mt-4">
      <div className="mb-1 flex items-center justify-between px-2.5">
        <span className="text-[11px] font-medium uppercase tracking-[0.06em] text-ink-3">
          Teamspaces
        </span>
        <button
          type="button"
          onClick={() => setCreating(true)}
          aria-label="New teamspace"
          title="New teamspace"
          className="grid size-5 place-items-center rounded-[--radius-sm] text-[14px] leading-none text-ink-3 transition-colors hover:bg-sidebar-hover hover:text-ink"
        >
          +
        </button>
      </div>

      {toast && (
        <div
          role="status"
          className="mx-2 mb-1.5 rounded-[--radius-sm] border border-line bg-surface px-2.5 py-1.5 text-[11.5px] text-ink-2"
        >
          {toast}
        </div>
      )}

      {listing.teamspaces.length === 0 ? (
        <button
          type="button"
          onClick={() => setCreating(true)}
          className="flex w-full items-center gap-2 rounded-[--radius-sm] px-2.5 py-1.5 text-left text-[12.5px] text-ink-3 transition-colors hover:bg-sidebar-hover hover:text-ink"
        >
          <span aria-hidden="true" className="text-[13px]">+</span>
          <span>Create a teamspace…</span>
        </button>
      ) : (
        <div className="flex flex-col gap-px">
          {listing.teamspaces.map((ts) => {
            const isOpen = openIds.has(ts.id);
            const canEdit = ts.role === 'admin' || ts.role === 'editor';
            const rootArts = artifactsByKey.get(`ts:${ts.id}`) ?? [];
            const rootFolders = (foldersByTs.get(ts.id) ?? []).filter((f) => f.parentId === null);
            const isEmpty = rootArts.length === 0 && rootFolders.length === 0;
            const tsUrl = `/teamspace/${ts.id}`;
            const isTsActive = path === tsUrl;
            const totalInTs = listing.artifacts.filter((a) => a.teamspaceId === ts.id).length;
            return (
              <Fragment key={ts.id}>
                <TeamspaceDropRow
                  depth={0}
                  active={isTsActive}
                  canDrop={canEdit}
                  resolveZone={(e) => {
                    if (!canEdit) return null;
                    if (isExternalFileDrag(e) || isArtifactDrag(e) || isFolderDrag(e) || isTeamspaceFolderDrag(e)) return 'inside';
                    return null;
                  }}
                  onDrop={(e, zone) => void handleDropOnTeamspace(e, ts, null, zone)}
                >
                  <button
                    type="button"
                    onClick={() => toggleOpen(ts.id)}
                    aria-label={isOpen ? `Collapse ${ts.name}` : `Expand ${ts.name}`}
                    className="grid size-5 shrink-0 place-items-center rounded-[--radius-xs] text-ink-3 hover:text-ink"
                  >
                    <Chevron open={isOpen} />
                  </button>
                  <button
                    type="button"
                    title={ts.name}
                    onClick={() => navigate(tsUrl)}
                    className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                  >
                    <span
                      aria-hidden="true"
                      className="grid size-4 shrink-0 place-items-center rounded-[4px] bg-accent/15 text-[10px] font-semibold text-accent"
                    >
                      {ts.name.slice(0, 1).toUpperCase()}
                    </span>
                    <span className="truncate text-[13.5px] font-medium text-ink">{ts.name}</span>
                  </button>
                  <RowMenu label={`Actions for ${ts.name}`} count={totalInTs}>
                    {(close) => (
                      <>
                        {canEdit && (
                          <>
                            <MenuItem icon="doc" onSelect={() => { close(); void createInTeamspace(ts.id, null, 'doc'); }}>
                              New doc
                            </MenuItem>
                            <MenuItem icon="dashboard" onSelect={() => { close(); void createInTeamspace(ts.id, null, 'dashboard'); }}>
                              New dashboard
                            </MenuItem>
                            <MenuItem icon="subfolder" onSelect={() => { close(); setNewFolderTarget({ teamspaceId: ts.id, parentId: null }); }}>
                              New subfolder
                            </MenuItem>
                            <MenuSeparator />
                          </>
                        )}
                        <MenuItem onSelect={() => { close(); setManaging(ts); }}>
                          {ts.role === 'admin' ? 'Settings & members…' : 'Members…'}
                        </MenuItem>
                      </>
                    )}
                  </RowMenu>
                </TeamspaceDropRow>

                {isOpen && (
                  <div className="relative">
                    <span
                      aria-hidden="true"
                      className="pointer-events-none absolute bottom-1 top-0.5 w-px bg-line/70"
                      style={{ left: 13 }}
                    />
                    {renderSubfolders(ts, null, 1)}
                    {rootArts.map((a) => renderArtifact(toSummary(a), 1))}
                    {isEmpty && (
                      <div className="py-1 pl-7 pr-2 text-[12px] text-ink-3">
                        Empty. Drag or create here.
                      </div>
                    )}
                  </div>
                )}
              </Fragment>
            );
          })}
        </div>
      )}

      {creating && (
        <CreateTeamspaceDialog
          defaultOrgDomain={orgDomainOf(user.email)}
          onClose={() => setCreating(false)}
          onCreated={(created) => {
            setCreating(false);
            ensureOpen(created.id);
            onChanged();
          }}
        />
      )}

      {managing && (
        <TeamspaceSettingsDialog
          teamspace={managing}
          defaultOrgDomain={orgDomainOf(user.email)}
          onClose={() => setManaging(null)}
          onUpdated={() => {
            onChanged();
          }}
          onDeleted={() => {
            setManaging(null);
            onChanged();
          }}
        />
      )}

      {newFolderTarget && (
        <FolderNameDialog
          title="New subfolder"
          initialValue=""
          submitLabel="Create"
          onClose={() => setNewFolderTarget(null)}
          onSubmit={async (name) => {
            const folder = await endpoints.createTeamspaceFolder(newFolderTarget.teamspaceId, {
              name,
              parentId: newFolderTarget.parentId,
            });
            ensureOpen(newFolderTarget.teamspaceId);
            if (newFolderTarget.parentId) ensureOpen(newFolderTarget.parentId);
            ensureOpen(folder.id);
            setNewFolderTarget(null);
            load();
          }}
        />
      )}

      {renameTarget && (
        <FolderNameDialog
          title="Rename subfolder"
          initialValue={renameTarget.name}
          submitLabel="Save"
          onClose={() => setRenameTarget(null)}
          onSubmit={async (name) => {
            await endpoints.updateTeamspaceFolder(renameTarget.teamspaceId, renameTarget.id, { name });
            setRenameTarget(null);
            load();
          }}
        />
      )}

      {sharingFolder && (
        <FolderShareDialog
          folder={sharingFolder.folder}
          teamspaceId={sharingFolder.teamspaceId}
          open
          onClose={() => setSharingFolder(null)}
          onChanged={onChanged}
        />
      )}
    </div>
  );
}

function TeamspaceDropRow({
  depth,
  active = false,
  canDrop,
  draggable = false,
  onDragStart,
  onDragEnd,
  resolveZone,
  onDrop,
  children,
}: {
  depth: number;
  active?: boolean;
  canDrop: boolean;
  draggable?: boolean;
  onDragStart?: (e: DragEvent) => void;
  onDragEnd?: () => void;
  resolveZone: (e: DragEvent) => DropZone | null;
  onDrop: (e: DragEvent, zone: DropZone) => void;
  children: ReactNode;
}) {
  const [zone, setZone] = useState<DropZone | null>(null);
  return (
    <div
      draggable={draggable}
      onDragStart={onDragStart}
      onDragEnd={() => {
        setZone(null);
        onDragEnd?.();
      }}
      style={{ paddingLeft: `${4 + depth * 10}px` }}
      onDragOver={(e) => {
        if (!canDrop) return;
        const nextZone = resolveZone(e);
        if (!nextZone) return;
        e.preventDefault();
        e.stopPropagation();
        e.dataTransfer.dropEffect = isExternalFileDrag(e) ? 'copy' : 'move';
        setZone(nextZone);
      }}
      onDragLeave={() => setZone(null)}
      onDrop={(e) => {
        const nextZone = resolveZone(e);
        setZone(null);
        if (canDrop && nextZone) onDrop(e, nextZone);
      }}
      className={[
        'group relative flex items-center gap-0.5 rounded-[--radius-sm] py-[5px] pr-1.5 transition-colors',
        zone === 'inside'
          ? 'bg-accent/10 ring-1 ring-accent'
          : active
            ? 'bg-sidebar-active text-ink'
            : 'hover:bg-sidebar-hover',
        zone === 'before'
          ? 'before:pointer-events-none before:absolute before:inset-x-2 before:top-0 before:h-[2px] before:rounded-full before:bg-accent'
          : '',
        zone === 'after'
          ? 'after:pointer-events-none after:absolute after:inset-x-2 after:bottom-0 after:h-[2px] after:rounded-full after:bg-accent'
          : '',
      ].join(' ')}
    >
      {children}
    </div>
  );
}

function CreateTeamspaceDialog({
  defaultOrgDomain,
  onClose,
  onCreated,
}: {
  defaultOrgDomain: string | null;
  onClose: () => void;
  onCreated: (ts: TeamspaceView) => void;
}) {
  const [name, setName] = useState('');
  const [enableAutoJoin, setEnableAutoJoin] = useState(Boolean(defaultOrgDomain));
  const [defaultRole, setDefaultRole] = useState<ShareRole>('editor');
  const [invitesText, setInvitesText] = useState('');
  const [allowPublic, setAllowPublic] = useState(true);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    setBusy(true);
    setErr(null);
    const members = invitesText
      .split(/[,\s]+/)
      .map((s) => s.trim())
      .filter((s) => s.includes('@'))
      .map((email) => ({ email, role: 'editor' as TeamspaceRole }));
    try {
      const created = await endpoints.createTeamspace({
        name: name.trim(),
        defaultRole,
        autoJoinDomain: enableAutoJoin && defaultOrgDomain ? defaultOrgDomain : null,
        allowPublic,
        members,
      });
      onCreated(created);
    } catch (error) {
      setErr(error instanceof ApiError ? error.message : 'Could not create teamspace.');
      setBusy(false);
    }
  };

  return (
    <Dialog open onClose={onClose} title="New teamspace">
      <form onSubmit={(e) => void submit(e)} className="space-y-3.5">
        <label className="block">
          <span className="text-[12px] font-medium text-ink-2">Teamspace name</span>
          <TextInput
            autoFocus
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="e.g. Applied AI, Engineering, Clients"
            className="mt-1"
            maxLength={100}
            required
          />
        </label>

        {defaultOrgDomain && (
          <div className="rounded-[--radius] border border-line bg-sunken/50 p-3 space-y-2.5">
            <label className="flex items-start gap-2 text-[12.5px] text-ink">
              <input
                type="checkbox"
                checked={enableAutoJoin}
                onChange={(e) => setEnableAutoJoin(e.target.checked)}
                className="mt-0.5 h-3.5 w-3.5 rounded border-line accent-accent"
              />
              <span>
                Everyone with an <strong>@{defaultOrgDomain}</strong> email joins automatically
              </span>
            </label>
            {enableAutoJoin && (
              <label className="block pl-5">
                <span className="text-[11.5px] text-ink-3">Default role for @{defaultOrgDomain}</span>
                <select
                  value={defaultRole}
                  onChange={(e) => setDefaultRole(e.target.value as ShareRole)}
                  className="mt-1 h-8 w-full rounded-[--radius-sm] border border-line bg-surface px-2 text-[12.5px] text-ink"
                >
                  <option value="editor">Editor (can create &amp; edit)</option>
                  <option value="commenter">Commenter (can view &amp; comment)</option>
                  <option value="viewer">Viewer (read-only)</option>
                </select>
              </label>
            )}
          </div>
        )}

        <label className="block">
          <span className="text-[12px] font-medium text-ink-2">Invite specific people (optional)</span>
          <TextInput
            value={invitesText}
            onChange={(e) => setInvitesText(e.target.value)}
            placeholder="alice@company.com, bob@partner.com"
            className="mt-1"
          />
          <span className="mt-1 block text-[11.5px] text-ink-3">
            Works even before they sign up — they’ll see this teamspace on first login.
          </span>
        </label>

        <label className="flex items-center gap-2 text-[12.5px] text-ink-2">
          <input
            type="checkbox"
            checked={allowPublic}
            onChange={(e) => setAllowPublic(e.target.checked)}
            className="h-3.5 w-3.5 rounded border-line accent-accent"
          />
          Allow public links for artifacts in this teamspace
        </label>

        {err && <p className="text-[12px] text-danger">{err}</p>}

        <div className="flex justify-end gap-2 pt-1">
          <Button type="button" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button type="submit" tone="primary" disabled={busy || !name.trim()}>
            {busy ? 'Creating…' : 'Create teamspace'}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function TeamspaceSettingsDialog({
  teamspace,
  defaultOrgDomain,
  onClose,
  onUpdated,
  onDeleted,
}: {
  teamspace: TeamspaceView;
  defaultOrgDomain: string | null;
  onClose: () => void;
  onUpdated: () => void;
  onDeleted: () => void;
}) {
  const isAdmin = teamspace.role === 'admin';
  const [name, setName] = useState(teamspace.name);
  const [autoJoin, setAutoJoin] = useState(Boolean(teamspace.autoJoinDomain));
  const [defaultRole, setDefaultRole] = useState<ShareRole>(teamspace.defaultRole);
  const [allowPublic, setAllowPublic] = useState(teamspace.allowPublic);
  const [saving, setSaving] = useState(false);
  const [saveErr, setSaveErr] = useState<string | null>(null);
  const [savedMsg, setSavedMsg] = useState(false);

  const [members, setMembers] = useState<TeamspaceMemberView[]>([]);
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteRole, setInviteRole] = useState<TeamspaceRole>('editor');
  const [memberBusy, setMemberBusy] = useState(false);
  const [memberErr, setMemberErr] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);

  useEffect(() => {
    endpoints
      .teamspaceMembers(teamspace.id)
      .then((res) => setMembers(res.members))
      .catch(() => setMemberErr('Could not load members.'));
  }, [teamspace.id]);

  const domainOption = teamspace.autoJoinDomain ?? defaultOrgDomain;

  const saveGeneral = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setSaveErr(null);
    setSavedMsg(false);
    try {
      await endpoints.updateTeamspace(teamspace.id, {
        name: name.trim(),
        defaultRole,
        autoJoinDomain: autoJoin && domainOption ? domainOption : null,
        allowPublic,
      });
      setSavedMsg(true);
      onUpdated();
      setTimeout(() => setSavedMsg(false), 2000);
    } catch (err) {
      setSaveErr(err instanceof ApiError ? err.message : 'Could not save settings.');
    } finally {
      setSaving(false);
    }
  };

  const invite = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!inviteEmail.trim()) return;
    setMemberBusy(true);
    setMemberErr(null);
    try {
      const res = await endpoints.addTeamspaceMember(teamspace.id, inviteEmail.trim(), inviteRole);
      setMembers(res.members);
      setInviteEmail('');
      onUpdated();
    } catch (err) {
      setMemberErr(err instanceof ApiError ? err.message : 'Could not invite member.');
    } finally {
      setMemberBusy(false);
    }
  };

  const changeRole = async (memberId: string, role: TeamspaceRole) => {
    setMemberBusy(true);
    setMemberErr(null);
    try {
      const res = await endpoints.updateTeamspaceMemberRole(teamspace.id, memberId, role);
      setMembers(res.members);
      onUpdated();
    } catch (err) {
      setMemberErr(err instanceof ApiError ? err.message : 'Could not change role.');
    } finally {
      setMemberBusy(false);
    }
  };

  const remove = async (memberId: string) => {
    setMemberBusy(true);
    setMemberErr(null);
    try {
      const res = await endpoints.removeTeamspaceMember(teamspace.id, memberId);
      setMembers(res.members);
      onUpdated();
    } catch (err) {
      setMemberErr(err instanceof ApiError ? err.message : 'Could not remove member.');
    } finally {
      setMemberBusy(false);
    }
  };

  const deleteTs = async () => {
    setSaving(true);
    try {
      await endpoints.deleteTeamspace(teamspace.id);
      onDeleted();
    } catch (err) {
      setSaveErr(err instanceof ApiError ? err.message : 'Could not delete teamspace.');
      setSaving(false);
    }
  };

  return (
    <Dialog open onClose={onClose} title={isAdmin ? `${teamspace.name} — Settings` : `${teamspace.name} — Members`}>
      <div className="space-y-4">
        {isAdmin && (
          <form onSubmit={(e) => void saveGeneral(e)} className="space-y-3 border-b border-line pb-4">
            <label className="block">
              <span className="text-[12px] font-medium text-ink-2">Name</span>
              <TextInput value={name} onChange={(e) => setName(e.target.value)} className="mt-1" maxLength={100} required />
            </label>

            {domainOption && (
              <div className="space-y-2 rounded-[--radius-sm] border border-line bg-sunken/40 p-2.5">
                <label className="flex items-center gap-2 text-[12.5px] text-ink">
                  <input
                    type="checkbox"
                    checked={autoJoin}
                    onChange={(e) => setAutoJoin(e.target.checked)}
                    className="h-3.5 w-3.5 rounded border-line accent-accent"
                  />
                  Auto-join everyone with <strong>@{domainOption}</strong>
                </label>
                {autoJoin && (
                  <select
                    value={defaultRole}
                    onChange={(e) => setDefaultRole(e.target.value as ShareRole)}
                    className="h-8 w-full rounded-[--radius-sm] border border-line bg-surface px-2 text-[12.5px] text-ink"
                  >
                    <option value="editor">Editor</option>
                    <option value="commenter">Commenter</option>
                    <option value="viewer">Viewer</option>
                  </select>
                )}
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="flex items-center gap-2 text-[12.5px] text-ink-2">
                <input
                  type="checkbox"
                  checked={allowPublic}
                  onChange={(e) => setAllowPublic(e.target.checked)}
                  className="h-3.5 w-3.5 rounded border-line accent-accent"
                />
                Allow public links
              </label>
              <div className="flex items-center gap-2">
                {savedMsg && <span className="text-[12px] text-ink-3">Saved</span>}
                <Button size="sm" tone="primary" type="submit" disabled={saving}>
                  {saving ? 'Saving…' : 'Save'}
                </Button>
              </div>
            </div>
            {saveErr && <p className="text-[12px] text-danger">{saveErr}</p>}
          </form>
        )}

        <div className="space-y-2.5">
          <div className="text-[12px] font-medium text-ink-2">Members ({members.length})</div>
          {isAdmin && (
            <form onSubmit={(e) => void invite(e)} className="flex flex-wrap items-center gap-2">
              <TextInput
                type="email"
                value={inviteEmail}
                onChange={(e) => setInviteEmail(e.target.value)}
                placeholder="teammate@company.com"
                className="min-w-[180px] flex-1"
                required
              />
              <select
                value={inviteRole}
                onChange={(e) => setInviteRole(e.target.value as TeamspaceRole)}
                className="h-8 rounded-[--radius-sm] border border-line bg-surface px-2 text-[12px] text-ink"
              >
                <option value="editor">Editor</option>
                <option value="commenter">Commenter</option>
                <option value="viewer">Viewer</option>
                <option value="admin">Admin</option>
              </select>
              <Button size="sm" type="submit" disabled={memberBusy}>
                Invite
              </Button>
            </form>
          )}
          {memberErr && <p className="text-[12px] text-danger">{memberErr}</p>}

          <div className="max-h-56 divide-y divide-line overflow-y-auto rounded-[--radius-sm] border border-line bg-sunken/30">
            {members.map((m) => (
              <div key={m.id} className="flex items-center justify-between gap-2 px-3 py-2 text-[12.5px]">
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5">
                    <span className="truncate font-medium text-ink">{m.name || m.email}</span>
                    {m.pending && <Badge>Pending</Badge>}
                  </div>
                  {m.name && <div className="truncate text-[11.5px] text-ink-3">{m.email}</div>}
                </div>
                {isAdmin ? (
                  <div className="flex items-center gap-1.5">
                    <select
                      value={m.role}
                      disabled={memberBusy}
                      onChange={(e) => void changeRole(m.id, e.target.value as TeamspaceRole)}
                      className="h-7 rounded-[--radius-sm] border border-line bg-surface px-1.5 text-[11.5px] text-ink"
                    >
                      <option value="admin">Admin</option>
                      <option value="editor">Editor</option>
                      <option value="commenter">Commenter</option>
                      <option value="viewer">Viewer</option>
                    </select>
                    <Button size="sm" tone="ghost" disabled={memberBusy} onClick={() => void remove(m.id)}>
                      Remove
                    </Button>
                  </div>
                ) : (
                  <Badge>{m.role}</Badge>
                )}
              </div>
            ))}
          </div>
        </div>

        {isAdmin && (
          <div className="flex items-center justify-between border-t border-line pt-3">
            {!confirmDelete ? (
              <Button size="sm" tone="ghost" onClick={() => setConfirmDelete(true)}>
                Delete teamspace…
              </Button>
            ) : (
              <div className="flex flex-wrap items-center gap-2 text-[12px] text-ink-2">
                <span>Artifacts stay safe in owners’ Unfiled.</span>
                <Button size="sm" tone="danger" disabled={saving} onClick={() => void deleteTs()}>
                  Confirm delete
                </Button>
                <Button size="sm" onClick={() => setConfirmDelete(false)}>
                  Cancel
                </Button>
              </div>
            )}
            <Button size="sm" onClick={onClose}>
              Done
            </Button>
          </div>
        )}
      </div>
    </Dialog>
  );
}

function FolderNameDialog({
  title,
  initialValue,
  submitLabel,
  onClose,
  onSubmit,
}: {
  title: string;
  initialValue: string;
  submitLabel: string;
  onClose: () => void;
  onSubmit: (name: string) => Promise<void>;
}) {
  const [name, setName] = useState(initialValue);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    setBusy(true);
    setErr(null);
    try {
      await onSubmit(name.trim());
    } catch (error) {
      setErr(error instanceof ApiError ? error.message : 'Could not save folder.');
      setBusy(false);
    }
  };

  return (
    <Dialog open onClose={onClose} title={title}>
      <form onSubmit={(e) => void submit(e)} className="space-y-3">
        <TextInput
          autoFocus
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Folder name"
          maxLength={100}
          required
        />
        {err && <p className="text-[12px] text-danger">{err}</p>}
        <div className="flex justify-end gap-2">
          <Button type="button" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button type="submit" tone="primary" disabled={busy || !name.trim()}>
            {busy ? 'Saving…' : submitLabel}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
