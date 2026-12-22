/**
 * Comments on a dashboard: on a whole widget (the comment button in its
 * header, shown on hover) or on one data point (click a bar, a slice, a
 * point). The threads themselves live in the app's comments margin, like a
 * doc's; this draws the way in, and lights up the widget a thread is about.
 *
 * Anchors (F6): {widgetId} is kind "widget", {widgetId, key} kind "datum".
 * Ids are stable, so a thread finds its widget wherever it moves; a deleted
 * widget leaves the thread detached, which the server records and the margin
 * says.
 */

import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react';
import type { CommentThread } from '@open-artifact/shared';
import type { DashboardStructure, Widget } from '@open-artifact/dashboard';
import { endpoints } from '../../api';
import { Composer, mentionNoteFor, useMentionCandidates } from '../../components/Comments';
import { useElementPicker } from '../../components/pick';
import { useAiStatus } from '../../doc/collab/useAiStatus';

export interface WidgetCommentsOptions {
  artifactId: string;
  structure: DashboardStructure | null;
  threads: CommentThread[];
  activeThreadId: string | null;
  revealCount: number;
  canComment: boolean;
  isOwner: boolean;
  /** A click on anything comments on it, with no menu in between. */
  commenting: boolean;
  /** Clicking a data point comments on it only while reading; editing owns the click. */
  datumClicks: boolean;
  onFocusThread: (threadId: string | null) => void;
  onRevealThread: (threadId: string) => void;
  onThreadsChanged: () => void;
}

type Target = { widgetId: string; key?: string; top: number; left: number; expanded: boolean };

/** The widget (and data point) a thread hangs on, when it is on a dashboard. */
export function widgetAnchorOf(thread: CommentThread): { widgetId: string; key?: string } | null {
  const anchor = thread.anchor as { kind: string; widgetId?: unknown; key?: unknown };
  if ((anchor.kind === 'widget' || anchor.kind === 'datum') && typeof anchor.widgetId === 'string') {
    return { widgetId: anchor.widgetId, ...(anchor.kind === 'datum' && typeof anchor.key === 'string' ? { key: anchor.key } : {}) };
  }
  return null;
}

const label = (widget: Widget | undefined, id: string) => widget?.title?.trim() || (widget ? `${widget.type} ${widget.id}` : id);

function placeBelow(element: Element | null, x?: number, y?: number): { top: number; left: number } {
  const width = 300;
  const box = element?.getBoundingClientRect();
  const top = y !== undefined ? y + 12 : (box?.top ?? 80) + 40;
  const left = x !== undefined ? x - 40 : (box ? box.right - width : 80);
  const maxLeft = (typeof window !== 'undefined' ? window.innerWidth : 1200) - width - 8;
  const maxTop = (typeof window !== 'undefined' ? window.innerHeight : 800) - 220;
  return { top: Math.max(8, Math.min(top, maxTop)), left: Math.max(8, Math.min(left, maxLeft)) };
}

