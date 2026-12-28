/**
 * Unfiled documents: everything you own that has not been filed into a folder.
 *
 * Follows the Outline "Drafts" model: loose / agent-published documents live
 * here instead of cluttering the sidebar folder tree, with one-click Move to
 * folder and Delete actions.
 */

import { useMemo, useRef, useState } from 'react';
import { endpoints, type ArtifactSummary } from '../api.js';
import { TYPE_LETTER } from '../type-letter.js';
import { Link } from '../router.jsx';
import { Badge, Button, Dialog, EmptyState, RelativeTime } from '../components/primitives.js';
import { useFolders } from '../components/folders/FoldersProvider.js';
import { MoveToPopover } from '../components/folders/MoveTo.js';
import { MenuItem, MenuSeparator, Popover } from '../components/folders/Menu.js';
import { Glyph } from '../components/folders/icons.js';
import { requestNewDoc, useNewDoc } from '../components/folders/new-doc.js';
import { useNewDashboard } from '../components/folders/new-dashboard.js';
import { requestNewDeck } from '../components/folders/new-deck.js';

export function Unfiled({
  mine,
  loading,
  onRefresh,
}: {
  mine: ArtifactSummary[];
  loading: boolean;
  onRefresh: () => void;
}) {
  const folders = useFolders();
  const newDoc = useNewDoc(onRefresh);
  const newDashboard = useNewDashboard(onRefresh);
  const [newMenuOpen, setNewMenuOpen] = useState(false);
  const newMenuButton = useRef<HTMLButtonElement>(null);
  const [query, setQuery] = useState('');
  const [deleting, setDeleting] = useState<ArtifactSummary | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const lastDeleting = useRef<ArtifactSummary | null>(null);
  if (deleting) lastDeleting.current = deleting;
  const shownDeleting = deleting ?? lastDeleting.current;

  const unfiled = useMemo(
    () => mine.filter((artifact) => folders.folderOf(artifact.id) === null && !artifact.teamspaceId),
    [mine, folders.folderOf],
  );
  const trimmed = query.trim().toLowerCase();
  const visible = trimmed
    ? unfiled.filter((artifact) => artifact.title.toLowerCase().includes(trimmed))
    : unfiled;

  async function confirmDelete() {
    if (!deleting) return;
    setDeleteBusy(true);
    setDeleteError(null);
    try {
      await endpoints.deleteArtifact(deleting.id);
      setDeleting(null);
      onRefresh();
      window.dispatchEvent(new CustomEvent('oa:artifacts-changed'));
    } catch {
      setDeleteError('Could not delete this document. Try again.');
    } finally {
      setDeleteBusy(false);
    }
  }

  return (
    <div className="min-h-dvh">
      <header className="sticky top-0 z-[5] flex h-[60px] items-center gap-3 bg-canvas/95 px-6 backdrop-blur-sm">
        <span className="flex items-center gap-2 text-[14px] font-medium text-ink">
          <InboxIcon />
          Unfiled
          {unfiled.length > 0 && (
            <span className="rounded-full bg-sunken px-2 py-0.5 text-[11px] font-medium tabular-nums text-ink-2 ring-1 ring-line">
              {unfiled.length}
            </span>
          )}
        </span>
        <span className="flex-1" />
        <button
          ref={newMenuButton}
          type="button"
          onClick={() => setNewMenuOpen((was) => !was)}
          disabled={newDoc.busy || newDashboard.busy}
          aria-haspopup="menu"
          aria-expanded={newMenuOpen}
          className="inline-flex h-8 items-center gap-1.5 rounded-[--radius-sm] bg-accent px-3 text-[13px] font-medium text-on-accent transition-colors hover:bg-accent-2 disabled:opacity-60"
        >
          <Glyph name="plus" size={13} />
          {newDoc.busy ? 'Making a doc…' : newDashboard.busy ? 'Making a dashboard…' : 'New'}
        </button>
        <Popover
          anchor={newMenuButton.current}
          open={newMenuOpen}
          onClose={() => setNewMenuOpen(false)}
          label="Create new"
          side="below"
          width={200}
        >
          <MenuItem
            icon="doc"
            onSelect={() => {
              setNewMenuOpen(false);
              void newDoc.create();
            }}
          >
            New doc
          </MenuItem>
          <MenuItem
            icon="dashboard"
            onSelect={() => {
              setNewMenuOpen(false);
              void newDashboard.create();
            }}
          >
            New dashboard
          </MenuItem>
          <MenuItem
            icon="deck"
            onSelect={() => {
              setNewMenuOpen(false);
              requestNewDeck();
            }}
          >
            New deck
          </MenuItem>
          <MenuSeparator />
          <MenuItem
            icon="import"
            onSelect={() => {
              setNewMenuOpen(false);
              requestNewDoc({ folderId: null, onCreated: onRefresh, mode: 'import' });
            }}
          >
            Import…
          </MenuItem>
        </Popover>
      </header>

      <div className="mx-auto w-full max-w-[760px] px-6 pb-12 pt-8">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h1 className="text-[22px] font-semibold tracking-[-0.025em] text-ink">Unfiled</h1>
            <p className="mt-1 text-[13px] text-ink-3">
              Documents not yet placed in a folder. Move them into a folder or delete what you no longer need.
            </p>
          </div>
          {unfiled.length > 5 && (
            <input
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Filter unfiled…"
              aria-label="Filter unfiled documents"
              className="h-8 w-52 rounded-[--radius-sm] border border-line bg-surface px-2.5 text-[12.5px] text-ink placeholder:text-ink-3 focus:border-accent focus:outline-none"
            />
          )}
        </div>

        <section className="mt-6">
          {loading && unfiled.length === 0 ? (
            <div className="space-y-2 py-2">
              {[0, 1, 2].map((n) => (
                <div key={n} className="h-10 rounded-[--radius-sm] bg-sunken" />
              ))}
            </div>
          ) : unfiled.length === 0 ? (
            <EmptyState title="All organized">
              Every document you own is filed inside a folder.
            </EmptyState>
          ) : visible.length === 0 ? (
            <EmptyState title="No matches">
              No unfiled documents match “{query}”.
            </EmptyState>
          ) : (
            <ul className="flex flex-col">
              {visible.map((artifact) => (
                <UnfiledRow
                  key={artifact.id}
                  artifact={artifact}
                  onDelete={() => {
                    setDeleteError(null);
                    setDeleting(artifact);
                  }}
                />
              ))}
            </ul>
          )}
        </section>
      </div>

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
    </div>
  );
}

