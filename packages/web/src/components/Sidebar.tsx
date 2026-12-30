/**
 * The sidebar, and the frame around every signed-in screen.
 *
 * It holds what you published and what other people shared with you, so moving
 * between documents never needs a trip back to a dashboard.
 *
 * It collapses to a thin rail when an artifact is open, because somebody who
 * followed a link came to read one document, not to browse. The rail is still a
 * target: one click brings the sidebar back. That choice is remembered per
 * person, so somebody who prefers it open keeps it open.
 */

import { Fragment, useEffect, useRef, useState } from 'react';
import { Link, useRouter } from '../router.jsx';
import { useAccount } from '../App.jsx';
import { type ArtifactSummary, type SharedArtifact } from '../api.js';
import { TYPE_LETTER } from '../type-letter.js';
import type { ArtifactType } from '@open-artifact/shared';
import { Button, Dialog, Spinner } from './primitives.js';
import {
  NotificationsIconButton,
  NotificationsPanel,
  useNotificationPolling,
} from './Notifications.js';
import { endpoints } from '../api.js';
import { useStars } from '../stars.js';
import { ThemeControl } from './ThemeControl.js';
import { useFolders } from './folders/FoldersProvider.js';
import { FoldersSection, startArtifactDrag, isArtifactDrag, ARTIFACT_DRAG } from './folders/FolderTree.js';
import { SharedFoldersSection, useSharedFolders } from './folders/SharedFolders.js';
import { MoveToPopover } from './folders/MoveTo.js';
import { Popover, MenuItem, MenuSeparator } from './folders/Menu.js';
import { Glyph } from './folders/icons.js';
import { useNewDoc, requestNewDoc } from './folders/new-doc.js';
import { useNewDashboard } from './folders/new-dashboard.js';
import { useNewSheet } from './folders/new-sheet.js';
import { useUploadPdf, isExternalFileDrag } from './folders/new-pdf.js';
import { requestNewDeck } from './folders/new-deck.js';
import { SearchPalette, openSearch } from './SearchPalette.js';
import { WorkspaceSwitcher } from './WorkspaceSwitcher.js';
import { TeamspacesSection } from './TeamspacesSection.js';
import { usePageTree, nestedIds, summaryOf } from '../doc/page-tree.js';

const COLLAPSE_PREFERENCE = 'oa.sidebar.collapsed';
const SIDEBAR_WIDTH_KEY = 'oa.sidebar.width';
const SIDEBAR_WIDTH_DEFAULT = 260;
const SIDEBAR_WIDTH_MIN = 240;
const SIDEBAR_WIDTH_MAX = 420;

function readSidebarWidth(): number {
  try {
    const raw = localStorage.getItem(SIDEBAR_WIDTH_KEY);
    if (!raw) return SIDEBAR_WIDTH_DEFAULT;
    const parsed = Number(raw);
    if (!Number.isFinite(parsed)) return SIDEBAR_WIDTH_DEFAULT;
    return Math.min(SIDEBAR_WIDTH_MAX, Math.max(SIDEBAR_WIDTH_MIN, Math.round(parsed)));
  } catch {
    return SIDEBAR_WIDTH_DEFAULT;
  }
}

export interface SidebarData {
  mine: ArtifactSummary[];
  shared: SharedArtifact[];
  loading: boolean;
  /** Reloads both lists, after something was made here. */
  refresh?: () => void;
}

export function AppFrame({
  data,
  children,
  /** True on an artifact page, where the sidebar starts collapsed. */
  focusMode = false,
}: {
  data: SidebarData;
  children: React.ReactNode;
  focusMode?: boolean;
}) {
  const [collapsed, setCollapsed] = useState(() => initialCollapsed(focusMode));

  // Following a link into an artifact collapses the sidebar; going back to the
  // dashboard opens it again. Somebody who has set a preference keeps it.
  useEffect(() => {
    if (readPreference() !== null) return;
    setCollapsed(focusMode);
  }, [focusMode]);

  function toggle() {
    setCollapsed((wasCollapsed) => {
      const next = !wasCollapsed;
      try {
        localStorage.setItem(COLLAPSE_PREFERENCE, String(next));
      } catch {
        // Private browsing refuses this. Not remembering is a small loss.
      }
      return next;
    });
  }

  return (
    <div className="flex min-h-dvh">
      <Sidebar data={data} collapsed={collapsed} onToggle={toggle} />
      <div className="min-w-0 flex-1">{children}</div>
      <SearchPalette />
    </div>
  );
}

function initialCollapsed(focusMode: boolean): boolean {
  return readPreference() ?? focusMode;
}

function readPreference(): boolean | null {
  try {
    const stored = localStorage.getItem(COLLAPSE_PREFERENCE);
    return stored === null ? null : stored === 'true';
  } catch {
    return null;
  }
}

