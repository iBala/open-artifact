/**
 * The artifact viewer.
 *
 * The screen this whole product exists to show, so the chrome around it is one
 * thin bar and nothing else. Title, who published it, when it changed, and the
 * two things the owner might want.
 *
 * How the two formats are shown, and why they differ:
 *
 * - Markdown is fetched already rendered and sanitised by the server and placed
 *   in the page. Every script, event handler and dangerous URL was removed
 *   before that HTML existed. Being in the page rather than a frame is what will
 *   let a reader select a paragraph and comment on it.
 *
 * - HTML is the publisher's own document, scripts and all, so it never touches
 *   this page. It loads in an iframe with sandbox="allow-scripts", which gives
 *   it an opaque origin: no cookies, no same-origin calls to the API. Removing
 *   that attribute would hand every artifact author the reader's session.
 *
 * There are two ways in. Somebody signed in gets the viewer inside the app, with
 * a sidebar. Somebody who is not signed in gets it only if the artifact is
 * public, standalone, with a way to sign in. Both use the same body.
 */

import { appFetch } from '../transport';
import { sheetApi } from '../sheet/api';
import { pdfApi } from '../pdf/api';
import { MoveToFolderButton } from '../components/MoveToFolderButton';
import { instanceUrl, withBase } from '../base-path';
import { contentFormatOf } from '@open-artifact/shared';
// A type's own editor and reader load when one opens, not with the app.
import { viewOf } from '../types/registry';
import { useAiStatus } from '../doc/collab/useAiStatus';
import { Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  endpoints,
  ApiError,
  type SharedArtifact,
  type AnchorPreview,
  type ExpiredLink,
} from '../api.js';
import { useAccount } from '../App.jsx';
import { useStars } from '../stars.jsx';
import { useRouter, Link } from '../router.jsx';
import { Button, Badge, RelativeTime, Spinner, Dialog } from '../components/primitives.js';
import { ShareDialog } from '../components/ShareDialog.js';
import { DocMoreMenu } from '../export/DocMoreMenu.js';
import { ThemeControl } from '../components/ThemeControl.js';
import { CommentsPanel, Composer, useMentionCandidates } from '../components/Comments.js';
import { readSelection, locatePassage, passageAt, type SelectedPassage } from '../components/selection.js';
import { besideClick, draftInProgress, useElementPicker } from '../components/pick.js';
import { CommentModeButton, CommentModeHint, useCommentMode } from '../components/CommentMode.js';
import { BlockEditor } from '../components/BlockEditor.js';
import {
  BRIDGE_CHANNEL,
  readSelectionMessage,
  isFromFrame,
  bridgeMessageType,
  type BridgeSelection,
} from '../components/frame-bridge.js';
import { NotFound } from './NotFound.js';
import { ReaderGate } from '../components/share/ReaderGate.js';
import type { ReaderGate as ReaderGateInfo } from '../api.js';
import { useDiscourageCopying } from '../components/share/discourage-copying.js';
import { describeRemaining } from '@open-artifact/shared';
import type { CommentThread } from '@open-artifact/shared';

// ---------------------------------------------------------------------------
// Signed in
// ---------------------------------------------------------------------------

