/**
 * Clickable Folder & Teamspace Index view.
 *
 * Clicking a folder or Teamspace name in the sidebar opens this full-width
 * view with breadcrumbs, subfolder navigation, live filtering, full untruncated
 * document titles, relative timestamps, and quick create/move/delete actions.
 */

import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ApiError,
  endpoints,
  type ArtifactSummary,
  type FolderView as PersonalFolderView,
  type SharedArtifact,
  type SharedFolderListing,
  type TeamspaceArtifactView,
  type TeamspaceFolderView,
  type TeamspaceListing,
  type TeamspaceView,
} from '../api.js';
import { ArtifactTypeIcon } from '../components/ArtifactTypeIcon.js';
import { Link, useRouter } from '../router.jsx';
import { useAccount } from '../App.jsx';
import { useStars } from '../stars.jsx';
import { Button, Dialog, EmptyState, RelativeTime, TextInput } from '../components/primitives.js';
import { useFolders } from '../components/folders/FoldersProvider.js';
import { MoveToPopover } from '../components/folders/MoveTo.js';
import { MenuItem, MenuSeparator, Popover } from '../components/folders/Menu.js';
import { FolderGlyph, Glyph } from '../components/folders/icons.js';
import { FolderShareDialog } from '../components/folders/FolderShareDialog.js';
import { useNewDoc } from '../components/folders/new-doc.js';
import { useNewDashboard } from '../components/folders/new-dashboard.js';
import { useNewSheet } from '../components/folders/new-sheet.js';
import { useUploadPdf } from '../components/folders/new-pdf.js';

export type FolderTarget =
  | { kind: 'personal'; folderId: string }
  | { kind: 'teamspace'; teamspaceId: string; folderId: string | null };

interface Breadcrumb {
  label: string;
  to: string | null;
}

interface SubfolderCardItem {
  id: string;
  name: string;
  to: string;
  count: number;
  icon: PersonalFolderView['icon'];
  color: PersonalFolderView['color'];
}