function Sidebar({
  data,
  collapsed,
  onToggle,
}: {
  data: SidebarData;
  collapsed: boolean;
  onToggle: () => void;
}) {
  const { path, navigate } = useRouter();
  const { user } = useAccount();
  const stars = useStars();
  const folders = useFolders();
  const notifyArtifactsChanged = () => {
    window.dispatchEvent(new CustomEvent('oa:artifacts-changed'));
  };
  const newDoc = useNewDoc(notifyArtifactsChanged);
  const newDashboard = useNewDashboard(notifyArtifactsChanged);
  const newSheet = useNewSheet(notifyArtifactsChanged);
  const uploadPdf = useUploadPdf(notifyArtifactsChanged);
  const [deleting, setDeleting] = useState<ArtifactSummary | null>(null);
  const [bellOpen, setBellOpen] = useState(false);
  const [refreshVersion, setRefreshVersion] = useState(0);
  const [width, setWidth] = useState<number>(readSidebarWidth);
  const [resizing, setResizing] = useState(false);

  const startResize = (event: React.PointerEvent) => {
    event.preventDefault();
    const startX = event.clientX;
    const startWidth = width;
    let latest = startWidth;
    setResizing(true);
    const prevCursor = document.body.style.cursor;
    const prevSelect = document.body.style.userSelect;
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';

    const onMove = (moveEvent: PointerEvent) => {
      latest = Math.min(SIDEBAR_WIDTH_MAX, Math.max(SIDEBAR_WIDTH_MIN, Math.round(startWidth + (moveEvent.clientX - startX))));
      setWidth(latest);
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      document.body.style.cursor = prevCursor;
      document.body.style.userSelect = prevSelect;
      setResizing(false);
      try {
        localStorage.setItem(SIDEBAR_WIDTH_KEY, String(latest));
      } catch {
        // Private browsing refuses storage.
      }
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  // Single coalesced listener for sidebar-wide refreshes (shared folders,
  // page tree, teamspaces) so mutations trigger 1 clean refresh and clicking
  // between artifacts triggers 0 sidebar refetches.
  useEffect(() => {
    let queued = false;
    const onArtifactsChanged = () => {
      if (queued) return;
      queued = true;
      queueMicrotask(() => {
        queued = false;
        setRefreshVersion((v) => v + 1);
      });
    };
    window.addEventListener('oa:artifacts-changed', onArtifactsChanged);
    return () => window.removeEventListener('oa:artifacts-changed', onArtifactsChanged);
  }, []);
  const openNotificationArtifact = (slug: string, threadId: string | null) => {
    navigate(threadId ? `/a/${slug}?thread=${threadId}` : `/a/${slug}`);
  };
  const { unread, setUnread } = useNotificationPolling(openNotificationArtifact, bellOpen);
  const ownedIds = new Set(data.mine.map((artifact) => artifact.id));
  const sharedFolderIds = new Set<string>();
  {
    const byId = new Map(folders.listing.folders.map((f) => [f.id, f]));
    for (const folder of folders.listing.folders) {
      let cur: typeof folder | undefined = folder;
      const seen = new Set<string>();
      while (cur && !seen.has(cur.id)) {
        seen.add(cur.id);
        if (cur.shared) {
          sharedFolderIds.add(folder.id);
          break;
        }
        cur = cur.parentId ? byId.get(cur.parentId) : undefined;
      }
    }
  }
  // Only somebody who has not connected an assistant yet gets the nudge.
  const notConnected = user.connectedApps.length === 0;

  // Everything this person can see, by id, so a filed row can be drawn from it.
  // An artifact filed and since unshared simply has no row to draw.
  const known = new Map<string, { artifact: ArtifactSummary; subtitle?: string }>();
  for (const artifact of data.mine) known.set(artifact.id, { artifact });
  for (const artifact of data.shared) {
    known.set(artifact.id, { artifact, subtitle: artifact.ownerName ?? artifact.ownerEmail ?? undefined });
  }

  // Folders other people shared with you. What is in them lives there, not
  // also in "Shared with you" below.
  const sharedFolders = useSharedFolders(String(refreshVersion));
  const inSharedFolder = new Set((sharedFolders?.items ?? []).map((item) => item.artifactId));
  for (const artifact of sharedFolders?.artifacts ?? []) {
    if (!known.has(artifact.id)) {
      known.set(artifact.id, { artifact, subtitle: artifact.ownerName ?? artifact.ownerEmail ?? undefined });
    }
  }

  // The starred section draws from both lists: you can star what you own and
  // what was shared with you. Shown only when something is starred.
  const starred = [...known.values()].filter((entry) => stars.isStarred(entry.artifact.id));

  // Sub-pages sit under their doc, wherever that is.
  const tree = usePageTree(refreshVersion);
  const nested = nestedIds(tree);

  // A filed artifact lives in its folder or Teamspace; the lists below hold the rest.
  const unfiled = (artifact: ArtifactSummary) =>
    folders.folderOf(artifact.id) === null && !artifact.teamspaceId && !nested.has(artifact.id);
  const mine = data.mine.filter(unfiled);
  const shared = data.shared.filter((artifact) => unfiled(artifact) && !inSharedFolder.has(artifact.id));

  const row = (
    artifact: ArtifactSummary,
    options: { subtitle?: string; depth?: number; inTeamspace?: boolean } = {},
  ): React.ReactNode => {
    const folderId = folders.folderOf(artifact.id);
    const isShared =
      !options.inTeamspace &&
      ownedIds.has(artifact.id) &&
      (Boolean(artifact.shared) || artifact.isPublic === 1 || (folderId !== null && sharedFolderIds.has(folderId)));
    return (
      <Fragment key={artifact.id}>
        <ArtifactLink
          artifact={artifact}
          subtitle={options.subtitle}
          depth={options.depth ?? 0}
          active={path === `/a/${artifact.slug}`}
          starred={stars.isStarred(artifact.id)}
          shared={isShared}
          onToggleStar={() => stars.toggle(artifact.id)}
          onDelete={ownedIds.has(artifact.id) ? () => setDeleting(artifact) : undefined}
        />
        {(options.depth ?? 0) < 6 &&
          (tree[artifact.id] ?? []).map((child) =>
            row(known.get(child.id)?.artifact ?? summaryOf(child), {
              depth: (options.depth ?? 0) + 1,
              inTeamspace: options.inTeamspace,
            }),
          )}
      </Fragment>
    );
  };

  if (collapsed) {
    return (
      <aside className="sticky top-0 z-10 flex h-dvh w-11 shrink-0 flex-col items-center gap-1 bg-sidebar py-3">
        <button
          type="button"
          onClick={onToggle}
          aria-label="Show sidebar"
          aria-expanded={false}
          className="grid size-7 place-items-center rounded-[--radius-sm] text-ink-3 transition-colors hover:bg-sidebar-hover hover:text-ink"
        >
          <PanelIcon />
        </button>
        <NotificationsIconButton
          unread={unread}
          open={bellOpen}
          onToggle={() => setBellOpen((wasOpen) => !wasOpen)}
        />
        <NewMenuButton
          compact
          busyLabel={
            newDoc.busy
              ? 'Making a doc…'
              : newDashboard.busy
                ? 'Making a dashboard…'
                : newSheet.busy
                  ? 'Making a spreadsheet…'
                  : uploadPdf.busy
                    ? 'Uploading PDF…'
                    : null
          }
          onNewDoc={() => void newDoc.create()}
          onNewDashboard={() => void newDashboard.create()}
          onNewDeck={() => requestNewDeck()}
          onNewSheet={() => void newSheet.create()}
          onUploadPdf={() => uploadPdf.pickAndUpload()}
          onImport={() => requestNewDoc({ folderId: null, onCreated: noop, mode: 'import' })}
        />
        {bellOpen && (
          <NotificationsPanel
            anchorClass="top-10 left-[calc(100%+8px)]"
            onCountChanged={setUnread}
            onClose={() => setBellOpen(false)}
            onOpenArtifact={openNotificationArtifact}
          />
        )}
      </aside>
    );
  }

  const sharedFolderCount = sharedFolders?.folders.length ?? 0;
  const totalSharedCount = shared.length + sharedFolderCount;

  return (
    // z-10: the notifications panel pops out of this sidebar over the content
    // area. Without an explicit order on the aside, a content row that happens
    // to sit under the panel can win the paint order and swallow its clicks.
    <aside
      style={{ width }}
      className="oa-fade sticky top-0 z-10 flex h-dvh shrink-0 flex-col border-r border-line-2/70 bg-sidebar"
    >
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize sidebar"
        aria-valuenow={width}
        aria-valuemin={SIDEBAR_WIDTH_MIN}
        aria-valuemax={SIDEBAR_WIDTH_MAX}
        title="Drag to resize · Double-click to reset"
        onPointerDown={startResize}
        onDoubleClick={() => {
          setWidth(SIDEBAR_WIDTH_DEFAULT);
          try {
            localStorage.setItem(SIDEBAR_WIDTH_KEY, String(SIDEBAR_WIDTH_DEFAULT));
          } catch {
            // Private browsing refuses storage.
          }
        }}
        className={[
          'absolute inset-y-0 -right-[3px] z-20 w-[6px] cursor-col-resize select-none after:absolute after:inset-y-0 after:left-[2.5px] after:w-[1.5px] after:transition-colors',
          resizing ? 'after:bg-accent' : 'hover:after:bg-ink-3/40',
        ].join(' ')}
      />
      <div className="flex shrink-0 items-center gap-1 px-3 pb-2 pt-3">
        <Link
          to="/"
          className="flex min-w-0 flex-1 items-center gap-2.5 rounded-[--radius-sm] px-1 py-1 transition-colors hover:bg-sidebar-hover"
        >
          <span
            aria-hidden="true"
            className="grid size-8 shrink-0 place-items-center rounded-[7px] bg-workspace text-[14px] font-semibold text-white"
          >
            O
          </span>
          <span className="min-w-0">
            <span className="block truncate text-[14.5px] font-semibold leading-tight tracking-[-0.01em] text-ink">
              Open Artifact
            </span>
            <span className="block truncate text-[10.5px] font-medium uppercase leading-tight tracking-[0.08em] text-ink-2">
              {user.displayName ?? user.email.split('@')[0]}
            </span>
          </span>
        </Link>
        <NotificationsIconButton
          unread={unread}
          open={bellOpen}
          onToggle={() => setBellOpen((wasOpen) => !wasOpen)}
        />
        <button
          type="button"
          onClick={onToggle}
          aria-label="Hide sidebar"
          aria-expanded
          className="grid size-7 shrink-0 place-items-center rounded-[--radius-sm] text-ink-3 transition-colors hover:bg-sidebar-hover hover:text-ink"
        >
          <PanelIcon />
        </button>
      </div>
      {bellOpen && (
        <NotificationsPanel
          anchorClass="top-12 left-[calc(100%+8px)]"
          onCountChanged={setUnread}
          onClose={() => setBellOpen(false)}
          onOpenArtifact={openNotificationArtifact}
        />
      )}
      <WorkspaceSwitcher />

      <nav aria-label="Workspace" className="oa-scroll flex-1 overflow-y-auto px-2.5 pb-3">
        <div className="flex flex-col gap-px">
          <NavRow to="/" icon="home" label="Home" active={path === '/' || path === '/login'} />
          <button
            type="button"
            onClick={openSearch}
            className="flex items-center gap-2.5 rounded-[--radius-sm] px-2.5 py-[6px] text-left text-[14px] text-ink-2 transition-colors hover:bg-sidebar-hover hover:text-ink"
          >
            <span aria-hidden="true" className="w-[15px] text-center text-[14px] text-ink-3">⌕</span>
            <span className="flex-1">Search</span>
            <kbd className="rounded border border-line px-1 text-[10.5px] text-ink-3">⌘K</kbd>
          </button>
          <UnfiledNavRow
            count={mine.length}
            active={path === '/unfiled'}
            onDropPdfFiles={(files) => void uploadPdf.uploadFiles(files)}
          />
          <NewMenuButton
            busyLabel={
              newDoc.busy
                ? 'Making a doc…'
                : newDashboard.busy
                  ? 'Making a dashboard…'
                  : newSheet.busy
                    ? 'Making a spreadsheet…'
                    : uploadPdf.busy
                      ? 'Uploading PDF…'
                      : null
            }
            onNewDoc={() => void newDoc.create()}
            onNewDashboard={() => void newDashboard.create()}
            onNewDeck={() => requestNewDeck()}
            onNewSheet={() => void newSheet.create()}
            onUploadPdf={() => uploadPdf.pickAndUpload()}
            onImport={() => requestNewDoc({ folderId: null, onCreated: noop, mode: 'import' })}
          />
        </div>
        {(newDoc.error ?? newDashboard.error ?? newSheet.error ?? uploadPdf.error) && (
          <p role="alert" className="mx-1 mt-1 rounded-[--radius-sm] bg-danger-wash px-2 py-1.5 text-[12px] text-danger">
            {newDoc.error ?? newDashboard.error ?? newSheet.error ?? uploadPdf.error}
          </p>
        )}

        {/* An obvious way in for somebody who has not connected an assistant yet
            — usually a person a document was shared with. Gone the moment they
            connect one. */}
        {notConnected && <PublishHighlight />}

        {starred.length > 0 && (
          <Section title="Starred" count={starred.length} loading={false}>
            {starred.map(({ artifact, subtitle }) => row(artifact, { subtitle }))}
          </Section>
        )}

        <TeamspacesSection
          refreshKey={String(refreshVersion)}
          onChanged={notifyArtifactsChanged}
          renderArtifact={(artifact, depth) => row(artifact, { depth, inTeamspace: true })}
        />

        <FoldersSection
          title="My Folders"
          onNewDoc={(folderId) => void newDoc.create(folderId)}
          onNewDashboard={(folderId) => void newDashboard.create(folderId)}
          onNewDeck={(folderId) => requestNewDeck(folderId)}
          onUploadPdf={(folderId) => uploadPdf.pickAndUpload({ folderId })}
          onDropPdfFiles={(files, folderId) => void uploadPdf.uploadFiles(files, { folderId })}
          renderArtifact={(artifactId, depth) => {
            const entry = known.get(artifactId);
            return entry ? row(entry.artifact, { subtitle: entry.subtitle, depth }) : null;
          }}
        />

        <Section title="Shared with me" count={totalSharedCount} loading={data.loading} unfileOnDrop>
          {sharedFolders && (
            <SharedFoldersSection
              embedded
              listing={sharedFolders}
              renderArtifact={(artifact, depth) => row(artifact, { depth })}
            />
          )}
          {shared.map((artifact) => row(artifact, { subtitle: artifact.ownerName ?? artifact.ownerEmail ?? undefined }))}
          {!data.loading && totalSharedCount === 0 && <Nothing>Nothing yet</Nothing>}
        </Section>
      </nav>

      <AccountRow />
      <DeleteArtifactDialog
        artifact={deleting}
        onClose={() => setDeleting(null)}
        onDeleted={(removed) => {
          setDeleting(null);
          notifyArtifactsChanged();
          if (path === `/a/${removed.slug}`) navigate('/');
        }}
      />
    </aside>
  );
}

function noop(): void {}

function NewMenuButton({
  compact = false,
  busyLabel,
  onNewDoc,
  onNewDashboard,
  onNewDeck,
  onNewSheet,
  onUploadPdf,
  onImport,
}: {
  compact?: boolean;
  busyLabel: string | null;
  onNewDoc: () => void;
  onNewDashboard: () => void;
  onNewDeck: () => void;
  onNewSheet: () => void;
  onUploadPdf?: () => void;
  onImport: () => void;
}) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const busy = busyLabel !== null;

  const choose = (action: () => void) => () => {
    setOpen(false);
    action();
  };

  return (
    <>
      {compact ? (
        <button
          ref={button}
          type="button"
          onClick={() => setOpen((was) => !was)}
          disabled={busy}
          aria-label="New"
          title="New"
          aria-haspopup="menu"
          aria-expanded={open}
          className={[
            'grid size-7 place-items-center rounded-[--radius-sm] transition-colors disabled:opacity-60',
            open ? 'bg-sidebar-active text-ink' : 'text-ink-3 hover:bg-sidebar-hover hover:text-ink',
          ].join(' ')}
        >
          <Glyph name="plus" size={14} />
        </button>
      ) : (
        <button
          ref={button}
          type="button"
          onClick={() => setOpen((was) => !was)}
          disabled={busy}
          aria-haspopup="menu"
          aria-expanded={open}
          className={[
            'flex items-center gap-2.5 rounded-[--radius-sm] px-2.5 py-[6px] text-left text-[14px] transition-colors disabled:opacity-60',
            open ? 'bg-sidebar-active font-medium text-ink' : 'text-ink-2 hover:bg-sidebar-hover hover:text-ink',
          ].join(' ')}
        >
          <Glyph name="plus" size={15} className="text-ink-3" />
          <span className="flex-1">{busyLabel ?? 'New'}</span>
          <Glyph
            name="chevron"
            size={11}
            className={['text-ink-3 transition-transform duration-150', open ? 'rotate-90' : ''].join(' ')}
          />
        </button>
      )}
      <Popover anchor={button.current} open={open} onClose={() => setOpen(false)} label="New" width={204}>
        <MenuItem icon="doc" disabled={busy} onSelect={choose(onNewDoc)}>
          New doc
        </MenuItem>
        <MenuItem iconNode={<DashboardGlyph />} disabled={busy} onSelect={choose(onNewDashboard)}>
          New dashboard
        </MenuItem>
        <MenuItem iconNode={<DeckGlyph />} disabled={busy} onSelect={choose(onNewDeck)}>
          New deck
        </MenuItem>
        <MenuItem iconNode={<SheetGlyph />} disabled={busy} onSelect={choose(onNewSheet)}>
          New spreadsheet
        </MenuItem>
        {onUploadPdf && (
          <MenuItem iconNode={<PdfGlyph />} disabled={busy} onSelect={choose(onUploadPdf)}>
            Upload PDF
          </MenuItem>
        )}
        <MenuSeparator />
        <MenuItem iconNode={<ImportGlyph />} disabled={busy} onSelect={choose(onImport)}>
          Import
        </MenuItem>
      </Popover>
    </>
  );
}

function ImportGlyph() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="shrink-0 opacity-80">
      <path d="M8 2.5v8M4.75 7.25 8 10.5l3.25-3.25M2.5 10.5v1.75c0 .69.56 1.25 1.25 1.25h8.5c.69 0 1.25-.56 1.25-1.25V10.5" />
    </svg>
  );
}

