/**
 * What the app knows about each artifact type, in one place: how it is badged
 * and drawn, and which of the app's features apply to it. The server has the
 * matching registry of drivers (packages/server/src/types/registry.ts).
 *
 * A type that brings its own page (a doc today, a dashboard next) names its
 * editor and reader here, loaded lazily so their libraries arrive only when
 * one opens. A type without them is drawn from its stored content: Markdown
 * rendered by the server, HTML in a sandboxed frame.
 */

import { lazy, type ComponentType, type LazyExoticComponent } from 'react';
import type { CommentThread } from '@open-artifact/shared';
import type { SharedArtifact } from '../api';

/** What a signed-in person's view of a live artifact is given. */
export interface LiveEditorProps {
  artifact: SharedArtifact;
  person: { id: string; name: string };
  onTitle?: (title: string) => void;
  threads: CommentThread[];
  activeThreadId: string | null;
  revealCount: number;
  canComment: boolean;
  /** Commenting by pointing is on: a click on anything comments on it. */
  commenting: boolean;
  isOwner: boolean;
  onFocusThread: (threadId: string | null) => void;
  onRevealThread: (threadId: string) => void;
  onThreadsChanged: () => void;
  /**
   * What the share dialog may offer, as the content decides it: a sensitive
   * dashboard cannot be made public (the reason is shown). Optional.
   */
  onSharePolicy?: (policy: { publicBlocked: string | null }) => void;
}

/** What somebody reading without an account is given. */
export interface ReaderProps {
  slug: string;
  artifactId: string;
}

export interface ArtifactTypeView {
  type: string;
  /** The one-letter badge in lists. */
  letter: string;
  /** The glyph beside it in search results and links. */
  icon: string;
  /** Its name in a picker. */
  label: string;
  /** Edited live by everybody at once, rather than published and replaced. */
  live: boolean;
  /** The owner edits the stored source in place (the Edit button). */
  sourceEditing: boolean;
  /** The copy and export menu. */
  exports: boolean;
  /** Can be saved as a template. */
  templates: boolean;
  /** The server's AI and connected agents work in it (comments, edit mode). */
  ai: boolean;
  /** A reader without an account sees the discussion beside it. */
  publicDiscussion: boolean;
  /** A live type that a doc's artifact embed may show (others embed only when not live). */
  embeddable?: boolean;
  Editor?: LazyExoticComponent<ComponentType<LiveEditorProps>>;
  Reader?: LazyExoticComponent<ComponentType<ReaderProps>>;
}

const views = new Map<string, ArtifactTypeView>();

export function registerView(view: ArtifactTypeView): void {
  views.set(view.type, view);
}

/** A type this build does not know yet is drawn like a page, and badged as one. */
const UNKNOWN: Omit<ArtifactTypeView, 'type'> = {
  letter: '?',
  icon: '⧉',
  label: '',
  live: false,
  sourceEditing: false,
  exports: false,
  templates: false,
  ai: false,
  publicDiscussion: true,
};

export function viewOf(type: string): ArtifactTypeView {
  return views.get(type) ?? { ...UNKNOWN, type, label: type.toUpperCase() };
}

registerView({
  type: 'markdown',
  letter: 'M',
  icon: '¶',
  label: 'MARKDOWN',
  live: false,
  sourceEditing: true,
  exports: true,
  templates: false,
  ai: false,
  publicDiscussion: true,
});

registerView({
  type: 'html',
  letter: 'H',
  icon: '⧉',
  label: 'HTML',
  live: false,
  sourceEditing: false,
  exports: false,
  templates: false,
  ai: false,
  publicDiscussion: true,
});

registerView({
  type: 'doc',
  letter: 'D',
  icon: '▤',
  label: 'Doc',
  live: true,
  sourceEditing: false,
  exports: true,
  templates: true,
  ai: true,
  // A doc's reading view is the page alone: no comments and no AI reasoning
  // (settled 2026-12-15). Its discussion is for the people it is shared with.
  publicDiscussion: false,
  Editor: lazy(() => import('../doc/LiveDocBody')),
  Reader: lazy(() => import('../doc/DocReader').then((module) => ({ default: module.DocReader }))),
});

registerView({
  type: 'dashboard',
  letter: 'B',
  icon: '▦',
  label: 'Dashboard',
  live: true,
  sourceEditing: false,
  // Its exports (JSON, CSV per dataset and widget) are in the dashboard's own menu.
  exports: false,
  templates: false,
  ai: true,
  // Like a doc: the reading view is the dashboard alone.
  publicDiscussion: false,
  embeddable: true,
  Editor: lazy(() => import('../dashboard/page/DashboardPage')),
  Reader: lazy(() => import('../dashboard/page/DashboardReader')),
});

registerView({
  type: 'deck',
  letter: 'S',
  icon: '▭',
  label: 'Deck',
  live: true,
  sourceEditing: false,
  exports: true,
  templates: true,
  ai: true,
  // Like a doc: the reading view is the slides alone.
  publicDiscussion: false,
  embeddable: true,
  Editor: lazy(() => import('../deck/DeckPage')),
  Reader: lazy(() => import('../deck/DeckReader').then((module) => ({ default: module.DeckReader }))),
});

registerView({
  type: 'sheet',
  letter: 'X',
  icon: '⊞',
  label: 'Spreadsheet',
  live: true,
  sourceEditing: false,
  exports: false,
  templates: false,
  ai: true,
  publicDiscussion: false,
  embeddable: false,
  Editor: lazy(() => import('../sheet/SheetPage')),
  Reader: lazy(() => import('../sheet/SheetReader')),
});

registerView({
  type: 'pdf',
  letter: 'P',
  icon: '◫',
  label: 'PDF',
  live: false,
  sourceEditing: false,
  exports: false,
  templates: false,
  ai: false,
  publicDiscussion: false,
  embeddable: false,
  Editor: lazy(() => import('../pdf/PdfPage')),
  Reader: lazy(() => import('../pdf/PdfReader')),
});