function teamspaceArtifactToSummary(a: TeamspaceArtifactView): ArtifactSummary {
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

export function FolderViewPage({
  target,
  mine,
  shared,
  loading,
  onRefresh,
}: {
  target: FolderTarget;
  mine: ArtifactSummary[];
  shared: SharedArtifact[];
  loading: boolean;
  onRefresh: () => void;
}) {
  const { user } = useAccount();
  const { navigate } = useRouter();
  const folders = useFolders();
  const stars = useStars();

  const notifyAll = useCallback(() => {
    onRefresh();
    window.dispatchEvent(new CustomEvent('oa:artifacts-changed'));
  }, [onRefresh]);

  const newDoc = useNewDoc(notifyAll);
  const newDashboard = useNewDashboard(notifyAll);
  const newSheet = useNewSheet(notifyAll);
  const uploadPdf = useUploadPdf(notifyAll);

  const [tsListing, setTsListing] = useState<TeamspaceListing | null>(null);
  const [tsLoading, setTsLoading] = useState(true);
  const [sharedListing, setSharedListing] = useState<SharedFolderListing | null>(null);
  const [sharedLoading, setSharedLoading] = useState(target.kind === 'personal');
  const [tsCreateBusy, setTsCreateBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [shareOpen, setShareOpen] = useState(false);

  const [query, setQuery] = useState('');
  const [newMenuOpen, setNewMenuOpen] = useState(false);
  const newMenuButton = useRef<HTMLButtonElement>(null);

  const [creatingSubfolder, setCreatingSubfolder] = useState(false);
  const [subfolderName, setSubfolderName] = useState('');
  const [subfolderBusy, setSubfolderBusy] = useState(false);
  const [subfolderError, setSubfolderError] = useState<string | null>(null);

  const [deleting, setDeleting] = useState<ArtifactSummary | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const lastDeleting = useRef<ArtifactSummary | null>(null);
  if (deleting) lastDeleting.current = deleting;
  const shownDeleting = deleting ?? lastDeleting.current;

  // Reset filter query when navigating between folders.
  const targetKey =
    target.kind === 'personal'
      ? `p:${target.folderId}`
      : `ts:${target.teamspaceId}:${target.folderId ?? 'root'}`;
  useEffect(() => {
    setQuery('');
    setActionError(null);
  }, [targetKey]);

  const loadTeamspaces = useCallback(() => {
    setTsLoading((prev) => prev || tsListing === null);
    endpoints
      .teamspaces()
      .then((res) => setTsListing(res))
      .catch(() => undefined)
      .finally(() => setTsLoading(false));
  }, [tsListing === null]);

  const loadSharedFolders = useCallback(() => {
    if (target.kind !== 'personal') return;
    setSharedLoading((prev) => prev || sharedListing === null);
    endpoints
      .sharedFolders()
      .then((res) => setSharedListing(res))
      .catch(() => undefined)
      .finally(() => setSharedLoading(false));
  }, [target.kind, sharedListing === null]);

  useEffect(() => {
    loadTeamspaces();
    loadSharedFolders();
    const onChanged = () => {
      loadTeamspaces();
      loadSharedFolders();
    };
    window.addEventListener('oa:artifacts-changed', onChanged);
    return () => window.removeEventListener('oa:artifacts-changed', onChanged);
  }, [targetKey, loadTeamspaces, loadSharedFolders]);

  const knownPersonal = useMemo(() => {
    const map = new Map<string, ArtifactSummary>();
    for (const a of mine) map.set(a.id, a);
    for (const a of shared) {
      if (!map.has(a.id)) map.set(a.id, a);
    }
    return map;
  }, [mine, shared]);

  // Resolve folder metadata, breadcrumbs, subfolders, and artifacts.
  const resolved = useMemo<{
    found: boolean;
    stillLoading: boolean;
    title: string;
    canEdit: boolean;
    shareable: { folder: { id: string; name: string }; teamspaceId?: string } | null;
    breadcrumbs: Breadcrumb[];
    subfolders: SubfolderCardItem[];
    artifacts: ArtifactSummary[];
    teamspace: TeamspaceView | null;
    personalFolder: PersonalFolderView | null;
    sharedByLabel: string | null;
  }>(() => {
    const resolveTeamspace = (teamspaceId: string, folderId: string | null) => {
      if (!tsListing) {
        return {
          found: false,
          stillLoading: tsLoading,
          title: 'Teamspace',
          canEdit: false,
          shareable: null,
          breadcrumbs: [],
          subfolders: [],
          artifacts: [],
          teamspace: null,
          personalFolder: null,
          sharedByLabel: null,
        };
      }

      const ts = tsListing.teamspaces.find((t) => t.id === teamspaceId) ?? null;
      if (!ts) {
        return {
          found: false,
          stillLoading: false,
          title: 'Teamspace',
          canEdit: false,
          shareable: null,
          breadcrumbs: [],
          subfolders: [],
          artifacts: [],
          teamspace: null,
          personalFolder: null,
          sharedByLabel: null,
        };
      }

      const tsFolders = tsListing.folders.filter((f) => f.teamspaceId === ts.id);
      const byId = new Map(tsFolders.map((f) => [f.id, f]));
      const currentFolder = folderId ? byId.get(folderId) ?? null : null;
      if (folderId && !currentFolder) {
        return {
          found: false,
          stillLoading: false,
          title: 'Folder',
          canEdit: false,
          shareable: null,
          breadcrumbs: [{ label: ts.name, to: `/teamspace/${ts.id}` }],
          subfolders: [],
          artifacts: [],
          teamspace: ts,
          personalFolder: null,
          sharedByLabel: null,
        };
      }

      const breadcrumbs: Breadcrumb[] = [
        { label: ts.name, to: currentFolder ? `/teamspace/${ts.id}` : null },
      ];
      if (currentFolder) {
        const chain: TeamspaceFolderView[] = [];
        const seen = new Set<string>();
        let cursor: TeamspaceFolderView | undefined = currentFolder;
        while (cursor && !seen.has(cursor.id)) {
          seen.add(cursor.id);
          chain.unshift(cursor);
          cursor = cursor.parentId ? byId.get(cursor.parentId) : undefined;
        }
        for (let i = 0; i < chain.length; i += 1) {
          const f = chain[i]!;
          breadcrumbs.push({
            label: f.name,
            to: i === chain.length - 1 ? null : `/teamspace/${ts.id}/folder/${f.id}`,
          });
        }
      }

      const countByFolder = new Map<string, number>();
      for (const a of tsListing.artifacts) {
        if (a.teamspaceId === ts.id && a.teamspaceFolderId) {
          countByFolder.set(a.teamspaceFolderId, (countByFolder.get(a.teamspaceFolderId) ?? 0) + 1);
        }
      }

      const parentId = currentFolder ? currentFolder.id : null;
      const childFolders = tsFolders
        .filter((f) => f.parentId === parentId)
        .slice()
        .sort((a, b) => a.position - b.position || a.name.localeCompare(b.name))
        .map<SubfolderCardItem>((f) => ({
          id: f.id,
          name: f.name,
          to: `/teamspace/${ts.id}/folder/${f.id}`,
          count: countByFolder.get(f.id) ?? 0,
          icon: 'folder',
          color: 'gray',
        }));

      const artifacts = tsListing.artifacts
        .filter((a) => a.teamspaceId === ts.id && (a.teamspaceFolderId ?? null) === parentId)
        .map(teamspaceArtifactToSummary)
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));

      const canEdit = ts.role === 'admin' || ts.role === 'editor';
      return {
        found: true,
        stillLoading: false,
        title: currentFolder ? currentFolder.name : ts.name,
        canEdit,
        shareable: canEdit && currentFolder ? { folder: currentFolder, teamspaceId: ts.id } : null,
        breadcrumbs,
        subfolders: childFolders,
        artifacts,
        teamspace: ts,
        personalFolder: null,
        sharedByLabel: null,
      };
    };

    if (target.kind === 'personal') {
      const byId = new Map(folders.listing.folders.map((f) => [f.id, f]));
      const current = byId.get(target.folderId) ?? null;
      if (current) {
        const chain: PersonalFolderView[] = [];
        const seen = new Set<string>();
        let cursor: PersonalFolderView | undefined = current;
        while (cursor && !seen.has(cursor.id)) {
          seen.add(cursor.id);
          chain.unshift(cursor);
          cursor = cursor.parentId ? byId.get(cursor.parentId) : undefined;
        }
        const breadcrumbs: Breadcrumb[] = [
          { label: 'My Folders', to: '/' },
          ...chain.map((f, idx) => ({
            label: f.name,
            to: idx === chain.length - 1 ? null : `/folder/${f.id}`,
          })),
        ];

        const childFolders = folders.listing.folders
          .filter((f) => f.parentId === current.id)
          .slice()
          .sort((a, b) => a.position - b.position || a.name.localeCompare(b.name))
          .map<SubfolderCardItem>((f) => ({
            id: f.id,
            name: f.name,
            to: `/folder/${f.id}`,
            count: folders.artifactIdsIn(f.id).length,
            icon: f.icon,
            color: f.color,
          }));

        const artifacts = folders
          .artifactIdsIn(current.id)
          .map((id) => knownPersonal.get(id))
          .filter((a): a is ArtifactSummary => Boolean(a))
          .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));

        return {
          found: true,
          stillLoading: false,
          title: current.name,
          canEdit: true,
          shareable: { folder: current },
          breadcrumbs,
          subfolders: childFolders,
          artifacts,
          teamspace: null,
          personalFolder: current,
          sharedByLabel: null,
        };
      }

      // Universal /folder/:id link fallback 1: check if this is a Teamspace folder the user belongs to.
      const tsFolder = tsListing?.folders.find((f) => f.id === target.folderId) ?? null;
      if (tsFolder) {
        return resolveTeamspace(tsFolder.teamspaceId, tsFolder.id);
      }

      // Universal /folder/:id link fallback 2: check folders shared with this user.
      const sharedById = new Map((sharedListing?.folders ?? []).map((f) => [f.id, f]));
      const sharedCurrent = sharedById.get(target.folderId) ?? null;
      if (sharedCurrent && sharedListing) {
        const chain: typeof sharedListing.folders = [];
        const seen = new Set<string>();
        let cursor: (typeof sharedListing.folders)[number] | undefined = sharedCurrent;
        while (cursor && !seen.has(cursor.id)) {
          seen.add(cursor.id);
          chain.unshift(cursor);
          cursor = cursor.parentId ? sharedById.get(cursor.parentId) : undefined;
        }
        const breadcrumbs: Breadcrumb[] = [
          { label: 'Shared with me', to: '/' },
          ...chain.map((f, idx) => ({
            label: f.name,
            to: idx === chain.length - 1 ? null : `/folder/${f.id}`,
          })),
        ];
        const artById = new Map(sharedListing.artifacts.map((a) => [a.id, a]));
        const countByFolder = new Map<string, number>();
        for (const item of sharedListing.items) {
          if (artById.has(item.artifactId)) {
            countByFolder.set(item.folderId, (countByFolder.get(item.folderId) ?? 0) + 1);
          }
        }
        const childFolders = sharedListing.folders
          .filter((f) => f.parentId === sharedCurrent.id)
          .slice()
          .sort((a, b) => a.position - b.position || a.name.localeCompare(b.name))
          .map<SubfolderCardItem>((f) => ({
            id: f.id,
            name: f.name,
            to: `/folder/${f.id}`,
            count: countByFolder.get(f.id) ?? 0,
            icon: f.icon,
            color: f.color,
          }));
        const artifacts = sharedListing.items
          .filter((item) => item.folderId === sharedCurrent.id)
          .map((item) => artById.get(item.artifactId))
          .filter((a): a is SharedArtifact => Boolean(a))
          .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));

        const owner = sharedCurrent.ownerName ?? sharedCurrent.ownerEmail ?? null;
        return {
          found: true,
          stillLoading: false,
          title: sharedCurrent.name,
          canEdit: false,
          shareable: null,
          breadcrumbs,
          subfolders: childFolders,
          artifacts,
          teamspace: null,
          personalFolder: null,
          sharedByLabel: owner ? `Shared by ${owner}` : 'Shared with you',
        };
      }

      return {
        found: false,
        stillLoading: loading || tsLoading || sharedLoading,
        title: 'Folder',
        canEdit: false,
        shareable: null,
        breadcrumbs: [{ label: 'My Folders', to: '/' }],
        subfolders: [],
        artifacts: [],
        teamspace: null,
        personalFolder: null,
        sharedByLabel: null,
      };
    }

    return resolveTeamspace(target.teamspaceId, target.folderId);
  }, [target, folders, knownPersonal, loading, tsListing, tsLoading, sharedListing, sharedLoading]);

  const trimmed = query.trim().toLowerCase();
  const visibleSubfolders = trimmed
    ? resolved.subfolders.filter((f) => f.name.toLowerCase().includes(trimmed))
    : resolved.subfolders;
  const visibleArtifacts = trimmed
    ? resolved.artifacts.filter((a) => a.title.toLowerCase().includes(trimmed))
    : resolved.artifacts;

  const createInTeamspace = async (type: 'doc' | 'dashboard') => {
    if (target.kind !== 'teamspace' || tsCreateBusy) return;
    setTsCreateBusy(true);
    setActionError(null);
    try {
      const created = await endpoints.createArtifactInTeamspace({
        type,
        content:
          type === 'doc'
            ? ''
            : JSON.stringify({ version: 1, title: 'Untitled dashboard', widgets: [], filters: [], sections: [] }),
        ...(type === 'doc' ? {} : { title: 'Untitled dashboard' }),
        teamspaceId: target.teamspaceId,
        teamspaceFolderId: target.folderId,
      });
      notifyAll();
      navigate(`/a/${created.slug}`);
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : 'Could not create artifact.');
    } finally {
      setTsCreateBusy(false);
    }
  };

  const handleCreateSubfolder = async (event: React.FormEvent) => {
    event.preventDefault();
    const name = subfolderName.trim();
    if (!name || subfolderBusy) return;
    setSubfolderBusy(true);
    setSubfolderError(null);
    try {
      if (target.kind === 'personal') {
        const created = await folders.createFolder({ name, parentId: target.folderId });
        if (!created) throw new Error('Could not create folder.');
      } else {
        await endpoints.createTeamspaceFolder(target.teamspaceId, {
          name,
          parentId: target.folderId,
        });
        loadTeamspaces();
      }
      setCreatingSubfolder(false);
      setSubfolderName('');
      notifyAll();
    } catch (err) {
      setSubfolderError(err instanceof ApiError ? err.message : 'Could not create subfolder.');
    } finally {
      setSubfolderBusy(false);
    }
  };

  async function confirmDelete() {
    if (!deleting) return;
    setDeleteBusy(true);
    setDeleteError(null);
    try {
      await endpoints.deleteArtifact(deleting.id);
      setDeleting(null);
      notifyAll();
    } catch {
      setDeleteError('Could not delete this document. Try again.');
    } finally {
      setDeleteBusy(false);
    }
  }

  const anyCreateBusy =
    newDoc.busy || newDashboard.busy || newSheet.busy || uploadPdf.busy || tsCreateBusy;

  if (resolved.stillLoading) {
    return (
      <div className="min-h-dvh">
        <header className="sticky top-0 z-[5] flex h-[60px] items-center gap-3 bg-canvas/95 px-6 backdrop-blur-sm" />
        <div className="mx-auto w-full max-w-[820px] space-y-2 px-6 pt-8">
          <div className="h-7 w-48 rounded-[--radius-sm] bg-sunken" />
          <div className="h-10 rounded-[--radius-sm] bg-sunken" />
          <div className="h-10 rounded-[--radius-sm] bg-sunken" />
        </div>
      </div>
    );
  }

  if (!resolved.found) {
    return (
      <div className="min-h-dvh">
        <header className="sticky top-0 z-[5] flex h-[60px] items-center gap-3 bg-canvas/95 px-6 backdrop-blur-sm">
          <Link to="/" className="text-[13px] text-ink-2 hover:text-ink">
            ← Home
          </Link>
        </header>
        <div className="mx-auto w-full max-w-[760px] px-6 pt-16">
          <EmptyState title="Folder not found">
            This folder may have been deleted or moved.
          </EmptyState>
        </div>
      </div>
    );
  }

  const totalCount = resolved.artifacts.length;
  const subCount = resolved.subfolders.length;

  return (
    <div className="min-h-dvh">
      <header className="sticky top-0 z-[5] flex h-[60px] items-center gap-3 border-b border-line-2/60 bg-canvas/95 px-6 backdrop-blur-sm">
        <nav aria-label="Breadcrumb" className="flex min-w-0 items-center gap-1.5 text-[13.5px]">
          {resolved.breadcrumbs.map((crumb, idx) => (
            <Fragment key={`${crumb.label}-${idx}`}>
              {idx > 0 && <span className="text-ink-3/70" aria-hidden="true">/</span>}
              {crumb.to ? (
                <Link
                  to={crumb.to}
                  className="truncate text-ink-2 transition-colors hover:text-ink"
                >
                  {crumb.label}
                </Link>
              ) : (
                <span className="truncate font-medium text-ink">{crumb.label}</span>
              )}
            </Fragment>
          ))}
          {totalCount > 0 && (
            <span className="ml-1 shrink-0 rounded-full bg-sunken px-2 py-0.5 text-[11px] font-medium tabular-nums text-ink-2 ring-1 ring-line">
              {totalCount}
            </span>
          )}
        </nav>

        <span className="flex-1" />

        {resolved.shareable && (
          <button
            type="button"
            onClick={() => setShareOpen(true)}
            className="inline-flex h-8 items-center gap-1.5 rounded-[--radius-sm] border border-line bg-surface px-3 text-[13px] font-medium text-ink transition-colors hover:bg-sunken"
          >
            <Glyph name="share" size={13} className="text-ink-2" />
            Share
          </button>
        )}

        {resolved.canEdit && (
          <>
            <button
              ref={newMenuButton}
              type="button"
              onClick={() => setNewMenuOpen((was) => !was)}
              disabled={anyCreateBusy}
              aria-haspopup="menu"
              aria-expanded={newMenuOpen}
              className="inline-flex h-8 items-center gap-1.5 rounded-[--radius-sm] bg-accent px-3 text-[13px] font-medium text-on-accent transition-colors hover:bg-accent-2 disabled:opacity-60"
            >
              <Glyph name="plus" size={13} />
              {newDoc.busy || tsCreateBusy
                ? 'Creating…'
                : newDashboard.busy
                  ? 'Making a dashboard…'
                  : newSheet.busy
                    ? 'Making a spreadsheet…'
                    : uploadPdf.busy
                      ? 'Uploading PDF…'
                      : 'New'}
            </button>
            <Popover
              anchor={newMenuButton.current}
              open={newMenuOpen}
              onClose={() => setNewMenuOpen(false)}
              label={`Create in ${resolved.title}`}
              side="below"
              width={204}
            >
              <MenuItem
                icon="doc"
                onSelect={() => {
                  setNewMenuOpen(false);
                  if (target.kind === 'personal') void newDoc.create(target.folderId);
                  else void createInTeamspace('doc');
                }}
              >
                New doc
              </MenuItem>
              <MenuItem
                icon="dashboard"
                onSelect={() => {
                  setNewMenuOpen(false);
                  if (target.kind === 'personal') void newDashboard.create(target.folderId);
                  else void createInTeamspace('dashboard');
                }}
              >
                New dashboard
              </MenuItem>
              {target.kind === 'personal' && (
                <MenuItem
                  icon="doc"
                  onSelect={() => {
                    setNewMenuOpen(false);
                    void newSheet.create(target.folderId);
                  }}
                >
                  New spreadsheet
                </MenuItem>
              )}
              <MenuItem
                icon="doc"
                onSelect={() => {
                  setNewMenuOpen(false);
                  if (target.kind === 'personal') {
                    uploadPdf.pickAndUpload({ folderId: target.folderId });
                  } else {
                    uploadPdf.pickAndUpload({
                      teamspaceId: target.teamspaceId,
                      teamspaceFolderId: target.folderId,
                    });
                  }
                }}
              >
                Upload PDF
              </MenuItem>
              <MenuSeparator />
              <MenuItem
                icon="subfolder"
                onSelect={() => {
                  setNewMenuOpen(false);
                  setSubfolderName('');
                  setSubfolderError(null);
                  setCreatingSubfolder(true);
                }}
              >
                New subfolder
              </MenuItem>
            </Popover>
          </>
        )}
      </header>

      <div className="mx-auto w-full max-w-[820px] px-6 pb-14 pt-8">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div className="flex min-w-0 items-center gap-3">
            {resolved.teamspace && target.kind === 'teamspace' && target.folderId === null ? (
              <span
                aria-hidden="true"
                className="grid size-9 shrink-0 place-items-center rounded-[8px] bg-accent/15 text-[15px] font-semibold text-accent"
              >
                {resolved.teamspace.name.slice(0, 1).toUpperCase()}
              </span>
            ) : (
              <span
                aria-hidden="true"
                className="grid size-9 shrink-0 place-items-center rounded-[8px] bg-sunken ring-1 ring-line"
              >
                <FolderGlyph
                  icon={resolved.personalFolder?.icon ?? 'folder'}
                  color={resolved.personalFolder?.color ?? 'gray'}
                  size={18}
                />
              </span>
            )}
            <div className="min-w-0">
              <h1 className="truncate text-[22px] font-semibold tracking-[-0.025em] text-ink">
                {resolved.title}
              </h1>
              <p className="mt-0.5 text-[13px] text-ink-3">
                {[
                  subCount > 0 ? `${subCount} ${subCount === 1 ? 'subfolder' : 'subfolders'}` : null,
                  `${totalCount} ${totalCount === 1 ? 'item' : 'items'}`,
                  resolved.teamspace ? 'Shared with teamspace' : resolved.sharedByLabel,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </p>
            </div>
          </div>

          {(totalCount > 3 || subCount > 3) && (
            <input
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={`Filter ${resolved.title}…`}
              aria-label={`Filter ${resolved.title}`}
              className="h-8 w-56 rounded-[--radius-sm] border border-line bg-surface px-2.5 text-[12.5px] text-ink placeholder:text-ink-3 focus:border-accent focus:outline-none"
            />
          )}
        </div>

        {(actionError ?? newDoc.error ?? newDashboard.error ?? newSheet.error ?? uploadPdf.error) && (
          <p role="alert" className="mt-4 rounded-[--radius-sm] bg-danger-wash px-3 py-2 text-[12.5px] text-danger">
            {actionError ?? newDoc.error ?? newDashboard.error ?? newSheet.error ?? uploadPdf.error}
          </p>
        )}

        {visibleSubfolders.length > 0 && (
          <section className="mt-6">
            <h2 className="mb-2 text-[11px] font-semibold uppercase tracking-[0.08em] text-ink-3">
              Folders
            </h2>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 md:grid-cols-3">
              {visibleSubfolders.map((sub) => (
                <Link
                  key={sub.id}
                  to={sub.to}
                  className="group flex items-center gap-2.5 rounded-[--radius-md] border border-line-2 bg-surface px-3 py-2.5 transition-colors hover:border-line hover:bg-sunken/70"
                >
                  <FolderGlyph icon={sub.icon} color={sub.color} size={15} />
                  <span className="min-w-0 flex-1 truncate text-[13.5px] font-medium text-ink">
                    {sub.name}
                  </span>
                  {sub.count > 0 && (
                    <span className="shrink-0 text-[11px] tabular-nums text-ink-3">
                      {sub.count}
                    </span>
                  )}
                </Link>
              ))}
            </div>
          </section>
        )}

        <section className="mt-6">
          {visibleSubfolders.length > 0 && visibleArtifacts.length > 0 && (
            <h2 className="mb-1.5 text-[11px] font-semibold uppercase tracking-[0.08em] text-ink-3">
              Documents
            </h2>
          )}

          {totalCount === 0 && subCount === 0 ? (
            <EmptyState title="This folder is empty">
              Create a new document or drag files here from the sidebar.
            </EmptyState>
          ) : trimmed && visibleArtifacts.length === 0 && visibleSubfolders.length === 0 ? (
            <EmptyState title="No matches">
              Nothing in {resolved.title} matches “{query}”.
            </EmptyState>
          ) : visibleArtifacts.length > 0 ? (
            <ul className="flex flex-col">
              {visibleArtifacts.map((artifact) => (
                <FolderArtifactRow
                  key={artifact.id}
                  artifact={artifact}
                  starred={stars.isStarred(artifact.id)}
                  onToggleStar={() => stars.toggle(artifact.id)}
                  onDelete={
                    artifact.ownerId === user.id
                      ? () => {
                          setDeleteError(null);
                          setDeleting(artifact);
                        }
                      : undefined
                  }
                />
              ))}
            </ul>
          ) : null}
        </section>
      </div>

      <Dialog
        open={creatingSubfolder}
        onClose={() => {
          if (!subfolderBusy) setCreatingSubfolder(false);
        }}
        title="New subfolder"
        footer={
          <>
            <Button size="sm" onClick={() => setCreatingSubfolder(false)} disabled={subfolderBusy}>
              Cancel
            </Button>
            <Button
              size="sm"
              tone="primary"
              busy={subfolderBusy}
              disabled={!subfolderName.trim()}
              onClick={(e) => void handleCreateSubfolder(e)}
            >
              Create
            </Button>
          </>
        }
      >
        <form onSubmit={(e) => void handleCreateSubfolder(e)} className="space-y-2">
          <TextInput
            value={subfolderName}
            onChange={(e) => setSubfolderName(e.target.value)}
            placeholder="Subfolder name"
            autoFocus
            maxLength={100}
          />
          {subfolderError && (
            <p role="alert" className="text-[12.5px] text-danger">
              {subfolderError}
            </p>
          )}
        </form>
      </Dialog>

      <Dialog
        open={deleting !== null}
        onClose={() => {
          if (!deleteBusy) {
            setDeleteError(null);
            setDeleting(null);
          }
        }}
        title={shownDeleting ? `Delete “${shownDeleting.title}”?` : 'Delete this document?'}
        description="This document and its history will be permanently deleted, and anyone with the link will no longer be able to open it."
        footer={
          <>
            <Button size="sm" onClick={() => setDeleting(null)} disabled={deleteBusy}>
              Cancel
            </Button>
            <Button size="sm" tone="danger" busy={deleteBusy} onClick={() => void confirmDelete()}>
              Delete
            </Button>
          </>
        }
      >
        {deleteError && <p role="alert" className="text-[12.5px] text-danger">{deleteError}</p>}
      </Dialog>
      {resolved.shareable && (
        <FolderShareDialog
          folder={resolved.shareable.folder}
          teamspaceId={resolved.shareable.teamspaceId}
          open={shareOpen}
          onClose={() => setShareOpen(false)}
          onChanged={() => {
            folders.reload();
            notifyAll();
          }}
        />
      )}
    </div>
  );
}

function FolderArtifactRow({
  artifact,
  starred,
  onToggleStar,
  onDelete,
}: {
  artifact: ArtifactSummary;
  starred: boolean;
  onToggleStar: () => void;
  onDelete?: () => void;
}) {
  const [moving, setMoving] = useState(false);
  const moveButton = useRef<HTMLButtonElement>(null);

  return (
    <li className="group flex items-center gap-1 border-b border-line-2 last:border-0">
      <Link
        to={`/a/${artifact.slug}`}
        className="flex min-w-0 flex-1 items-center gap-3 rounded-[--radius-sm] px-2 py-2.5 transition-colors hover:bg-sunken"
      >
        <ArtifactTypeIcon type={artifact.type} />
        <span className="min-w-0 flex-1 text-[14px] font-medium leading-snug text-ink">
          {artifact.title}
        </span>
        <span className="shrink-0 text-[11.5px] tabular-nums text-ink-3">
          <RelativeTime iso={artifact.updatedAt} />
        </span>
      </Link>

      <button
        type="button"
        onClick={onToggleStar}
        aria-label={starred ? `Remove star from ${artifact.title}` : `Star ${artifact.title}`}
        title={starred ? 'Remove star' : 'Star'}
        className={[
          'grid size-7 shrink-0 place-items-center rounded-[--radius-sm] transition hover:bg-sunken focus-visible:opacity-100',
          starred ? 'text-star opacity-100' : 'text-ink-3 opacity-0 group-hover:opacity-100 hover:text-ink',
        ].join(' ')}
      >
        <Glyph name="star" size={13} />
      </button>

      <button
        ref={moveButton}
        type="button"
        onClick={() => setMoving(true)}
        aria-label={`Move ${artifact.title} to a folder`}
        title="Move to folder"
        className={[
          'inline-flex h-7 shrink-0 items-center gap-1 rounded-[--radius-sm] px-2 text-[12px] text-ink-2 transition hover:bg-sunken hover:text-ink focus-visible:opacity-100',
          moving ? 'bg-sunken text-ink opacity-100' : 'opacity-0 group-hover:opacity-100',
        ].join(' ')}
      >
        <Glyph name="move" size={12} />
        Move
      </button>

      {onDelete && (
        <button
          type="button"
          onClick={onDelete}
          aria-label={`Delete ${artifact.title}`}
          title="Delete"
          className="grid size-7 shrink-0 place-items-center rounded-[--radius-sm] text-ink-3 opacity-0 transition hover:bg-danger-wash hover:text-danger focus-visible:opacity-100 group-hover:opacity-100"
        >
          <Glyph name="trash" size={13} />
        </button>
      )}

      <MoveToPopover
        anchor={moveButton.current}
        open={moving}
        onClose={() => setMoving(false)}
        artifactId={artifact.id}
        artifactTitle={artifact.title}
      />
    </li>
  );
}