function SheetGlyph() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="shrink-0 opacity-80">
      <rect x="2" y="2.5" width="12" height="11" rx="1.75" />
      <path d="M2 6h12M2 9.5h12M6.5 6v7.5" />
    </svg>
  );
}

function PdfGlyph() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="shrink-0 opacity-80">
      <path d="M4 2h5.5L13 5.5V13a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1Z" />
      <path d="M9.5 2v3.5H13" />
    </svg>
  );
}

function UnfiledNavRow({
  count,
  active,
  onDropPdfFiles,
}: {
  count: number;
  active: boolean;
  onDropPdfFiles?: (files: File[]) => void;
}) {
  const folders = useFolders();
  const [dropping, setDropping] = useState(false);

  return (
    <div
      onDragOver={(event) => {
        if (!isArtifactDrag(event) && !(onDropPdfFiles && isExternalFileDrag(event))) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = isExternalFileDrag(event) ? 'copy' : 'move';
        setDropping(true);
      }}
      onDragLeave={() => setDropping(false)}
      onDrop={(event) => {
        setDropping(false);
        if (onDropPdfFiles && isExternalFileDrag(event)) {
          event.preventDefault();
          const files = Array.from(event.dataTransfer.files ?? []);
          if (files.length > 0) onDropPdfFiles(files);
          return;
        }
        const artifactId = event.dataTransfer.getData(ARTIFACT_DRAG);
        if (artifactId) folders.fileArtifact(artifactId, null);
      }}
    >
      <Link
        to="/unfiled"
        className={[
          'flex items-center gap-2.5 rounded-[--radius-sm] px-2.5 py-[6px] text-[14px] transition-colors',
          dropping
            ? 'bg-accent-wash text-ink outline outline-[1.5px] outline-accent'
            : active
              ? 'bg-sidebar-active font-medium text-ink'
              : 'text-ink-2 hover:bg-sidebar-hover hover:text-ink',
        ].join(' ')}
      >
        <svg
          width="15"
          height="15"
          viewBox="0 0 16 16"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.35"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
          className={active ? 'shrink-0 text-ink' : 'shrink-0 text-ink-3'}
        >
          <path d="M2.25 9.25h3.2l1.1 1.75h2.9l1.1-1.75h3.2" />
          <path d="M3.3 3.25h9.4l1.05 6v3.25a1 1 0 0 1-1 1H3.25a1 1 0 0 1-1-1V9.25l1.05-6Z" />
        </svg>
        <span className="flex-1">Unfiled</span>
        {count > 0 && (
          <span className="text-[11px] tabular-nums text-ink-3">{count}</span>
        )}
      </Link>
    </div>
  );
}