function UnfiledRow({
  artifact,
  onDelete,
}: {
  artifact: ArtifactSummary;
  onDelete: () => void;
}) {
  const [moving, setMoving] = useState(false);
  const moveButton = useRef<HTMLButtonElement>(null);

  return (
    <li className="group flex items-center gap-1 border-b border-line-2 last:border-0">
      <Link
        to={`/a/${artifact.slug}`}
        className="flex min-w-0 flex-1 items-center gap-3 rounded-[--radius-sm] px-2 py-2.5 transition-colors hover:bg-sunken"
      >
        <span
          aria-hidden="true"
          className="grid size-[18px] shrink-0 place-items-center rounded-[4px] border border-line text-[8px] font-bold uppercase text-ink-3"
        >
          {TYPE_LETTER[artifact.type]}
        </span>
        <span className="min-w-0 flex-1 truncate text-[14px] font-medium text-ink">
          {artifact.title}
        </span>
        {artifact.isPublic === 1 ? (
          <Badge tone="accent">
            <span className="inline-flex items-center gap-1">
              <Glyph name="share" size={10} />
              Public
            </span>
          </Badge>
        ) : artifact.shared ? (
          <Badge>
            <span className="inline-flex items-center gap-1">
              <Glyph name="share" size={10} />
              Shared
            </span>
          </Badge>
        ) : null}
        <span className="shrink-0 text-[11.5px] tabular-nums text-ink-3">
          <RelativeTime iso={artifact.updatedAt} />
        </span>
      </Link>

      <button
        ref={moveButton}
        type="button"
        onClick={() => setMoving(true)}
        aria-label={`Move ${artifact.title} to a folder`}
        title="Move to folder"
        className={[
          'inline-flex h-7 shrink-0 items-center gap-1 rounded-[--radius-sm] px-2 text-[12px] text-ink-2 transition hover:bg-sunken hover:text-ink focus-visible:opacity-100',
          moving ? 'opacity-100 bg-sunken text-ink' : 'opacity-0 group-hover:opacity-100',
        ].join(' ')}
      >
        <Glyph name="move" size={12} />
        Move
      </button>

      <button
        type="button"
        onClick={onDelete}
        aria-label={`Delete ${artifact.title}`}
        title="Delete"
        className="grid size-7 shrink-0 place-items-center rounded-[--radius-sm] text-ink-3 opacity-0 transition hover:bg-danger-wash hover:text-danger focus-visible:opacity-100 group-hover:opacity-100"
      >
        <Glyph name="trash" size={13} />
      </button>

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

function InboxIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="text-ink-3">
      <path d="M2.25 9.25h3.2l1.1 1.75h2.9l1.1-1.75h3.2" />
      <path d="M3.3 3.25h9.4l1.05 6v3.25a1 1 0 0 1-1 1H3.25a1 1 0 0 1-1-1V9.25l1.05-6Z" />
    </svg>
  );
}