export function useWidgetComments(options: WidgetCommentsOptions) {
  const { artifactId, structure, threads, activeThreadId, revealCount, canComment } = options;
  const [target, setTarget] = useState<Target | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const root = useRef<HTMLDivElement | null>(null);
  const [rootElement, setRootElement] = useState<HTMLDivElement | null>(null);
  const holdRoot = useCallback((element: HTMLDivElement | null) => {
    root.current = element;
    setRootElement(element);
  }, []);
  const ai = useAiStatus();
  const candidates = useMentionCandidates(artifactId, canComment && target?.expanded === true);
  const latest = useRef(options);
  latest.current = options;

  /** Open threads by widget, for the count beside each comment button. */
  const openByWidget = useMemo(() => {
    const map = new Map<string, CommentThread[]>();
    for (const thread of threads) {
      const anchor = widgetAnchorOf(thread);
      if (!anchor || thread.status !== 'open' || thread.anchorLost) continue;
      map.set(anchor.widgetId, [...(map.get(anchor.widgetId) ?? []), thread]);
    }
    return map;
  }, [threads]);

  const openComposer = useCallback((widgetId: string, key?: string, at?: { x: number; y: number }) => {
    const element = root.current?.querySelector(`[data-oa-widget-id="${CSS.escape(widgetId)}"]`) ?? null;
    setTarget({ widgetId, ...(key !== undefined ? { key } : {}), ...placeBelow(element, at?.x, at?.y), expanded: key === undefined });
  }, []);

  useElementPicker<{ widgetId: string; key?: string }>({
    on: options.commenting && canComment,
    root: rootElement,
    find: (at) => {
      const widget = at.closest('[data-oa-widget-id]');
      const widgetId = widget?.getAttribute('data-oa-widget-id');
      if (!widget || !widgetId) return null;
      const datum = at.closest('[data-oa-datum-key]');
      const key = datum?.getAttribute('data-oa-datum-key');
      return datum && key ? { element: datum, what: { widgetId, key } } : { element: widget, what: { widgetId } };
    },
    onPick: ({ what }, at) => setTarget({ ...what, ...placeBelow(null, at.x, at.y), expanded: true }),
    holding: target !== null,
  });

  const renderWidgetChrome = useCallback(
    (widget: Widget): ReactNode => {
      const open = openByWidget.get(widget.id) ?? [];
      if (!canComment && open.length === 0) return null;
      const name = label(widget, widget.id);
      return (
        <span className={`oa-dpage-chrome${open.length ? ' has-threads' : ''}`}>
          {open.length > 0 && (
            <button
              type="button"
              className="oa-dpage-chrome-count"
              title={`${open.length} open comment${open.length === 1 ? '' : 's'}`}
              aria-label={`Show comments on ${name}`}
              onClick={() => latest.current.onRevealThread(open[0]!.id)}
              onMouseEnter={() => latest.current.onFocusThread(open[0]!.id)}
            >
              <CommentGlyph /> {open.length}
            </button>
          )}
          {canComment && (
            <button type="button" className="oa-dpage-chrome-button" aria-label={`Comment on ${name}`} title="Comment on this widget" onClick={() => openComposer(widget.id)}>
              <CommentGlyph /> {open.length ? '' : 'Comment'}
            </button>
          )}
        </span>
      );
    },
    [openByWidget, canComment, openComposer],
  );

  /** A click on a data point offers to comment on it. */
  const onClick = useCallback(
    (event: ReactMouseEvent) => {
      if (!latest.current.canComment || !latest.current.datumClicks) return;
      const element = event.target as Element;
      const datum = element.closest?.('[data-oa-datum-key]');
      const widget = datum?.closest('[data-oa-widget-id]');
      if (!datum || !widget) return;
      const key = datum.getAttribute('data-oa-datum-key') ?? '';
      const widgetId = widget.getAttribute('data-oa-widget-id') ?? '';
      if (!key || !widgetId) return;
      openComposer(widgetId, key, { x: event.clientX, y: event.clientY });
    },
    [openComposer],
  );

  // The widget (and data point) of the thread being touched lights up; a
  // reveal (pressing the quote, a link to the thread) also brings it into view.
  const revealed = useRef(revealCount);
  useEffect(() => {
    const container = root.current;
    if (!container) return;
    container.querySelectorAll('.is-comment-active').forEach((el) => el.classList.remove('is-comment-active'));
    container.querySelectorAll('.is-comment-datum').forEach((el) => el.classList.remove('is-comment-datum'));
    const scroll = revealCount > revealed.current;
    revealed.current = revealCount;
    const thread = threads.find((t) => t.id === activeThreadId);
    const anchor = thread && !thread.anchorLost ? widgetAnchorOf(thread) : null;
    if (!anchor) return;
    const widget = container.querySelector<HTMLElement>(`[data-oa-widget-id="${CSS.escape(anchor.widgetId)}"]`);
    if (!widget) return;
    widget.classList.add('is-comment-active');
    if (anchor.key !== undefined) {
      for (const datum of widget.querySelectorAll<HTMLElement>('[data-oa-datum-key]')) {
        if (datum.getAttribute('data-oa-datum-key') === anchor.key) datum.classList.add('is-comment-datum');
      }
    }
    if (scroll) widget.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
  }, [activeThreadId, revealCount, threads, structure]);

  useEffect(() => {
    if (!note) return;
    const timer = window.setTimeout(() => setNote(null), 3500);
    return () => window.clearTimeout(timer);
  }, [note]);

  // Escape closes the composer.
  useEffect(() => {
    if (!target) return;
    const onKey = (event: KeyboardEvent) => event.key === 'Escape' && setTarget(null);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [target]);

  const widget = target ? structure?.widgets.find((w) => w.id === target.widgetId) : undefined;
  const quote = target ? (target.key !== undefined ? `${label(widget, target.widgetId)}: ${target.key}` : label(widget, target.widgetId)) : '';

  const overlay: ReactNode = (
    <>
      {target && !target.expanded && (
        <div className="oa-dpage-pop is-small" style={{ top: target.top, left: target.left }}>
          <button type="button" className="oa-dpage-pop-offer" onClick={() => setTarget({ ...target, expanded: true })}>
            <CommentGlyph /> Comment on {target.key}
          </button>
          <button type="button" className="oa-dpage-pop-close" aria-label="Close" onClick={() => setTarget(null)}>
            ×
          </button>
        </div>
      )}
      {target?.expanded && (
        <div data-oa-composer="" className="oa-dpage-pop" style={{ top: target.top, left: target.left }} role="dialog" aria-label="Comment">
          <p className="oa-dpage-quote">{quote}</p>
          <Composer
            placeholder={ai.available ? 'Comment, or @AI to ask the AI' : 'Comment'}
            mentionCandidates={candidates}
            assistants={ai.available ? ['AI', 'agent'] : ['agent']}
            isArtifactOwner={options.isOwner}
            onCancel={() => setTarget(null)}
            onSubmit={async (body) => {
              const thread = await endpoints.startThread(artifactId, body, {
                widgetId: target.widgetId,
                ...(target.key !== undefined ? { key: target.key } : {}),
              });
              setNote(mentionNoteFor(thread.mentions));
              setTarget(null);
              latest.current.onThreadsChanged();
              latest.current.onRevealThread(thread.id);
            }}
          />
        </div>
      )}
      {note && (
        <p className="oa-dpage-toast" role="status">
          {note}
        </p>
      )}
    </>
  );

  return { root: holdRoot, renderWidgetChrome, onClick, overlay, openComposer };
}

function CommentGlyph() {
  return (
    <svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M2.75 3.25h10.5a1 1 0 0 1 1 1v5.5a1 1 0 0 1-1 1H6.5l-3 2.5v-2.5H2.75a1 1 0 0 1-1-1v-5.5a1 1 0 0 1 1-1Z"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinejoin="round"
      />
    </svg>
  );
}