function NavRow({
  to,
  icon,
  label,
  active,
}: {
  to: string;
  icon: React.ComponentProps<typeof Glyph>['name'];
  label: string;
  active: boolean;
}) {
  return (
    <Link
      to={to}
      className={[
        'flex items-center gap-2.5 rounded-[--radius-sm] px-2.5 py-[6px] text-[14px] transition-colors',
        active ? 'bg-sidebar-active font-medium text-ink' : 'text-ink-2 hover:bg-sidebar-hover hover:text-ink',
      ].join(' ')}
    >
      <Glyph name={icon} size={15} className={active ? 'text-ink' : 'text-ink-3'} />
      {label}
    </Link>
  );
}

function Section({
  title,
  count,
  loading,
  unfileOnDrop = false,
  children,
}: {
  title: string;
  count: number;
  loading: boolean;
  /** Dropping a filed artifact here takes it out of its folder. */
  unfileOnDrop?: boolean;
  children: React.ReactNode;
}) {
  const folders = useFolders();
  const [dropping, setDropping] = useState(false);

  return (
    <section
      className={['mt-4 rounded-[--radius-sm]', dropping ? 'bg-accent-wash outline outline-[1.5px] outline-accent' : ''].join(' ')}
      onDragOver={(event) => {
        if (!unfileOnDrop || !isArtifactDrag(event)) return;
        event.preventDefault();
        setDropping(true);
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropping(false);
      }}
      onDrop={(event) => {
        setDropping(false);
        const artifactId = event.dataTransfer.getData(ARTIFACT_DRAG);
        if (unfileOnDrop && artifactId) folders.fileArtifact(artifactId, null);
      }}
    >
      <div className="flex items-center gap-1.5 px-2.5 py-1">
        <h2 className="text-[11px] font-semibold uppercase tracking-[0.09em] text-ink-3">{title}</h2>
        {loading ? (
          <Spinner className="text-ink-3" />
        ) : (
          count > 0 && <span className="text-[11px] tabular-nums text-ink-3">{count}</span>
        )}
      </div>
      <div className="flex flex-col gap-px">{children}</div>
    </section>
  );
}