export function Artifact({ slug }: { slug: string }) {
  const { user } = useAccount();
  const { navigate } = useRouter();

  const { artifact, setArtifact, missing, expired, gate, retry } = useArtifact(slug);
  const [sharingOpen, setSharingOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const [fullSource, setFullSource] = useState(false);
  /** Set by a type whose content limits sharing (a sensitive dashboard cannot be public). */
  const [publicBlocked, setPublicBlocked] = useState<string | null>(null);
  const onSharePolicy = useCallback((policy: { publicBlocked: string | null }) => setPublicBlocked(policy.publicBlocked), []);
  /**
   * Filled in by the editor while it is open. Done is a way out of editing just
   * as Escape is, so it has to ask the same question before throwing away a
   * document somebody has typed into.
   */
  const leaveGuard = useRef<(() => boolean) | null>(null);
  const stars = useStars();

  const conversation = useComments(artifact?.id ?? null, artifact?.youMay?.comment ?? false);
  useLinkedThread(conversation.threads, conversation.revealThread);
  useDiscourageCopying(artifact?.reading?.blockCopy === true);
  const commentMode = useCommentMode(artifact?.id ?? null, conversation.canComment && !editing);
  const ai = useAiStatus();

  // Seed the shared star state from what the server said about this artifact, so
  // the bar's star and the sidebar's agree the moment the page opens.
  useEffect(() => {
    if (artifact) stars.reconcile([{ id: artifact.id, starred: artifact.starred ?? false }]);
  }, [artifact?.id, artifact?.starred, stars]);

  if (expired) return <ExpiredArtifact slug={slug} expired={expired} />;
  if (gate) return <ReaderGate slug={slug} gate={gate} onVerified={retry} />;
  if (missing) return <NotFound />;
  if (!artifact) return <Loading />;

  const isOwner = artifact.ownerId === user.id;
  const canRenameSheet = artifact.type === 'sheet' && Boolean(isOwner || artifact.youMay?.edit);
  const canRenamePdf = artifact.type === 'pdf' && Boolean(isOwner || artifact.youMay?.edit);
  // Only nudge a reader who has not connected an assistant yet. Somebody already
  // set up does not need to be told how, on every document they open.
  const invitePublish = !isOwner && user.connectedApps.length === 0;

  return (
    <div className="flex h-dvh flex-col">
      <Bar
        artifact={artifact}
        byline={isOwner ? 'You' : ownerOf(artifact)}
        onRename={
          canRenameSheet
            ? async (nextTitle) => {
                const clean = nextTitle.trim();
                if (!clean || clean === artifact.title) return;
                setArtifact((current) => (current ? { ...current, title: clean } : current));
                await sheetApi.ops(artifact.id, [{ op: 'rename_workbook', title: clean }]);
                window.dispatchEvent(new CustomEvent('oa:artifacts-changed'));
              }
            : canRenamePdf
              ? async (nextTitle) => {
                  const clean = nextTitle.trim();
                  if (!clean || clean === artifact.title) return;
                  setArtifact((current) => (current ? { ...current, title: clean } : current));
                  await pdfApi.rename(artifact.id, clean);
                  window.dispatchEvent(new CustomEvent('oa:artifacts-changed'));
                }
              : undefined
        }
      >
        {/* A reader has the sidebar collapsed and the footer a scroll away, so
            the one obvious way to their own setup sits here in the bar. */}
        {invitePublish && <PublishPill />}

        <BarStar id={artifact.id} />
        <MoveToFolderButton artifactId={artifact.id} isOwner={isOwner} />

        {conversation.canComment && !editing && <CommentModeButton mode={commentMode} />}
        <CommentsToggle conversation={conversation} />

        {isOwner && viewOf(artifact.type).sourceEditing && (
          <>
            {/* Editing is a mode for the whole document, the same class of thing
                as sharing it. It belongs here with the rest of them rather than
                as a second row of controls inside the reading column. */}
            <Button
              size="sm"
              tone={editing ? 'default' : 'ghost'}
              aria-pressed={editing}
              onClick={() => {
                if (editing && leaveGuard.current && !leaveGuard.current()) return;
                setEditing((on) => !on);
                setFullSource(false);
              }}
            >
              {editing ? 'Done' : 'Edit'}
            </Button>
            {editing && (
              <Button size="sm" tone="ghost" onClick={() => setFullSource((on) => !on)}>
                {fullSource ? 'Blocks' : 'Source'}
              </Button>
            )}
          </>
        )}

        {isOwner && (
          <>
            <Button size="sm" onClick={() => setSharingOpen(true)}>
              Share
            </Button>
            <Button
              size="sm"
              tone="ghost"
              onClick={() => setDeleteOpen(true)}
              aria-label="Delete this artifact"
            >
              <TrashIcon />
            </Button>
          </>
        )}

        {/* Copy, export and save as template. Hidden from readers where the
            owner asked them not to copy; the owner always keeps it. */}
        {viewOf(artifact.type).exports &&
          (isOwner || artifact.reading?.blockCopy !== true) && (
          <DocMoreMenu
            artifact={{ id: artifact.id, slug: artifact.slug, title: artifact.title ?? '', type: artifact.type }}
            canSaveTemplate={viewOf(artifact.type).templates}
            onDelete={isOwner ? () => setDeleteOpen(true) : undefined}
          />
        )}
      </Bar>

      {/* A public artifact this person did not write is a stranger's page. The
          owner already knows what is in their own, so they are spared it. */}
      {artifact.isPublic === 1 && !isOwner && <CautionBar />}

      <div className="flex min-h-0 flex-1">
        <Body
          slug={slug}
          artifact={artifact}
          person={{ id: user.id, name: user.displayName ?? user.email }}
          onTitle={(title) =>
            setArtifact((current) => {
              if (!current || current.title === title) return current;
              window.dispatchEvent(new CustomEvent('oa:artifact-title', { detail: { id: current.id, title } }));
              return { ...current, title };
            })
          }
          threads={conversation.threads}
          activeThreadId={conversation.activeThreadId}
          revealCount={conversation.revealCount}
          onNewThread={conversation.reloadAndShow}
          onThreadsChanged={conversation.reload}
          onFocusThread={conversation.focusThread}
          onRevealThread={conversation.revealThread}
          canComment={conversation.canComment}
          commenting={commentMode.on}
          onCommenting={commentMode.set}
          isArtifactOwner={isOwner}
          // The owner wrote it and already uses this, and somebody already set up
          // does not need asking; only an unconnected reader is worth the nudge.
          publishCta={invitePublish}
          editing={editing}
          fullSource={fullSource}
          leaveGuard={leaveGuard}
          onSharePolicy={onSharePolicy}
          onLeaveEditing={() => {
            setEditing(false);
            setFullSource(false);
          }}
        />

        {conversation.shown && (
          <CommentsPanel
            artifactId={artifact.id}
            threads={conversation.threads}
            loading={conversation.loading}
            canComment={conversation.canComment}
            currentUserId={user.id}
            isArtifactOwner={isOwner}
            activeThreadId={conversation.activeThreadId}
            revealCount={conversation.revealCount}
            onFocusThread={conversation.focusThread}
            onRevealThread={conversation.revealThread}
            onChanged={conversation.reload}
            docFeatures={viewOf(artifact.type).ai ? { aiAvailable: ai.available } : undefined}
          />
        )}
      </div>

      <CommentModeHint mode={commentMode} />

      {isOwner && (
        <>
          <ShareDialog
            artifact={artifact}
            open={sharingOpen}
            publicBlockedReason={publicBlocked}
            onClose={() => setSharingOpen(false)}
            onChanged={({ isPublic, expiresAt }) =>
              setArtifact((current) =>
                current ? { ...current, isPublic: isPublic ? 1 : 0, expiresAt } : current,
              )
            }
          />
          <DeleteDialog
            artifact={artifact}
            open={deleteOpen}
            onClose={() => setDeleteOpen(false)}
            onDeleted={() => navigate('/')}
          />
        </>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Not signed in
// ---------------------------------------------------------------------------

/**
 * A public artifact, read by somebody with no account.
 *
 * No sidebar, because there is nothing of theirs to navigate. The sign-in button
 * is offered rather than demanded: they can already read this, and being asked
 * to sign in to see what you are already looking at is the kind of thing that
 * makes people close the tab.
 */
export function PublicArtifact({
  slug,
  artifact,
  onSignIn,
}: {
  slug: string;
  artifact: SharedArtifact;
  onSignIn: () => void;
}) {
  // A signed-out reader cannot comment, so the panel is read-only. It is shown
  // anyway, because seeing the conversation — and that a conversation is what
  // this is for — is a large part of understanding the product before signing
  // up. The threads endpoint needs only view access, which a public artifact
  // grants to everyone.
  // A protected link's readers verified to read, not to see the discussion.
  // Some types' reading view is the page alone (a doc: settled 2026-12-15).
  const isProtected = artifact.reading?.protected === true || !viewOf(artifact.type).publicDiscussion;
  const conversation = useComments(isProtected ? null : artifact.id, false);
  useLinkedThread(conversation.threads, conversation.revealThread);
  useDiscourageCopying(artifact.reading?.blockCopy === true);

  return (
    <div className="flex h-dvh flex-col">
      {/* A reader with no account has no sidebar and so no branding and no way
          back to the front door. The wordmark is both. */}
      <Bar artifact={artifact} byline={ownerOf(artifact)} brand>
        {/* A reader with no account has no sidebar, so this bar is the only
            place they can be given the choice. Somebody who came to read a long
            document at night should not have to sign up to turn the lights
            down. Signed-in people set it once in their account menu instead. */}
        <ThemeControl className="mr-0.5" />

        {!isProtected && (
          <CommentsToggle conversation={conversation} />
        )}
        <Button size="sm" onClick={onSignIn}>
          Sign in
        </Button>
      </Bar>
      {/* Everybody reading a public artifact signed out is a stranger to it. */}
      <CautionBar />

      <div className="flex min-h-0 flex-1">
        <Body
          slug={slug}
          artifact={artifact}
          threads={conversation.threads}
          activeThreadId={conversation.activeThreadId}
          revealCount={conversation.revealCount}
          canComment={false}
          publishCta
        />

        {conversation.shown && !isProtected && (
          <CommentsPanel
            artifactId={artifact.id}
            threads={conversation.threads}
            loading={conversation.loading}
            canComment={false}
            currentUserId=""
            isArtifactOwner={false}
            activeThreadId={conversation.activeThreadId}
            revealCount={conversation.revealCount}
            onFocusThread={conversation.focusThread}
            onRevealThread={conversation.revealThread}
            onChanged={conversation.reload}
            onSignIn={onSignIn}
            setupInstance={typeof window !== 'undefined' ? instanceUrl() : ''}
          />
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Shared pieces
// ---------------------------------------------------------------------------

function Bar({
  artifact,
  byline,
  brand = false,
  onRename,
  children,
}: {
  artifact: SharedArtifact;
  byline: string | null;
  /** Show the Open Artifact wordmark on the left, for readers with no sidebar. */
  brand?: boolean;
  /** When set, clicking the title edits it inline. */
  onRename?: (nextTitle: string) => void | Promise<void>;
  children?: React.ReactNode;
}) {
  const [renaming, setRenaming] = useState(false);
  const [draft, setDraft] = useState(artifact.title);

  useEffect(() => {
    setDraft(artifact.title);
    setRenaming(false);
  }, [artifact.id, artifact.title]);

  const commitRename = () => {
    const clean = draft.trim();
    setRenaming(false);
    if (clean && clean !== artifact.title) {
      void onRename?.(clean);
    } else {
      setDraft(artifact.title);
    }
  };

  return (
    <header className="flex h-11 shrink-0 items-center gap-3 border-b border-line px-4">
      {brand && (
        <Link
          to="/"
          className="shrink-0 text-[12.5px] font-semibold text-ink-2 transition-colors hover:text-ink"
        >
          Open Artifact
        </Link>
      )}
      <div className="flex min-w-0 flex-1 items-center gap-2">
        {brand && <span className="shrink-0 text-ink-3" aria-hidden="true">/</span>}
        {onRename && renaming ? (
          <input
            autoFocus
            aria-label="Rename spreadsheet"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onFocus={(e) => e.currentTarget.select()}
            onBlur={commitRename}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                e.currentTarget.blur();
              } else if (e.key === 'Escape') {
                e.preventDefault();
                setDraft(artifact.title);
                setRenaming(false);
              }
            }}
            className="min-w-[140px] max-w-[360px] flex-1 rounded border border-accent bg-surface px-1.5 py-0.5 text-[13px] font-semibold text-ink outline-none"
          />
        ) : onRename ? (
          <button
            type="button"
            title="Click to rename"
            onClick={() => {
              setDraft(artifact.title);
              setRenaming(true);
            }}
            className="-ml-1.5 max-w-full truncate rounded px-1.5 py-0.5 text-left text-[13px] font-semibold text-ink transition-colors hover:bg-sunken"
          >
            {artifact.title}
          </button>
        ) : (
          <h1 className="truncate text-[13px] font-semibold text-ink">{artifact.title}</h1>
        )}
        {artifact.isPublic === 1 && <Badge tone="accent">Public</Badge>}
        <ExpiringSoon expiresAt={artifact.expiresAt} />
      </div>

      <p className="hidden shrink-0 text-[12px] text-ink-3 sm:block">
        {byline ? `${byline} · ` : ''}
        <RelativeTime iso={artifact.updatedAt} prefix="updated" />
      </p>

      {children && <div className="flex shrink-0 items-center gap-1.5">{children}</div>}
    </header>
  );
}

/**
 * A warning that the link is about to stop working.
 *
 * Shown to everybody who can see the artifact, not only its owner. A reader who
 * knows the link dies on Thursday can ask for longer on Wednesday; one who finds
 * out on Friday has already lost whatever they were part-way through.
 *
 * Only inside the last week, because a badge that is always there is one nobody
 * reads. An artifact with no deadline shows nothing at all.
 */
function ExpiringSoon({ expiresAt }: { expiresAt: string | null }) {
  if (expiresAt === null) return null;

  const left = new Date(expiresAt).getTime() - Date.now();
  if (left <= 0 || left > 7 * 86_400_000) return null;

  // Not RelativeTime: that one counts backwards from now and would render a
  // deadline next Tuesday as "-5d ago".
  return (
    <Badge tone={left < 86_400_000 ? 'warn' : 'neutral'}>
      <time dateTime={expiresAt} title={new Date(expiresAt).toLocaleString()}>
        Expires {describeRemaining(expiresAt, new Date().toISOString())}
      </time>
    </Badge>
  );
}

/**
 * A quiet caution shown to somebody reading a public artifact they did not
 * write.
 *
 * A public artifact is a stranger's page served from this instance's own domain.
 * Script inside it cannot reach the reader (see the view route and its sandbox),
 * but a link inside it can still carry the reader off to somewhere hostile that
 * now looks like it came from a domain they had reason to trust. This says so,
 * once, in one line. It does not shout, because a warning that shouts on every
 * page is one people learn to stop seeing.
 */
function CautionBar() {
  return (
    <div
      role="note"
      className="flex shrink-0 items-center gap-2 border-b border-line bg-sunken px-4 py-1.5 text-[11.5px] leading-snug text-ink-2"
    >
      <CautionIcon />
      <span>
        Published by someone using this instance. Be careful before entering personal information
        or following links to other sites.
      </span>
    </div>
  );
}

function CautionIcon() {
  return (
    <svg
      width="13"
      height="13"
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
      className="shrink-0"
      style={{ color: 'oklch(72% 0.16 70)' }}
    >
      <path
        d="M8 1.75 1.5 13.25h13L8 1.75Z"
        stroke="currentColor"
        strokeWidth="1.25"
        strokeLinejoin="round"
      />
      <path d="M8 6.5v3" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" />
      <circle cx="8" cy="11.4" r="0.7" fill="currentColor" />
    </svg>
  );
}

function Body({
  slug,
  artifact,
  person,
  onTitle,
  threads = [],
  activeThreadId = null,
  revealCount = 0,
  onNewThread,
  canComment = false,
  commenting = false,
  onCommenting,
  isArtifactOwner = false,
  publishCta = false,
  editing = false,
  fullSource = false,
  onLeaveEditing,
  leaveGuard,
  onFocusThread,
  onRevealThread,
  onThreadsChanged,
  onSharePolicy,
}: {
  onSharePolicy?: (policy: { publicBlocked: string | null }) => void;
  onFocusThread?: (threadId: string | null) => void;
  onRevealThread?: (threadId: string) => void;
  slug: string;
  artifact: SharedArtifact;
  /** Who is looking, for their caret in a live doc. Absent on a public page. */
  person?: { id: string; name: string };
  onTitle?: (title: string) => void;
  threads?: CommentThread[];
  activeThreadId?: string | null;
  revealCount?: number;
  onNewThread?: () => void;
  /**
   * A live type re-reading its threads, which a dashboard also does by itself
   * when widgets change. It opens no panel: a thread it starts is gone to.
   */
  onThreadsChanged?: () => void;
  canComment?: boolean;
  /** Clicking something comments on it. */
  commenting?: boolean;
  onCommenting?: (on: boolean) => void;
  isArtifactOwner?: boolean;
  /** Show the reader a quiet way to publish their own, at the end. */
  publishCta?: boolean;
  /** Editing is a document-level mode, so the bar owns it, not the document. */
  editing?: boolean;
  fullSource?: boolean;
  onLeaveEditing?: () => void;
  leaveGuard?: { current: (() => boolean) | null };
}) {
  const { Editor, Reader } = viewOf(artifact.type);
  if (Editor && person) {
    return (
      <div className="oa-scroll min-h-0 flex-1 overflow-y-auto" data-oa-protected="">
        <Suspense fallback={<DocLoading />}>
          <Editor
            // A new doc starts fresh: its own connection, mode and permissions.
            key={artifact.id}
            artifact={artifact}
            person={person}
            onTitle={onTitle}
            threads={threads ?? []}
            activeThreadId={activeThreadId ?? null}
            revealCount={revealCount ?? 0}
            canComment={canComment ?? false}
            commenting={commenting}
            isOwner={isArtifactOwner ?? false}
            onFocusThread={onFocusThread ?? noop}
            onRevealThread={onRevealThread ?? noop}
            onThreadsChanged={onThreadsChanged ?? onNewThread ?? noop}
            onSharePolicy={onSharePolicy}
          />
        </Suspense>
      </div>
    );
  }

  // Somebody reading without an account: the page as the server draws it.
  if (Reader) {
    return (
      <div className="oa-scroll min-h-0 flex-1 overflow-y-auto" data-oa-protected="">
        <Suspense fallback={<DocLoading />}>
          <Reader slug={slug} artifactId={artifact.id} />
        </Suspense>
      </div>
    );
  }

  return (
    <div className="oa-scroll min-h-0 flex-1 overflow-y-auto" data-oa-protected="">
      {contentFormatOf(artifact.type) === 'markdown' ? (
        <RenderedMarkdown
          slug={slug}
          artifactId={artifact.id}
          threads={threads}
          activeThreadId={activeThreadId}
          revealCount={revealCount}
          onNewThread={onNewThread}
          canComment={canComment}
          commenting={commenting}
          isArtifactOwner={isArtifactOwner}
          publishCta={publishCta}
          editing={editing}
          fullSource={fullSource}
          onLeaveEditing={onLeaveEditing}
          leaveGuard={leaveGuard}
        />
      ) : (
        <div className="flex min-h-full flex-col">
          <FramedHtml
            slug={slug}
            title={artifact.title}
            artifactId={artifact.id}
            version={artifact.version}
            threads={threads}
            activeThreadId={activeThreadId}
            revealCount={revealCount}
            canComment={canComment}
            commenting={commenting}
            onCommenting={onCommenting}
            isArtifactOwner={isArtifactOwner}
            onNewThread={onNewThread}
          />
          {publishCta && <PublishFooter />}
        </div>
      )}
    </div>
  );
}

/**
 * A quiet invitation, shown to a reader who did not write this, at the very end.
 *
 * Only somebody who read to here sees it, which is exactly the person worth
 * asking. It does not interrupt, and it does not sell; it names what this is and
 * offers the door. The link goes to the front page, which is the setup guide.
 */
function PublishFooter() {
  return (
    <div className="border-t border-line px-6 py-5">
      <p className="mx-auto flex max-w-[720px] flex-wrap items-center gap-x-1.5 gap-y-1 text-[12.5px] text-ink-3">
        <span>Published with Open Artifact.</span>
        <Link to="/" className="font-medium text-accent hover:underline">
          Publish your own →
        </Link>
      </p>
    </div>
  );
}

/**
 * The star in the artifact bar, for a signed-in reader.
 *
 * Its state comes from the shared star store, not from a prop, so starring here
 * lights up the sidebar row at the same instant, and starring in the sidebar
 * lights this up. A filled star reads as on; an outline as off.
 */
function BarStar({ id }: { id: string }) {
  const stars = useStars();
  const starred = stars.isStarred(id);

  return (
    <Button
      size="sm"
      tone="ghost"
      onClick={() => stars.toggle(id)}
      aria-pressed={starred}
      aria-label={starred ? 'Remove star' : 'Star this'}
      style={starred ? { color: 'oklch(74% 0.15 78)' } : undefined}
    >
      <BarStarIcon filled={starred} />
    </Button>
  );
}

function BarStarIcon({ filled }: { filled: boolean }) {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill={filled ? 'currentColor' : 'none'} aria-hidden="true">
      <path
        d="M8 1.8l1.76 3.57 3.94.57-2.85 2.78.67 3.92L8 10.79l-3.52 1.85.67-3.92L2.3 5.94l3.94-.57L8 1.8Z"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** The highlighted way to your own setup, in the bar while reading. */
function PublishPill() {
  return (
    <Link
      to="/"
      className="flex items-center gap-1 rounded-[--radius-sm] bg-accent-wash px-2 py-1 text-[12px] font-medium text-accent transition-opacity hover:opacity-85"
    >
      <svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <path d="M8 1.3l1.5 4 4 1.5-4 1.5L8 12.3 6.5 8.3l-4-1.5 4-1.5z" fill="currentColor" />
      </svg>
      Publish your own
    </Link>
  );
}

/**
 * An HTML artifact, and the comment flow around it.
 *
 * The document inside is the publisher's own, sandboxed at an opaque origin, so
 * the app cannot see what the reader selected. A small bridge script inside the
 * frame tells us *which element* — and only that. Everything the reader is shown
 * about that element comes back from the server, resolved against stored
 * content, because a page in the frame given a text channel into the app's own
 * chrome could write "your session has expired" in the app's own voice.
 *
 * The frame may also be lying, or have no bridge at all: the artifact's script
 * can delete it or send messages that look like these. Nothing here trusts the
 * message beyond "somebody claims an element was selected", and the claim is
 * checked before anything appears.
 */
function FramedHtml({
  slug,
  title,
  artifactId,
  version,
  threads,
  activeThreadId,
  revealCount,
  canComment,
  commenting,
  onCommenting,
  isArtifactOwner,
  onNewThread,
}: {
  slug: string;
  title: string;
  artifactId: string;
  version: number;
  threads: CommentThread[];
  activeThreadId: string | null;
  /** Goes up each time somebody asks to be taken to a thread's passage. */
  revealCount: number;
  canComment: boolean;
  commenting: boolean;
  onCommenting?: (on: boolean) => void;
  isArtifactOwner: boolean;
  onNewThread?: () => void;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  /** How many times the bridge has said it is listening: again after every load. */
  const [ready, setReady] = useState(0);
  const [selected, setSelected] = useState<BridgeSelection | null>(null);
  const [preview, setPreview] = useState<AnchorPreview | null>(null);
  /** The last reveal acted on, so one press moves the page once. */
  const revealed = useRef(0);
  const mode = useRef({ commenting, onCommenting });
  mode.current = { commenting, onCommenting };

  // The bridge is only served to somebody who may comment, so a reader who
  // cannot gets the artifact exactly as it was published.
  const source = canComment
    ? withBase(`/a/${encodeURIComponent(slug)}/content?frame=1`)
    : withBase(`/a/${encodeURIComponent(slug)}/content`);

  useEffect(() => {
    if (!canComment) return undefined;

    function onMessage(event: MessageEvent) {
      // The frame runs at an opaque origin, so event.origin is the string
      // "null" and says nothing. The window handle is the only identity there
      // is — which is why the app document sends frame-src 'self', so nothing
      // but this instance's own content can ever hold that handle.
      if (!isFromFrame(event, frame.current)) return;

      const type = bridgeMessageType(event.data);
      if (type === null) return;

      if (type === 'ready') {
        setReady((count) => count + 1);
        return;
      }

      if (type === 'selection-cleared') {
        setSelected(null);
        setPreview(null);
        return;
      }

      if (type === 'comment-mode-off') {
        mode.current.onCommenting?.(false);
        return;
      }

      if (type !== 'selection') return;
      // Another click must not throw away what somebody has started to write.
      if (mode.current.commenting && draftInProgress()) return;

      const target = readSelectionMessage((event.data as { target?: unknown }).target);
      if (!target) return;
      setSelected(target);
      setPreview(null);
    }

    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [canComment]);

  // Ask the server what that element actually is. Nothing is shown until it
  // answers, so an element that cannot be anchored to is refused before the
  // reader writes anything rather than after.
  useEffect(() => {
    if (!selected) return undefined;

    let live = true;
    endpoints
      .anchorPreview(artifactId, { ...selected, nearest: mode.current.commenting })
      .then((answer) => {
        if (live) setPreview(answer);
      })
      .catch(() => {
        if (live) setSelected(null);
      });

    return () => {
      live = false;
    };
  }, [selected, artifactId]);

  useEffect(() => {
    if (!ready) return;
    frame.current?.contentWindow?.postMessage({ channel: BRIDGE_CHANNEL, type: 'comment-mode', on: commenting }, '*');
  }, [ready, commenting]);

  // Outline the element a thread is about, once the bridge is listening. Waiting
  // for the bridge matters: a reveal asked for before the frame has loaded stays
  // pending here rather than being dropped, because the early return happens
  // before the count is banked.
  useEffect(() => {
    if (!ready || !frame.current?.contentWindow) return;

    const thread = threads.find((candidate) => candidate.id === activeThreadId);
    const anchor = thread?.anchor;

    // This effect runs on every hover and on every reload of the threads. The
    // document may only move for a reveal — somebody pressing the quote to be
    // taken there — so the scroll rides on the count going up, never on the
    // effect merely running.
    const scroll = revealCount > revealed.current;
    revealed.current = revealCount;

    // While a comment is being written, what it is about: the server's answer,
    // which can be the element around the one that was clicked.
    if (preview?.found) {
      const target = { elementId: preview.elementId, path: preview.path };
      frame.current.contentWindow.postMessage({ channel: BRIDGE_CHANNEL, type: 'highlight', target, scroll: false }, '*');
      return;
    }

    frame.current.contentWindow.postMessage(
      anchor && anchor.kind === 'element' && !thread?.anchorLost
        ? {
            channel: BRIDGE_CHANNEL,
            type: 'highlight',
            target: { elementId: anchor.elementId, path: anchor.path },
            scroll,
          }
        : { channel: BRIDGE_CHANNEL, type: 'clear-highlight' },
      // Nothing but an opaque origin to send to, and nothing sent that the
      // frame does not already have.
      '*',
    );
  }, [ready, activeThreadId, revealCount, threads, preview]);

  // A fragment, not a wrapper. The iframe has to stay a direct flex child of the
  // column outside this component: `flex-1` only fills when its flex parent has
  // a height to fill, and an extra div in between is a flex item sized by its
  // content, so the frame silently falls back to an iframe's default 150 pixels.
  // The reader then sees the top strip of the document and blank page below it,
  // with nothing in the console to say why. The composer is positioned `fixed`,
  // so it needs no positioned ancestor here.
  return (
    <>
      <iframe
        ref={frame}
        title={title}
        src={source}
        // Without allow-same-origin the document runs at an opaque origin.
        // That is the whole of the security model here; do not add to it.
        sandbox="allow-scripts"
        referrerPolicy="no-referrer"
        className="w-full flex-1 border-0 bg-white"
      />

      {preview && (
        <ElementComposer
          key={`${preview.found ? preview.path : 'none'}`}
          artifactId={artifactId}
          version={version}
          isArtifactOwner={isArtifactOwner}
          preview={preview}
          onClose={() => {
            setSelected(null);
            setPreview(null);
          }}
          onCommented={() => {
            setSelected(null);
            setPreview(null);
            onNewThread?.();
          }}
        />
      )}
    </>
  );
}

/**
 * The composer for a comment on part of an HTML page.
 *
 * Docked rather than floating next to the selection. The app cannot see where in
 * the frame the reader was looking without the frame telling it, and a stranger's
 * page choosing where the app's own chrome appears is not worth the convenience.
 * What it quotes is the server's answer, never the frame's.
 */
function ElementComposer({
  artifactId,
  version,
  isArtifactOwner,
  preview,
  onClose,
  onCommented,
}: {
  artifactId: string;
  version: number;
  isArtifactOwner: boolean;
  preview: AnchorPreview;
  onClose: () => void;
  onCommented: () => void;
}) {
  const candidates = useMentionCandidates(artifactId, preview.found);

  if (!preview.found) {
    return (
      <div className="oa-pop fixed bottom-4 right-4 z-30 w-[280px] rounded-[--radius-lg] border border-line bg-surface p-2.5 shadow-[--shadow-pop]">
        <p className="mb-2 text-[11.5px] leading-snug text-ink-2">{explainRefusal(preview.reason)}</p>
        <Button tone="ghost" onClick={onClose}>
          Close
        </Button>
      </div>
    );
  }

  return (
    <div data-oa-composer="" className="oa-pop fixed bottom-4 right-4 z-30 w-[280px] rounded-[--radius-lg] border border-line bg-surface p-2.5 shadow-[--shadow-pop]">
      <p className="mb-2 border-l-2 border-accent pl-2 text-[11.5px] leading-snug text-ink-2">
        {preview.snippet.length > 80
          ? `${preview.snippet.slice(0, 80).trimEnd()}…`
          : preview.snippet}
      </p>

      <Composer
        placeholder="Comment on this"
        mentionCandidates={candidates}
        isArtifactOwner={isArtifactOwner}
        onCancel={onClose}
        onSubmit={async (body) => {
          await endpoints.startThread(
            artifactId,
            body,
            { elementId: preview.elementId, path: preview.path },
            version,
          );
          onCommented();
        }}
      />
    </div>
  );
}

/** Why an element cannot be commented on, in words a reader can act on. */
function explainRefusal(reason: string): string {
  switch (reason) {
    case 'no-source-position':
      return 'That part of the page was filled in by the browser rather than written by the author, so a comment cannot hold on to it.';
    case 'repeated-id':
      return 'This page uses the same id twice, so a comment there would not know which one it means.';
    default:
      return 'That part of the page is no longer in the published version. Reload and try again.';
  }
}

/**
 * Markdown, rendered by the server and placed in the page.
 *
 * This HTML has already been through the sanitising pipeline, which drops raw
 * HTML, script, event handlers and javascript: URLs before the string exists.
 * That is what makes putting it in the page acceptable. If the server ever stops
 * sanitising, this line is where it becomes a hole.
 */
function RenderedMarkdown({
  slug,
  artifactId,
  threads,
  activeThreadId,
  revealCount,
  onNewThread,
  canComment,
  commenting = false,
  isArtifactOwner = false,
  publishCta = false,
  editing = false,
  fullSource = false,
  onLeaveEditing,
  leaveGuard,
}: {
  slug: string;
  artifactId: string;
  threads: CommentThread[];
  activeThreadId: string | null;
  /** Goes up each time somebody asks to be taken to a thread's passage. */
  revealCount: number;
  onNewThread?: () => void;
  canComment: boolean;
  commenting?: boolean;
  isArtifactOwner?: boolean;
  publishCta?: boolean;
  editing?: boolean;
  fullSource?: boolean;
  onLeaveEditing?: () => void;
  leaveGuard?: { current: (() => boolean) | null };
}) {
  const [html, setHtml] = useState<string | null>(null);
  const [selected, setSelected] = useState<SelectedPassage | null>(null);
  /** What was clicked while commenting. A null passage is the whole document. */
  const [picked, setPicked] = useState<{ passage: Omit<SelectedPassage, 'rect'> | null; at: { x: number; y: number } } | null>(null);
  const article = useRef<HTMLElement | null>(null);
  /**
   * The same element as `article`, but as state.
   *
   * The editor binds a listener to the article, and a ref cannot tell it when
   * the element arrives: `.current` is null on the first render and filling it
   * in does not re-render anything. Holding it both ways keeps the existing
   * reads synchronous and still wakes the editor when the document appears.
   */
  const [articleElement, setArticleElement] = useState<HTMLElement | null>(null);
  const holdArticle = useCallback((element: HTMLElement | null) => {
    article.current = element;
    setArticleElement(element);
  }, []);
  /** The last reveal acted on, so one press moves the page once. */
  const revealed = useRef(0);
  /**
   * Which version this HTML was rendered from, and the source offsets in it
   * belong to. The editor compares it against the source it loads and refuses
   * to open if the two disagree, because stale offsets edit the wrong text.
   */
  const [renderedVersion, setRenderedVersion] = useState<number | null>(null);

  /**
   * Held steady on purpose.
   *
   * The editor reloads the source when this changes identity. Passed as an
   * inline arrow it would be new on every render of this page, so every
   * unrelated re-render would refetch the document and refill the editor's box,
   * throwing away anything typed into it.
   */
  const reloadDocument = useCallback(() => setReloads((count) => count + 1), []);
  /** Bumped to ask for fresh HTML after a save, when every later offset moved. */
  const [reloads, setReloads] = useState(0);
  /** Editing owns the click; commenting waits until it is off. */
  const commentingAllowed = canComment && !editing;

  /** Which document the HTML on screen belongs to, for telling a reload from a move. */
  const loadedSlug = useRef<string | null>(null);
  /** Where the reader was when a reload started, put back once it lands. */
  const restoreScroll = useRef<number | null>(null);
  /** Counts content fetches, so only the newest one is allowed to paint. */
  const latestFetch = useRef(0);

  useEffect(() => {
    if (loadedSlug.current !== slug) {
      // A different document. Blank the page: there is nothing on screen worth
      // keeping, and the reader expects to arrive at the top of the new one.
      setHtml(null);
      restoreScroll.current = null;
    } else {
      /*
       * The same document coming back, which is what a save asks for.
       *
       * Blanking it here is what threw the reader to the top. `html === null`
       * swaps the article for a spinner, the article unmounts, the scroll
       * container has nothing left to scroll and collapses to zero — so fixing
       * one word two thirds down a long document ended with the title back on
       * screen and the reader hunting for their place.
       *
       * So the old HTML stays up while the new HTML is fetched, and where they
       * were is remembered across the swap. The document is a moment stale
       * rather than absent, which is the better of the two.
       */
      restoreScroll.current = article.current?.closest('.oa-scroll')?.scrollTop ?? null;
    }
    loadedSlug.current = slug;

    /*
     * Which fetch this is, so a slow one cannot overwrite a newer one.
     *
     * Two of these can be in the air at once — switch documents while one is
     * loading, or save twice quickly — and without this the slower response
     * wins simply by arriving last, painting one document's HTML and version
     * onto another's page.
     */
    const fetchId = ++latestFetch.current;

    appFetch(`/a/${encodeURIComponent(slug)}/content`)
      .then(async (response) => {
        if (!response.ok) return null;
        const header = Number(response.headers.get('X-Artifact-Version'));
        const version = Number.isSafeInteger(header) && header > 0 ? header : null;
        return { version, body: await response.text() };
      })
      .then((result) => {
        if (fetchId !== latestFetch.current) return;
        if (result === null) {
          // The document on screen is still the last good one. Keeping it beats
          // replacing a readable page with an empty one over a failed refetch.
          if (loadedSlug.current !== slug) setHtml('');
          return;
        }
        /*
         * The version and the HTML are set together, and they have to be.
         *
         * Setting the version as soon as the headers arrived, while the body
         * was still downloading, left the page showing the OLD document with
         * the NEW version number. The block editor watches that version, so it
         * would fetch the new source, agree that the two matched, and go live
         * against a page whose data-src offsets still belonged to the old
         * text — putting the wrong Markdown in the box and splicing a save over
         * a paragraph nobody touched, with a version the server accepts.
         *
         * Blanking the page used to hide this by unmounting the article, so
         * there was nothing to click. Keeping the old HTML up is what makes
         * setting these two together necessary rather than merely tidy.
         */
        setRenderedVersion(result.version);
        setHtml(result.body);
      })
      .catch(() => {
        if (fetchId !== latestFetch.current) return;
        if (loadedSlug.current !== slug) setHtml('');
      });
  }, [slug, reloads]);

  /*
   * Put the reader back, before the browser paints.
   *
   * useLayoutEffect rather than useEffect on purpose: an effect runs after
   * paint, so the document would be seen at the top for a frame and then jump.
   * This runs between the DOM changing and the frame being drawn, so the page
   * simply never moved.
   */
  useLayoutEffect(() => {
    const target = restoreScroll.current;
    if (target === null || html === null) return;
    restoreScroll.current = null;
    const scroller = article.current?.closest('.oa-scroll');
    if (scroller instanceof HTMLElement) scroller.scrollTop = target;
  }, [html]);

  // Highlight the passage belonging to whichever thread is being touched, so
  // the connection between a remark and the text it is about is visible rather
  // than something the reader has to reconstruct.
  useEffect(() => {
    const element = article.current;
    if (!element || html === null) return;

    element.querySelectorAll('mark[data-oa-anchor]').forEach((mark) => {
      mark.replaceWith(...mark.childNodes);
    });
    element.querySelectorAll('.oa-passage-block').forEach((block) => block.classList.remove('oa-passage-block'));
    element.normalize();

    // Hovering a thread highlights its passage where it is. Only a press on the
    // quote asks to be taken there, and only that may scroll the document.
    const scroll = revealCount > revealed.current;
    revealed.current = revealCount;

    const thread = threads.find((candidate) => candidate.id === activeThreadId);
    if (!thread || thread.anchor.kind !== 'text') return;

    const range = locatePassage(
      element,
      thread.anchor.headingId,
      thread.anchor.snippet,
      thread.anchor.occurrence,
    );
    if (!range) return;

    try {
      const mark = document.createElement('mark');
      mark.dataset.oaAnchor = thread.id;
      mark.className = 'rounded-[2px] bg-accent-wash text-ink';
      range.surroundContents(mark);
      if (scroll) mark.scrollIntoView({ block: 'center', behavior: 'smooth' });
    } catch {
      // surroundContents refuses a range that crosses element boundaries, which
      // happens when a passage spans a link or a bold run. Splitting the DOM is
      // not worth it, so the block holding the passage lights up instead.
      const common = range.commonAncestorContainer;
      const block = common instanceof Element ? common : common.parentElement;
      if (!block || block === element || !element.contains(block)) return;
      block.classList.add('oa-passage-block');
      if (scroll) block.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }
  }, [activeThreadId, revealCount, threads, html]);

  useElementPicker<Omit<SelectedPassage, 'rect'> | null>({
    on: commenting && commentingAllowed,
    root: articleElement,
    find: (target) => {
      const found = article.current && passageAt(article.current, target);
      return found && { element: found.element, what: found.passage };
    },
    onPick: ({ what }, at) => {
      setSelected(null);
      setPicked({ passage: what, at });
    },
    holding: picked !== null,
  });

  const onSelect = useCallback(() => {
    if (!commentingAllowed) return;
    setSelected(article.current ? readSelection(article.current) : null);
  }, [commentingAllowed]);

  // The rendered document, memoised so nothing but its own content ever
  // rebuilds it. React re-applies dangerouslySetInnerHTML whenever it
  // reconciles this element, which wipes and rebuilds the child nodes and
  // collapses any live text selection inside them — so selecting a passage
  // would erase the selection the instant the popover opened, and there would
  // be nothing left to copy. Holding a stable element reference across
  // selection changes makes React skip it entirely; it is rebuilt only when
  // the content itself changes.
  const documentBody = useMemo(
    () => (
      <article
        ref={holdArticle}
        className="prose oa-fade mx-auto w-full max-w-[720px] px-6 py-10"
        onMouseUp={onSelect}
        dangerouslySetInnerHTML={{ __html: html ?? '' }}
      />
    ),
    [html, onSelect, holdArticle],
  );

  if (html === null) return <Loading />;

  return (
    <div className="relative">
      {editing && (
        <BlockEditor
          artifactId={artifactId}
          article={articleElement}
          mode={fullSource ? 'source' : 'blocks'}
          renderedVersion={renderedVersion}
          onReload={reloadDocument}
          onLeave={onLeaveEditing ?? (() => {})}
          leaveGuard={leaveGuard}
        />
      )}

      {/* The rendered document steps aside while the whole source is being edited. */}
      <div hidden={editing && fullSource}>{documentBody}</div>

      {selected && commentingAllowed && (
        <SelectionPopover
          // Keyed on the passage so a fresh selection starts as the small button
          // again, rather than reopening an already-expanded composer elsewhere.
          key={`${selected.headingId}|${selected.occurrence}|${selected.snippet}`}
          artifactId={artifactId}
          isArtifactOwner={isArtifactOwner}
          passage={selected}
          onClose={() => setSelected(null)}
          onCommented={() => {
            setSelected(null);
            window.getSelection()?.removeAllRanges();
            onNewThread?.();
          }}
        />
      )}

      {picked && commentingAllowed && (
        <PassageComposer
          key={`${picked.at.x},${picked.at.y}`}
          artifactId={artifactId}
          isArtifactOwner={isArtifactOwner}
          passage={picked.passage}
          style={{ ...besideClick(picked.at, 280), width: 280 }}
          onClose={() => setPicked(null)}
          onCommented={() => {
            setPicked(null);
            onNewThread?.();
          }}
        />
      )}

      {publishCta && <PublishFooter />}
    </div>
  );
}

/**
 * What appears when somebody highlights a passage.
 *
 * Two stages, on purpose. Highlighting text first shows only a small "Comment"
 * button — nothing that takes focus — so the selection stays live and the reader
 * can still copy it. The composer, which grabs focus into its box the moment it
 * mounts, opens only when that button is pressed. Before this was one stage, and
 * selecting anything to copy dropped you straight into an empty comment box that
 * had already stolen the selection out from under a Cmd-C.
 *
 * Anchored to the selection rather than a fixed corner, because the whole point
 * is that it is about that text. Clamped to the viewport so a selection near an
 * edge does not put it off screen.
 */
function SelectionPopover({
  artifactId,
  isArtifactOwner,
  passage,
  onClose,
  onCommented,
}: {
  artifactId: string;
  isArtifactOwner: boolean;
  passage: SelectedPassage;
  onClose: () => void;
  onCommented: () => void;
}) {
  const [expanded, setExpanded] = useState(false);

  const width = expanded ? 280 : 128;
  const left = Math.min(
    Math.max(8, passage.rect.left + passage.rect.width / 2 - width / 2),
    window.innerWidth - width - 8,
  );
  const top = passage.rect.top + passage.rect.height + 8;

  if (!expanded) {
    return (
      <div className="oa-pop fixed z-20" style={{ top, left, width }}>
        <button
          type="button"
          onClick={() => setExpanded(true)}
          className="flex w-full items-center justify-center gap-1.5 rounded-[--radius-lg] border border-line bg-surface px-2.5 py-1.5 text-[12px] font-medium text-ink-2 shadow-[--shadow-pop] transition-colors hover:text-ink"
        >
          <CommentGlyph />
          Comment
        </button>
      </div>
    );
  }

  return (
    <PassageComposer
      artifactId={artifactId}
      isArtifactOwner={isArtifactOwner}
      passage={passage}
      style={{ top, left, width }}
      onClose={onClose}
      onCommented={onCommented}
    />
  );
}

/** The box for a comment on a passage, or on the whole document. */
function PassageComposer({
  artifactId,
  isArtifactOwner,
  passage,
  style,
  onClose,
  onCommented,
}: {
  artifactId: string;
  isArtifactOwner: boolean;
  passage: Omit<SelectedPassage, 'rect'> | null;
  style: { top: number; left: number; width: number };
  onClose: () => void;
  onCommented: () => void;
}) {
  // Asked for only once somebody is writing, not for every selection made to copy.
  const candidates = useMentionCandidates(artifactId, true);
  const quote = passage?.snippet ?? 'The whole document';

  return (
    <div
      data-oa-composer=""
      className="oa-pop fixed z-30 rounded-[--radius-lg] border border-line bg-surface p-2.5 shadow-[--shadow-pop]"
      style={style}
    >
      <p className="mb-2 border-l-2 border-accent pl-2 text-[11.5px] leading-snug text-ink-2">
        {quote.length > 80 ? `${quote.slice(0, 80).trimEnd()}…` : quote}
      </p>

      <Composer
        placeholder="Comment on this"
        mentionCandidates={candidates}
        isArtifactOwner={isArtifactOwner}
        onCancel={onClose}
        onSubmit={async (body) => {
          await endpoints.startThread(
            artifactId,
            body,
            passage ? { headingId: passage.headingId, snippet: passage.snippet, occurrence: passage.occurrence } : undefined,
          );
          onCommented();
        }}
      />
    </div>
  );
}

function CommentGlyph() {
  return (
    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M2.75 3.25h10.5a1 1 0 0 1 1 1v5.5a1 1 0 0 1-1 1H6.5l-3 2.5v-2.5H2.75a1 1 0 0 1-1-1v-5.5a1 1 0 0 1 1-1Z"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** A doc, live, with everything for working on it together. */
/**
 * The conversation about an artifact.
 *
 * Whether this person may join it comes from the server alongside the artifact.
 * The client could not decide it: seeing who an artifact is shared with is
 * itself something only its owner may do.
 */
function useComments(artifactId: string | null, canComment: boolean) {
  const [threads, setThreads] = useState<CommentThread[]>([]);
  const [loading, setLoading] = useState(true);

  // Which thread is being touched, and how many times somebody has asked to be
  // taken to one. Two different things, deliberately kept apart:
  //
  // Touching a thread lights up the passage it is about. That happens on hover,
  // constantly, and must never move the document — the pointer crosses every
  // card between the page and the reply box, and the threads reload after every
  // comment posted. Scrolling on any of that walks the page away from the
  // reader mid-sentence, which is exactly what it used to do.
  //
  // Going to the passage is a deliberate press. The count is how the document
  // tells one from the other: it only moves when this number goes up.
  const [focus, setFocus] = useState<{ id: string | null; reveal: number }>({
    id: null,
    reveal: 0,
  });

  // The artifact whose threads are wanted now. A slow answer about the one
  // somebody just left must not replace the threads of the one they opened.
  const wanted = useRef(artifactId);
  wanted.current = artifactId;

  const reload = useCallback(() => {
    if (!artifactId) return;

    endpoints
      .comments(artifactId)
      .then((response) => {
        if (wanted.current === artifactId) setThreads(response.threads);
      })
      .catch(() => {
        if (wanted.current === artifactId) setThreads([]);
      })
      .finally(() => {
        if (wanted.current === artifactId) setLoading(false);
      });
  }, [artifactId]);

  // A different artifact starts with no threads, not the last one's.
  useEffect(() => {
    setThreads([]);
    setLoading(true);
  }, [artifactId]);

  useEffect(reload, [reload]);

  // Same thread in, same object out, so a pointer resting on a card does not
  // re-render the page on every mouse event.
  const focusThread = useCallback((id: string | null) => {
    setFocus((current) => (current.id === id ? current : { id, reveal: current.reveal }));
  }, []);

  // The panel starts closed, so the page gets the whole width. It opens itself
  // whenever somebody deliberately goes to a thread (a highlight pressed, a
  // link from a notification) or starts one, since either way they want it.
  const [shown, setShown] = useState(false);

  const revealThread = useCallback((id: string) => {
    setFocus((current) => ({ id, reveal: current.reveal + 1 }));
    setShown(true);
  }, []);

  const reloadAndShow = useCallback(() => {
    reload();
    setShown(true);
  }, [reload]);

  return {
    threads,
    loading,
    canComment,
    activeThreadId: focus.id,
    revealCount: focus.reveal,
    focusThread,
    revealThread,
    reload,
    reloadAndShow,
    shown,
    setShown,
    openCount: threads.filter((thread) => thread.status === 'open').length,
  };
}

/**
 * Focuses the thread named in the URL, once it is actually there.
 *
 * Notification emails and the notifications panel both send people to
 * `?thread=<id>`, which means "you were called here about this one". So it is a
 * reveal, not a hover: the document goes to the passage and the panel goes to
 * the card, the same as pressing the quote.
 *
 * Waiting for the thread to arrive is the whole subtlety. The threads load after
 * the page does, and a reveal asked for while the list is empty resolves to
 * nothing and is spent. So this holds until the id is really in the list, and
 * then fires exactly once — anybody who then hovers another card is not dragged
 * back here.
 */
function useLinkedThread(threads: CommentThread[], revealThread: (threadId: string) => void): void {
  const { search } = useRouter();
  const wanted = search.get('thread');
  const honoured = useRef<string | null>(null);

  useEffect(() => {
    if (!wanted || honoured.current === wanted) return;
    if (!threads.some((thread) => thread.id === wanted)) return;

    honoured.current = wanted;
    revealThread(wanted);
  }, [wanted, threads, revealThread]);
}

/** Loads an artifact by the slug in the URL. */
export function useArtifact(slug: string) {
  const [artifact, setArtifact] = useState<SharedArtifact | null>(null);
  const [missing, setMissing] = useState(false);
  const [expired, setExpired] = useState<ExpiredLink | null>(null);
  const [gate, setGate] = useState<ReaderGateInfo | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let current = true;
    setArtifact(null);
    setMissing(false);
    setExpired(null);
    setGate(null);

    endpoints
      .artifactBySlug(slug)
      .then((loaded) => current && setArtifact(loaded))
      .catch((error: unknown) => {
        if (!current) return;

        // An expired link is the one refusal that says what happened, because
        // the server only ever gives that answer to somebody it used to work
        // for. Everything else is "not found", and "not yours" and "does not
        // exist" are deliberately the same answer, which this screen must not
        // undo by telling them apart.
        const gone = error instanceof ApiError ? error.expiredLink : null;
        // A protected link that this address is not verified for: the gate
        // says what it is, and the content stays on the server.
        const protectedLink = error instanceof ApiError ? error.readerGate : null;
        if (gone) setExpired(gone);
        else if (protectedLink) setGate(protectedLink);
        else setMissing(true);
      });

    return () => {
      current = false;
    };
  }, [slug, attempt]);

  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  return { artifact, setArtifact, missing, expired, gate, retry };
}

/** One function, so a page's effects that depend on a callback do not re-run for a fresh arrow. */
function noop(): void {}

/**
 * While a doc's code loads: the page's own background and nothing else. It is
 * usually there before a spinner could even be noticed, so none is shown.
 */
function DocLoading() {
  return <div className="min-h-full" aria-busy="true" />;
}

function Loading() {
  return (
    <div className="grid h-40 flex-1 place-items-center">
      <Spinner className="text-ink-3" />
    </div>
  );
}

// ---------------------------------------------------------------------------
// The link ran out
// ---------------------------------------------------------------------------

/**
 * What somebody sees when the link they were given has expired.
 *
 * Deliberately not the "not found" page. This person was given this link by
 * somebody and it worked; answering "no such artifact" would read as a broken
 * product and send them to the owner over some other channel to ask what went
 * wrong. It says what happened, who can undo it, and offers to ask them.
 *
 * The server only ever answers this way to somebody the link actually worked
 * for, so nothing here is told to anybody who was not already told it.
 */
export function ExpiredArtifact({ slug, expired }: { slug: string; expired: ExpiredLink }) {
  const [asked, setAsked] = useState(false);
  const [asking, setAsking] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const owner = expired.ownerName ?? expired.ownerEmail;

  async function askForItBack() {
    setAsking(true);
    setProblem(null);
    try {
      await endpoints.requestAccessAgain(slug);
      setAsked(true);
    } catch (error) {
      setProblem(error instanceof ApiError ? error.message : 'That did not work.');
    } finally {
      setAsking(false);
    }
  }

  return (
    <div className="grid flex-1 place-items-center px-6 py-16">
      <div className="w-full max-w-sm text-center">
        <h1 className="text-[15px] font-semibold text-ink">This link has expired</h1>

        <p className="mt-2 text-[13px] leading-relaxed text-ink-2">
          {expired.title ? <span className="text-ink">{expired.title}</span> : 'This artifact'}
          {owner ? <> was shared with you by {owner}. </> : ' was shared with you. '}
          {expired.expiredAt && (
            <>
              Access ended <RelativeTime iso={expired.expiredAt} />.
            </>
          )}
        </p>

        <p className="mt-2 text-[12px] leading-relaxed text-ink-3">
          Nothing has been deleted. {owner ?? 'Whoever shared it'} can turn the link back on.
        </p>

        <div className="mt-5 flex justify-center">
          {asked ? (
            // Deliberately terminal: there is nothing else for them to do here,
            // and a button that stays clickable invites somebody to press it
            // five more times into somebody else's notifications.
            <p className="text-[12.5px] text-ink-2">
              Asked. {owner ?? 'They'} will see it the next time they look.
            </p>
          ) : expired.canRequestAccess ? (
            <Button tone="primary" busy={asking} onClick={() => void askForItBack()}>
              Ask for access again
            </Button>
          ) : (
            <p className="text-[12.5px] text-ink-3">
              Sign in with the address it was shared with to ask for it back.
            </p>
          )}
        </div>

        {problem && <p className="mt-3 text-[12px] text-danger">{problem}</p>}
      </div>
    </div>
  );
}

function ownerOf(artifact: SharedArtifact): string | null {
  return artifact.ownerName ?? artifact.ownerEmail ?? null;
}

function DeleteDialog({
  artifact,
  open,
  onClose,
  onDeleted,
}: {
  artifact: SharedArtifact;
  open: boolean;
  onClose: () => void;
  onDeleted: () => void;
}) {
  const [busy, setBusy] = useState(false);

  async function confirm() {
    setBusy(true);
    try {
      await endpoints.deleteArtifact(artifact.id);
      onDeleted();
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Delete this artifact?"
      // Naming it is what stops somebody deleting the wrong one from a list.
      description={`“${artifact.title}” and its history will be gone, and anybody holding the link will get nothing. This cannot be undone.`}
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
    />
  );
}

/**
 * The comments panel's switch: an icon, with the number of open threads beside
 * it when there are any, so a closed panel still says there is a conversation.
 */
function CommentsToggle({
  conversation,
}: {
  conversation: { shown: boolean; setShown: (update: (shown: boolean) => boolean) => void; openCount: number };
}) {
  const { shown, setShown, openCount } = conversation;
  const label = shown
    ? 'Hide comments'
    : openCount > 0
      ? `Show comments (${openCount} open)`
      : 'Show comments';
  return (
    <Button
      size="sm"
      tone={shown ? 'default' : 'ghost'}
      aria-pressed={shown}
      aria-label={label}
      title={label}
      onClick={() => setShown((open) => !open)}
    >
      <CommentIcon />
      {openCount > 0 && <span className="tabular-nums">{openCount}</span>}
    </Button>
  );
}

function CommentIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M2.5 3.75c0-.69.56-1.25 1.25-1.25h8.5c.69 0 1.25.56 1.25 1.25v6c0 .69-.56 1.25-1.25 1.25H6.5L3.75 13.5V11h0c-.69 0-1.25-.56-1.25-1.25v-6Z"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function TrashIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M2.75 4.25h10.5M6.25 4.25V3a.75.75 0 0 1 .75-.75h2a.75.75 0 0 1 .75.75v1.25M12 4.25 11.5 13a.75.75 0 0 1-.75.7h-5.5a.75.75 0 0 1-.75-.7L4 4.25"
        stroke="currentColor"
        strokeWidth="1.25"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
