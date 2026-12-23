/**
 * The dashboard.
 *
 * The same two groups the sidebar holds, given room: what you published, and
 * what other people shared with you. A list rather than cards, because these are
 * documents and a list is how you scan documents.
 */

import { useRef, useState } from 'react';
import { instanceUrl } from '../base-path';
import { endpoints, type ArtifactSummary, type SharedArtifact } from '../api.js';
import { TYPE_LETTER } from '../type-letter.js';
import type { ArtifactType } from '@open-artifact/shared';
import { Link } from '../router.jsx';
import { useAccount } from '../App.jsx';
import { Badge, Button, Dialog, EmptyState, RelativeTime } from '../components/primitives.js';
import { SetupGuide } from '../components/SetupGuide.js';
import { useFolders } from '../components/folders/FoldersProvider.js';
import { useNewDoc } from '../components/folders/new-doc.js';
import { useNewDashboard } from '../components/folders/new-dashboard.js';
import { requestNewDeck } from '../components/folders/new-deck.js';
import { FolderGlyph, Glyph } from '../components/folders/icons.js';

export function Home({
  mine,
  shared,
  loading,
  failed,
  onRetry,
}: {
  mine: ArtifactSummary[];
  shared: SharedArtifact[];
  loading: boolean;
  failed: boolean;
  onRetry: () => void;
}) {
  const { user } = useAccount();
  const notConnected = user.connectedApps.length === 0;
  const newDoc = useNewDoc(onRetry);
  const newDashboard = useNewDashboard(onRetry);
  const firstName = (user.displayName ?? '').trim().split(/\s+/)[0] || null;
  const [deleting, setDeleting] = useState<ArtifactSummary | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const lastDeleting = useRef<ArtifactSummary | null>(null);
  if (deleting) lastDeleting.current = deleting;
  const shownDeleting = deleting ?? lastDeleting.current;

  async function confirmDelete() {
    if (!deleting) return;
    setDeleteBusy(true);
    setDeleteError(null);
    try {
      await endpoints.deleteArtifact(deleting.id);
      setDeleting(null);
      onRetry();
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
          <Glyph name="home" size={14} className="text-ink-3" />
          Home
        </span>
        <span className="flex-1" />
        <button
          type="button"
          onClick={() => void newDashboard.create()}
          disabled={newDashboard.busy}
          className="inline-flex h-8 items-center gap-1.5 rounded-[--radius-sm] border border-line px-3 text-[13.5px] font-medium text-ink-2 transition-colors hover:bg-sunken hover:text-ink disabled:opacity-60"
        >
          <Glyph name="plus" size={13} />
          New dashboard
        </button>
        <button
          type="button"
          onClick={() => requestNewDeck()}
          className="inline-flex h-8 items-center gap-1.5 rounded-[--radius-sm] border border-line px-3 text-[13.5px] font-medium text-ink-2 transition-colors hover:bg-sunken hover:text-ink"
        >
          <Glyph name="plus" size={13} />
          New deck
        </button>
        <button
          type="button"
          onClick={() => void newDoc.create()}
          disabled={newDoc.busy}
          className="inline-flex h-8 items-center gap-1.5 rounded-[--radius-sm] bg-accent px-3 text-[13.5px] font-medium text-white transition-colors hover:bg-accent-2 disabled:opacity-60"
        >
          <Glyph name="plus" size={13} />
          New doc
        </button>
      </header>

      <div className="mx-auto w-full max-w-[760px] px-6 pb-12 pt-10">
        <h1 className="text-[28px] font-bold tracking-[-0.025em]">
          {greeting()}
          {firstName ? `, ${firstName}` : ''}
        </h1>
        {(newDoc.error ?? newDashboard.error) && (
          <p role="alert" className="mt-3 text-[13px] text-danger">
            {newDoc.error ?? newDashboard.error}
          </p>
        )}

        {failed && (
          <div className="mt-4">
            <button
              type="button"
              onClick={onRetry}
              className="text-[12.5px] text-accent hover:underline"
            >
              Could not load your artifacts. Try again.
            </button>
          </div>
        )}

        <Group title="Yours">
          {loading && mine.length === 0 && <LoadingRows />}
          {/* Somebody who has not connected an assistant gets the setup guide in
              place of an empty state: a person a document was shared with lands here
              signed in, and this is where they learn how to publish their own. Once
              connected, they see the ordinary empty state instead. */}
          {!loading && mine.length === 0 && notConnected && (
            <div className="mt-2">
              <SetupGuide
                instance={typeof window !== 'undefined' ? instanceUrl() : ''}
                heading="Publish your own — paste this into your assistant"
                intro="You have not published anything yet. Copy this into Claude, Cursor, Codex or whatever you use, and it sets itself up."
              />
            </div>
          )}
          {!loading && mine.length === 0 && !notConnected && (
            <EmptyState title="Nothing published yet">
              You are set up. Ask your assistant to publish a document, and it appears here.
            </EmptyState>
          )}
          {mine.map((artifact, index) => (
            <Row
              key={artifact.id}
              id={artifact.id}
              slug={artifact.slug}
              title={artifact.title}
              type={artifact.type}
              updatedAt={artifact.updatedAt}
              isPublic={artifact.isPublic === 1}
              shared={Boolean(artifact.shared)}
              onDelete={() => {
                setDeleteError(null);
                setDeleting(artifact);
              }}
              index={index}
            />
          ))}
        </Group>

        <Group title="Shared with you">
          {!loading && shared.length === 0 && (
            <EmptyState title="Nothing shared with you yet">
              When somebody shares an artifact with your email address, or with everybody at your
              domain, it appears here.
            </EmptyState>
          )}
          {shared.map((artifact, index) => (
            <Row
              key={artifact.id}
              id={artifact.id}
              slug={artifact.slug}
              title={artifact.title}
              type={artifact.type}
              updatedAt={artifact.updatedAt}
              byline={artifact.ownerName ?? artifact.ownerEmail ?? undefined}
              index={index}
            />
          ))}
        </Group>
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

function greeting(): string {
  const hour = new Date().getHours();
  if (hour < 5) return 'Good evening';
  if (hour < 12) return 'Good morning';
  if (hour < 18) return 'Good afternoon';
  return 'Good evening';
}

function Group({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="mt-7">
      <h2 className="mb-1 text-[11px] font-semibold uppercase tracking-[0.09em] text-ink-3">
        {title}
      </h2>
      <ul className="flex flex-col">{children}</ul>
    </section>
  );
}

function Row({
  id,
  slug,
  title,
  type,
  updatedAt,
  byline,
  isPublic = false,
  shared = false,
  onDelete,
  index,
}: {
  id: string;
  slug: string;
  title: string;
  type: ArtifactType;
  updatedAt: string;
  byline?: string;
  isPublic?: boolean;
  shared?: boolean;
  onDelete?: () => void;
  index: number;
}) {
  const folders = useFolders();
  const folderId = folders.folderOf(id);
  const folder = folderId ? folders.listing.folders.find((candidate) => candidate.id === folderId) : undefined;
  const folderShared = (() => {
    let cur = folder;
    const seen = new Set<string>();
    while (cur && !seen.has(cur.id)) {
      seen.add(cur.id);
      if (cur.shared) return true;
      cur = cur.parentId ? folders.listing.folders.find((f) => f.id === cur!.parentId) : undefined;
    }
    return false;
  })();
  const isShared = shared || folderShared;

  return (
    <li
      className="oa-rise group flex items-center gap-1 border-b border-line-2 last:border-0"
      // Rows land a beat apart, so a list reads as a list rather than appearing
      // all at once. Capped, or a long list would crawl in.
      style={{ animationDelay: `${Math.min(index, 6) * 25}ms` }}
    >
      <Link
        to={`/a/${slug}`}
        className="flex min-w-0 flex-1 items-center gap-3 rounded-[--radius-sm] px-2 py-2.5 transition-colors hover:bg-sunken"
      >
        <span
          aria-hidden="true"
          className="grid size-[18px] shrink-0 place-items-center rounded-[4px] border border-line text-[8px] font-bold uppercase text-ink-3"
        >
          {TYPE_LETTER[type]}
        </span>

        <span className="min-w-0 flex-1">
          <span className="block truncate text-[14px] font-medium text-ink">
            {title}
          </span>
          {byline && <span className="block truncate text-[11.5px] text-ink-3">{byline}</span>}
        </span>

        {folder && (
          <span className="flex shrink-0 items-center gap-1 text-[12px] text-ink-2">
            <FolderGlyph icon={folder.icon} color={folder.color} size={12} />
            <span className="max-w-[140px] truncate">{folder.name}</span>
          </span>
        )}

        {isPublic ? (
          <Badge tone="accent">
            <span className="inline-flex items-center gap-1">
              <Glyph name="share" size={10} />
              Public
            </span>
          </Badge>
        ) : isShared ? (
          <Badge>
            <span className="inline-flex items-center gap-1">
              <Glyph name="share" size={10} />
              Shared
            </span>
          </Badge>
        ) : null}

        <span className="shrink-0 text-[11.5px] tabular-nums text-ink-3">
          <RelativeTime iso={updatedAt} />
        </span>
      </Link>
      {onDelete && (
        <button
          type="button"
          onClick={onDelete}
          aria-label={`Delete ${title}`}
          title="Delete"
          className="grid size-7 shrink-0 place-items-center rounded-[--radius-sm] text-ink-3 opacity-0 transition hover:bg-danger-wash hover:text-danger focus-visible:opacity-100 group-hover:opacity-100"
        >
          <Glyph name="trash" size={13} />
        </button>
      )}
    </li>
  );
}

/**
 * Placeholder rows, sized like the real thing.
 *
 * A spinner would say "wait". These say "a list is coming, roughly this shape",
 * and the page does not jump when the real rows replace them.
 */
function LoadingRows() {
  return (
    <>
      {[0, 1, 2].map((row) => (
        <li key={row} aria-hidden="true" className="border-b border-line-2 px-1.5 py-2.5">
          <span className="oa-breathe block h-[13px] w-48 rounded bg-line" />
        </li>
      ))}
    </>
  );
}