function ArtifactLink({
  artifact,
  subtitle,
  depth,
  active,
  starred = false,
  shared = false,
  onToggleStar,
  onDelete,
}: {
  artifact: ArtifactSummary;
  subtitle?: string;
  depth: number;
  active: boolean;
  starred?: boolean;
  shared?: boolean;
  onToggleStar?: () => void;
  onDelete?: () => void;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [moving, setMoving] = useState(false);
  const menuButton = useRef<HTMLButtonElement>(null);
  const folders = useFolders();
  const filed = folders.folderOf(artifact.id) !== null;

  return (
    <div
      draggable
      onDragStart={(event) => startArtifactDrag(event, artifact.id, artifact.title)}
      className={[
        'group relative flex items-center rounded-[--radius-sm] transition-colors',
        active ? 'bg-sidebar-active text-ink' : 'text-ink-2 hover:bg-sidebar-hover hover:text-ink',
      ].join(' ')}
    >
      <Link
        to={`/a/${artifact.slug}`}
        title={artifact.title}
        className="flex min-w-0 flex-1 items-center gap-1.5 py-[5px] pr-2"
      >
        {/* Inside a folder, align cleanly under the parent folder's guide line. */}
        <span style={{ width: depth === 0 ? 8 : 8 + depth * 10 }} className="shrink-0" aria-hidden="true" />
        <TypeIcon type={artifact.type} />
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-1.5">
            <span className={['truncate text-[13.5px] leading-[1.35]', active ? 'font-medium' : ''].join(' ')}>
              {artifact.title}
            </span>
            {shared && (
              <span
                title={artifact.isPublic === 1 ? 'Public link' : 'Shared'}
                className="shrink-0 text-ink-3"
              >
                <Glyph name="share" size={11} />
                <span className="sr-only">(shared)</span>
              </span>
            )}
          </span>
          {subtitle && <span className="block truncate text-[11px] text-ink-3">{subtitle}</span>}
        </span>
      </Link>
      <span
        className={[
          'absolute right-1 top-1/2 -translate-y-1/2 items-center gap-0.5 rounded-[--radius-xs] pl-1.5 pr-0.5',
          active ? 'bg-sidebar-active' : 'bg-sidebar-hover',
          menuOpen || moving ? 'flex' : 'hidden group-hover:flex group-focus-within:flex',
        ].join(' ')}
      >
        {onToggleStar && <StarToggle starred={starred} onToggle={onToggleStar} />}
        <button
          ref={menuButton}
          type="button"
          aria-label={`Options for ${artifact.title}`}
          aria-haspopup="menu"
          aria-expanded={menuOpen || moving}
          onClick={() => setMenuOpen((wasOpen) => !wasOpen)}
          className="grid size-5 place-items-center rounded-[--radius-xs] text-ink-3 hover:bg-sidebar-active hover:text-ink"
        >
          <Glyph name="dots" size={13} />
        </button>
      </span>

      <Popover anchor={menuButton.current} open={menuOpen} onClose={() => setMenuOpen(false)} label={`Options for ${artifact.title}`} width={210}>
        <MenuItem
          icon="move"
          onSelect={() => {
            setMenuOpen(false);
            setMoving(true);
          }}
        >
          Move to…
        </MenuItem>
        {filed && (
          <MenuItem
            icon="out"
            onSelect={() => {
              setMenuOpen(false);
              folders.fileArtifact(artifact.id, null);
            }}
          >
            Remove from folder
          </MenuItem>
        )}
        {onToggleStar && (
          <MenuItem
            icon="star"
            onSelect={() => {
              setMenuOpen(false);
              onToggleStar();
            }}
          >
            {starred ? 'Remove star' : 'Star'}
          </MenuItem>
        )}
        {onDelete && (
          <>
            <MenuSeparator />
            <MenuItem
              icon="trash"
              tone="danger"
              onSelect={() => {
                setMenuOpen(false);
                onDelete();
              }}
            >
              Delete
            </MenuItem>
          </>
        )}
      </Popover>
      <MoveToPopover
        anchor={menuButton.current}
        open={moving}
        onClose={() => setMoving(false)}
        artifactId={artifact.id}
        artifactTitle={artifact.title}
      />
    </div>
  );
}

function DeleteArtifactDialog({
  artifact,
  onClose,
  onDeleted,
}: {
  artifact: ArtifactSummary | null;
  onClose: () => void;
  onDeleted: (artifact: ArtifactSummary) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const last = useRef<ArtifactSummary | null>(null);
  if (artifact) last.current = artifact;
  const shown = artifact ?? last.current;

  async function confirm() {
    if (!artifact) return;
    setBusy(true);
    setError(null);
    try {
      await endpoints.deleteArtifact(artifact.id);
      onDeleted(artifact);
    } catch {
      setError('Could not delete this document. Try again.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      open={artifact !== null}
      onClose={() => {
        if (!busy) {
          setError(null);
          onClose();
        }
      }}
      title={shown ? `Delete “${shown.title}”?` : 'Delete this document?'}
      description="This document and its history will be permanently deleted, and anyone with the link will no longer be able to open it."
      footer={
        <>
          <Button size="sm" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button size="sm" tone="danger" busy={busy} onClick={() => void confirm()}>
            Delete
          </Button>
        </>
      }
    >
      {error && <p role="alert" className="text-[12.5px] text-danger">{error}</p>}
    </Dialog>
  );
}

/**
 * The star on a sidebar row. A set star is always shown; an unset one appears
 * on hover, so a row stays quiet until you reach for it.
 */
function StarToggle({ starred, onToggle }: { starred: boolean; onToggle: () => void }) {
  return (
    <button
      type="button"
      aria-label={starred ? 'Remove star' : 'Star this'}
      aria-pressed={starred}
      onClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
        onToggle();
      }}
      className={[
        'grid size-5 shrink-0 place-items-center rounded-[--radius-xs] transition',
        starred
          ? 'opacity-100'
          : 'text-ink-3 opacity-0 hover:text-ink focus-visible:opacity-100 group-hover:opacity-100',
      ].join(' ')}
      style={starred ? { color: '#f5a524' } : undefined}
    >
      <StarIcon filled={starred} />
    </button>
  );
}

function StarIcon({ filled }: { filled: boolean }) {
  return (
    <svg
      width="13"
      height="13"
      viewBox="0 0 16 16"
      fill={filled ? 'currentColor' : 'none'}
      aria-hidden="true"
    >
      <path
        d="M8 1.8l1.76 3.57 3.94.57-2.85 2.78.67 3.92L8 10.79l-3.52 1.85.67-3.92L2.3 5.94l3.94-.57L8 1.8Z"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function Nothing({ children }: { children: React.ReactNode }) {
  return <p className="px-1.5 py-1 text-[12px] text-ink-3">{children}</p>;
}

/** The catch-the-eye "get started" card at the top of the sidebar. */
function PublishHighlight() {
  return (
    <Link
      to="/"
      className="oa-rise mx-0.5 mb-2 mt-1 flex items-start gap-2 rounded-[--radius] bg-accent-wash px-2.5 py-2 text-accent transition-opacity hover:opacity-85"
    >
      <SparkIcon />
      <span className="min-w-0 flex-1">
        <span className="block text-[12px] font-semibold text-ink">Publish your own</span>
        <span className="block text-[11px] leading-snug text-ink-2">
          Set up your assistant in a minute →
        </span>
      </span>
    </Link>
  );
}

function SparkIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true" className="mt-[3px] shrink-0">
      <path
        d="M8 1.3l1.5 4 4 1.5-4 1.5L8 12.3 6.5 8.3l-4-1.5 4-1.5z"
        fill="currentColor"
      />
    </svg>
  );
}

function AccountRow() {
  const { user, signOut } = useAccount();
  const { navigate, path } = useRouter();
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  // The settings menu closes when you click away from it or press Escape, the
  // way a menu is expected to. Bound only while it is open.
  useEffect(() => {
    if (!menuOpen) return;

    const onPointerDown = (event: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) setMenuOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMenuOpen(false);
    };

    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [menuOpen]);

  return (
    <div className="relative shrink-0 border-t border-line-2 px-2.5 py-2">
      <div className="flex items-center gap-1">
        <button
          type="button"
          onClick={() => navigate('/settings/sessions')}
          className={[
            'flex min-w-0 flex-1 items-center gap-2 rounded-[--radius-sm] px-1.5 py-1.5 text-left transition-colors',
            path.startsWith('/settings') ? 'bg-sidebar-active' : 'hover:bg-sidebar-hover',
          ].join(' ')}
        >
          <Avatar email={user.email} />
          <span className="min-w-0 flex-1 truncate text-[13.5px] text-ink">
            {user.displayName ?? user.email}
          </span>
        </button>

        <div className="relative shrink-0" ref={menuRef}>
          <button
            type="button"
            onClick={() => setMenuOpen((open) => !open)}
            aria-label="Account menu"
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            className={[
              'grid size-7 place-items-center rounded-[--radius-sm] transition-colors',
              menuOpen ? 'bg-sidebar-active text-ink' : 'text-ink-3 hover:bg-sidebar-hover hover:text-ink',
            ].join(' ')}
          >
            <GearIcon />
          </button>

          {menuOpen && (
            <div
              role="menu"
              className="oa-pop absolute bottom-[calc(100%+6px)] right-0 z-20 w-44 overflow-hidden rounded-[--radius] border border-line bg-surface py-1 shadow-[--shadow-pop]"
            >
              {/* Not a menu item: it is a setting you change in place. Pressing
                  one of the three should not also close what you are standing
                  in, so this row is left out of the menu's own semantics. */}
              <div className="flex items-center justify-between gap-2 px-2.5 py-1.5">
                <span className="text-[12.5px] text-ink-2">Theme</span>
                <ThemeControl />
              </div>
              <div className="my-1 border-t border-line-2" />

              <button
                role="menuitem"
                type="button"
                onClick={() => {
                  setMenuOpen(false);
                  navigate('/settings/brands');
                }}
                className="flex w-full items-center gap-2 px-2.5 py-1.5 text-left text-[12.5px] text-ink-2 transition-colors hover:bg-sunken hover:text-ink"
              >
                <BrandIcon />
                Brands
              </button>
              <a
                role="menuitem"
                href="mailto:hello@open-artifact.com?subject=Open%20Artifact"
                onClick={() => setMenuOpen(false)}
                className="flex items-center gap-2 px-2.5 py-1.5 text-[12.5px] text-ink-2 transition-colors hover:bg-sunken hover:text-ink"
              >
                <MailIcon />
                Support
              </a>
              <button
                role="menuitem"
                type="button"
                onClick={() => {
                  setMenuOpen(false);
                  void signOut();
                }}
                className="flex w-full items-center gap-2 px-2.5 py-1.5 text-left text-[12.5px] text-ink-2 transition-colors hover:bg-sunken hover:text-ink"
              >
                <SignOutIcon />
                Sign out
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function GearIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <circle cx="8" cy="8" r="2.1" stroke="currentColor" strokeWidth="1.3" />
      <path
        d="M8 1.5v1.4M8 13.1v1.4M14.5 8h-1.4M2.9 8H1.5M12.6 3.4l-1 1M4.4 11.6l-1 1M12.6 12.6l-1-1M4.4 4.4l-1-1"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinecap="round"
      />
    </svg>
  );
}

function BrandIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <rect x="2.25" y="1.75" width="11.5" height="12.5" rx="1.5" stroke="currentColor" strokeWidth="1.25" />
      <path d="M2.25 4.75h11.5" stroke="currentColor" strokeWidth="1.25" />
      <path d="M5 7.75h6M5 10.25h4" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" />
    </svg>
  );
}

function MailIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <rect x="1.75" y="3.25" width="12.5" height="9.5" rx="1.75" stroke="currentColor" strokeWidth="1.25" />
      <path d="M2.4 4.6L8 8.6l5.6-4" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" />
    </svg>
  );
}

function SignOutIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M6.25 2.75H3.75A1.25 1.25 0 0 0 2.5 4v8a1.25 1.25 0 0 0 1.25 1.25h2.5"
        stroke="currentColor"
        strokeWidth="1.25"
        strokeLinecap="round"
      />
      <path d="M9.5 5.5L12.5 8l-3 2.5M12.25 8H6" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/**
 * Initials on a colour derived from the address, so the same person is the same
 * colour on every machine without anybody uploading a picture.
 */
export function Avatar({ email, size = 20 }: { email: string; size?: number }) {
  let hash = 0;
  for (const character of email) hash = (hash * 31 + character.charCodeAt(0)) % 360;

  return (
    <span
      aria-hidden="true"
      className="grid shrink-0 place-items-center rounded-full font-semibold text-white"
      style={{
        width: size,
        height: size,
        fontSize: size * 0.42,
        background: `oklch(58% 0.12 ${hash})`,
      }}
    >
      {email.slice(0, 1).toUpperCase()}
    </span>
  );
}

function TypeIcon({ type }: { type: ArtifactType }) {
  return (
    <span
      aria-hidden="true"
      className="grid size-[17px] shrink-0 place-items-center rounded-[4px] border border-line bg-surface text-[8px] font-bold uppercase tracking-tight text-ink-2"
    >
      {TYPE_LETTER[type]}
    </span>
  );
}

function PanelIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <rect x="1.75" y="2.75" width="12.5" height="10.5" rx="2" stroke="currentColor" strokeWidth="1.3" />
      <path d="M6.25 2.75v10.5" stroke="currentColor" strokeWidth="1.3" />
    </svg>
  );
}

/** A small grid of tiles: the dashboard type. */
function DashboardGlyph() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true" className="shrink-0 opacity-80">
      <rect x="2" y="2" width="5" height="5" rx="1" />
      <rect x="9" y="2" width="5" height="3" rx="1" />
      <rect x="9" y="7" width="5" height="7" rx="1" />
      <rect x="2" y="9" width="5" height="5" rx="1" />
    </svg>
  );
}

/** A slide on its stand: the deck type. */
function DeckGlyph() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" aria-hidden="true" className="shrink-0 opacity-80">
      <rect x="1.75" y="2.5" width="12.5" height="8" rx="1" />
      <path d="M8 10.5v3M5.5 13.5h5" />
    </svg>
  );
}
