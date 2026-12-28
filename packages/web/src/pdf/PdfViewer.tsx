import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react';
import * as pdfjsLib from 'pdfjs-dist';
import 'pdfjs-dist/web/pdf_viewer.css';
import type { CommentThread, PdfAnchor, PdfAnchorRect, PdfManifest } from '@open-artifact/shared';
import { endpoints } from '../api';
import { Composer, useMentionCandidates } from '../components/Comments';
import { pdfApi } from './api';

// Bundle worker in its own async chunk; only loaded when a PDF artifact opens.
pdfjsLib.GlobalWorkerOptions.workerSrc = new URL('pdfjs-dist/build/pdf.worker.min.mjs', import.meta.url).toString();

export interface PdfViewerProps {
  artifactId: string;
  title: string;
  content: string;
  threads: CommentThread[];
  activeThreadId: string | null;
  revealCount: number;
  canComment: boolean;
  commenting?: boolean;
  blockCopy: boolean;
  onFocusThread: (threadId: string | null) => void;
  onRevealThread: (threadId: string) => void;
  onThreadsChanged: () => void;
}

interface PendingComment {
  page: number;
  mode: 'text' | 'area';
  rects: PdfAnchorRect[];
  snippet: string;
  prefix?: string;
  suffix?: string;
  /** Screen coordinates for the floating composer. */
  clientX: number;
  clientY: number;
}

interface TextSelectionDraft {
  page: number;
  rects: PdfAnchorRect[];
  snippet: string;
  prefix?: string;
  suffix?: string;
  clientX: number;
  clientY: number;
}

function parseManifest(content: string): PdfManifest | null {
  if (!content) return null;
  try {
    const parsed: unknown = JSON.parse(content);
    if (parsed && typeof parsed === 'object' && (parsed as { schema?: unknown }).schema === 1) {
      return parsed as PdfManifest;
    }
  } catch {
    // ignore
  }
  return null;
}

function clamp01(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(1, Math.round(n * 10000) / 10000));
}

function pdfAnchorOf(thread: CommentThread): PdfAnchor | null {
  return thread.anchor.kind === 'pdf' ? thread.anchor : null;
}

function mergeLineRects(rects: PdfAnchorRect[]): PdfAnchorRect[] {
  if (rects.length <= 1) return rects;
  const sorted = [...rects].sort((a, b) => a.y - b.y || a.x - b.x);
  const merged: PdfAnchorRect[] = [];
  for (const r of sorted) {
    const prev = merged[merged.length - 1];
    if (prev && Math.abs(prev.y - r.y) < 0.008 && Math.abs(prev.h - r.h) < 0.012 && r.x <= prev.x + prev.w + 0.015) {
      const right = Math.max(prev.x + prev.w, r.x + r.w);
      const bottom = Math.max(prev.y + prev.h, r.y + r.h);
      prev.x = Math.min(prev.x, r.x);
      prev.y = Math.min(prev.y, r.y);
      prev.w = clamp01(right - prev.x);
      prev.h = clamp01(bottom - prev.y);
    } else {
      merged.push({ ...r });
    }
  }
  return merged.slice(0, 120);
}

export function PdfViewer({
  artifactId,
  title,
  content,
  threads,
  activeThreadId,
  revealCount,
  canComment,
  commenting = false,
  blockCopy,
  onFocusThread,
  onRevealThread,
  onThreadsChanged,
}: PdfViewerProps) {
  const manifest = useMemo(() => parseManifest(content), [content]);
  const [pdfDoc, setPdfDoc] = useState<pdfjsLib.PDFDocumentProxy | null>(null);
  const [pageCount, setPageCount] = useState<number>(manifest?.pageCount ?? 0);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const [currentPage, setCurrentPage] = useState(1);
  const [pageInput, setPageInput] = useState('1');
  const [zoomMode, setZoomMode] = useState<'fit' | 'custom'>('fit');
  const [zoom, setZoom] = useState(1);
  const [rotation, setRotation] = useState(0);
  const [showPagesRail, setShowPagesRail] = useState(false);
  const [pinMode, setPinMode] = useState(false);

  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchHits, setSearchHits] = useState<number[]>([]);
  const [searchHitIndex, setSearchHitIndex] = useState(0);
  const pageTextCache = useRef<Map<number, string>>(new Map());

  const [selectionDraft, setSelectionDraft] = useState<TextSelectionDraft | null>(null);
  const [pendingComment, setPendingComment] = useState<PendingComment | null>(null);
  const [containerWidth, setContainerWidth] = useState(820);

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const pageRefs = useRef<Map<number, HTMLDivElement>>(new Map());
  const mentionCandidates = useMentionCandidates(canComment ? artifactId : null);

  const activePinMode = canComment && (commenting || pinMode);

  // Load PDF document via Range-enabled endpoint.
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setLoadError(null);
    setPdfDoc(null);
    pageTextCache.current.clear();

    const task = pdfjsLib.getDocument({
      url: pdfApi.fileUrl(artifactId),
      withCredentials: true,
    });

    task.promise
      .then((doc) => {
        if (cancelled) {
          void task.destroy();
          return;
        }
        setPdfDoc(doc);
        setPageCount(doc.numPages);
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        const msg = err instanceof Error ? err.message : 'Could not load PDF.';
        setLoadError(msg);
        setLoading(false);
      });

    return () => {
      cancelled = true;
      void task.destroy();
    };
  }, [artifactId]);

  // Track viewport width for "Fit width" zoom.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const update = () => {
      const w = el.clientWidth;
      if (w > 100) setContainerWidth(w);
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Keyboard shortcuts: Cmd/Ctrl+F for search, Escape to exit pin/composer/search.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        setSearchOpen(true);
      } else if (e.key === 'Escape') {
        if (pendingComment) setPendingComment(null);
        else if (selectionDraft) setSelectionDraft(null);
        else if (pinMode) setPinMode(false);
        else if (searchOpen) {
          setSearchOpen(false);
          setSearchQuery('');
          setSearchHits([]);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [pendingComment, selectionDraft, pinMode, searchOpen]);

  const jumpToPage = useCallback((pageNum: number) => {
    const clamped = Math.max(1, Math.min(pageCount || 1, pageNum));
    const el = pageRefs.current.get(clamped);
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
    setCurrentPage(clamped);
    setPageInput(String(clamped));
  }, [pageCount]);

  // Group open PDF threads by page.
  const threadsByPage = useMemo(() => {
    const map = new Map<number, CommentThread[]>();
    for (const thread of threads) {
      if (thread.status !== 'open') continue;
      const anchor = pdfAnchorOf(thread);
      if (!anchor) continue;
      const list = map.get(anchor.page) ?? [];
      list.push(thread);
      map.set(anchor.page, list);
    }
    return map;
  }, [threads]);

  // Scroll to active thread when selected in the Comments sidebar.
  useEffect(() => {
    if (!activeThreadId) return;
    const thread = threads.find((t) => t.id === activeThreadId);
    const anchor = thread ? pdfAnchorOf(thread) : null;
    if (!anchor) return;
    const el = pageRefs.current.get(anchor.page);
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      setCurrentPage(anchor.page);
      setPageInput(String(anchor.page));
    }
  }, [activeThreadId, revealCount, threads]);

  // In-document text search across pages.
  useEffect(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q || !pdfDoc) {
      setSearchHits([]);
      setSearchHitIndex(0);
      return;
    }
    let cancelled = false;
    void (async () => {
      const hits: number[] = [];
      for (let i = 1; i <= pdfDoc.numPages; i++) {
        if (cancelled) return;
        let text = pageTextCache.current.get(i);
        if (text === undefined) {
          try {
            const p = await pdfDoc.getPage(i);
            const tc = await p.getTextContent();
            text = tc.items
              .map((item) => ('str' in item && typeof item.str === 'string' ? item.str : ''))
              .join(' ')
              .toLowerCase();
            pageTextCache.current.set(i, text);
          } catch {
            text = '';
          }
        }
        if (text.includes(q)) hits.push(i);
      }
      if (!cancelled) {
        setSearchHits(hits);
        setSearchHitIndex(0);
        if (hits.length > 0) jumpToPage(hits[0]!);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [searchQuery, pdfDoc, jumpToPage]);

  // Compute effective scale for a page given its base width (in PDF points).
  const scaleForPage = useCallback(
    (baseWidth: number) => {
      if (zoomMode === 'fit') {
        const available = Math.max(320, Math.min(containerWidth - 64, 920));
        return Math.max(0.5, Math.min(2.5, available / baseWidth));
      }
      return zoom;
    },
    [zoomMode, containerWidth, zoom],
  );

  // Track currently visible page on scroll.
  useEffect(() => {
    const root = scrollRef.current;
    if (!root || pageCount === 0) return;
    const observer = new IntersectionObserver(
      (entries) => {
        let bestPage = 0;
        let bestRatio = 0;
        for (const entry of entries) {
          if (entry.intersectionRatio > bestRatio) {
            const num = Number((entry.target as HTMLElement).dataset.pageNumber);
            if (num > 0) {
              bestRatio = entry.intersectionRatio;
              bestPage = num;
            }
          }
        }
        if (bestPage > 0) {
          setCurrentPage(bestPage);
          setPageInput(String(bestPage));
        }
      },
      { root, threshold: [0.1, 0.35, 0.6] },
    );
    for (const el of pageRefs.current.values()) observer.observe(el);
    return () => observer.disconnect();
  }, [pageCount, pdfDoc]);

  const handleTextSelection = useCallback(
    (pageNum: number, pageEl: HTMLDivElement) => {
      if (!canComment || activePinMode) return;
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
        setSelectionDraft(null);
        return;
      }
      const text = sel.toString().replace(/\s+/g, ' ').trim();
      if (!text) {
        setSelectionDraft(null);
        return;
      }
      const range = sel.getRangeAt(0);
      if (!pageEl.contains(range.commonAncestorContainer)) {
        return;
      }
      const pageRect = pageEl.getBoundingClientRect();
      if (pageRect.width <= 0 || pageRect.height <= 0) return;

      const rawRects = Array.from(range.getClientRects());
      const normalized: PdfAnchorRect[] = [];
      for (const r of rawRects) {
        if (r.width < 2 || r.height < 2) continue;
        normalized.push({
          x: clamp01((r.left - pageRect.left) / pageRect.width),
          y: clamp01((r.top - pageRect.top) / pageRect.height),
          w: clamp01(r.width / pageRect.width),
          h: clamp01(r.height / pageRect.height),
        });
      }
      const rects = mergeLineRects(normalized);
      if (rects.length === 0) return;

      const lastRect = rawRects[rawRects.length - 1]!;
      setSelectionDraft({
        page: pageNum,
        rects,
        snippet: text.slice(0, 280),
        clientX: Math.min(window.innerWidth - 140, Math.max(80, lastRect.left + lastRect.width / 2)),
        clientY: Math.max(72, rawRects[0]!.top - 42),
      });
    },
    [canComment, activePinMode],
  );

  const submitPendingComment = useCallback(
    async (body: string) => {
      if (!pendingComment) return;
      const thread = await endpoints.startThread(artifactId, body, {
        pdfPage: pendingComment.page,
        mode: pendingComment.mode,
        rects: pendingComment.rects,
        snippet: pendingComment.snippet,
        ...(pendingComment.prefix ? { prefix: pendingComment.prefix } : {}),
        ...(pendingComment.suffix ? { suffix: pendingComment.suffix } : {}),
      });
      setPendingComment(null);
      setSelectionDraft(null);
      setPinMode(false);
      onThreadsChanged();
      onRevealThread(thread.id);
    },
    [artifactId, pendingComment, onThreadsChanged, onRevealThread],
  );

  const pageNumbers = useMemo(() => Array.from({ length: pageCount }, (_, i) => i + 1), [pageCount]);

  const effectivePercent = useMemo(() => {
    const firstWidth = manifest?.pages[0]?.width ?? 612;
    return Math.round(scaleForPage(firstWidth) * 100);
  }, [manifest, scaleForPage]);

  return (
    <div className="relative flex h-full min-h-0 flex-col bg-bg-subtle">
      {/* Top Viewer Toolbar */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-line bg-surface px-3 py-1.5 text-[12.5px] text-ink-2">
        <div className="flex items-center gap-2">
          <span className="inline-flex items-center gap-1 rounded-[--radius-sm] border border-line bg-bg-subtle px-2 py-0.5 text-[11px] font-medium text-ink-3">
            PDF · Read-only
          </span>

          <button
            type="button"
            onClick={() => setShowPagesRail((v) => !v)}
            className={[
              'rounded-[--radius-sm] px-2 py-1 text-[12px] transition-colors',
              showPagesRail ? 'bg-accent-wash text-accent font-medium' : 'hover:bg-bg-subtle text-ink-2',
            ].join(' ')}
            title="Toggle pages sidebar"
          >
            Pages
          </button>

          {pageCount > 0 && (
            <div className="flex items-center gap-1">
              <button
                type="button"
                disabled={currentPage <= 1}
                onClick={() => jumpToPage(currentPage - 1)}
                className="rounded-[--radius-sm] px-1.5 py-0.5 hover:bg-bg-subtle disabled:opacity-40"
                title="Previous page"
              >
                ‹
              </button>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  const parsed = Number.parseInt(pageInput, 10);
                  if (Number.isFinite(parsed)) jumpToPage(parsed);
                }}
                className="flex items-center gap-1"
              >
                <input
                  type="text"
                  inputMode="numeric"
                  aria-label="Current page"
                  value={pageInput}
                  onChange={(e) => setPageInput(e.target.value)}
                  onBlur={() => setPageInput(String(currentPage))}
                  className="w-10 rounded-[--radius-sm] border border-line bg-surface px-1.5 py-0.5 text-center text-[12px] text-ink focus:border-accent focus:outline-none"
                />
                <span className="text-ink-3">/ {pageCount}</span>
              </form>
              <button
                type="button"
                disabled={currentPage >= pageCount}
                onClick={() => jumpToPage(currentPage + 1)}
                className="rounded-[--radius-sm] px-1.5 py-0.5 hover:bg-bg-subtle disabled:opacity-40"
                title="Next page"
              >
                ›
              </button>
            </div>
          )}
        </div>

        {/* Zoom & Rotate */}
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => {
              const next = Math.max(0.5, Math.round((effectivePercent / 100 - 0.15) * 20) / 20);
              setZoomMode('custom');
              setZoom(next);
            }}
            className="rounded-[--radius-sm] px-2 py-0.5 hover:bg-bg-subtle"
            title="Zoom out"
          >
            −
          </button>
          <button
            type="button"
            onClick={() => {
              setZoomMode('fit');
              setZoom(1);
            }}
            className="min-w-[56px] rounded-[--radius-sm] px-1.5 py-0.5 text-center text-[12px] hover:bg-bg-subtle"
            title="Fit to width"
          >
            {zoomMode === 'fit' ? `Fit (${effectivePercent}%)` : `${effectivePercent}%`}
          </button>
          <button
            type="button"
            onClick={() => {
              const next = Math.min(3, Math.round((effectivePercent / 100 + 0.15) * 20) / 20);
              setZoomMode('custom');
              setZoom(next);
            }}
            className="rounded-[--radius-sm] px-2 py-0.5 hover:bg-bg-subtle"
            title="Zoom in"
          >
            +
          </button>
          <button
            type="button"
            onClick={() => setRotation((r) => (r + 90) % 360)}
            className="ml-1 rounded-[--radius-sm] px-2 py-0.5 hover:bg-bg-subtle"
            title="Rotate 90°"
          >
            ↻
          </button>
        </div>

        {/* Search, Pin Comment, Download */}
        <div className="flex items-center gap-1.5">
          {searchOpen ? (
            <div className="flex items-center gap-1 rounded-[--radius-sm] border border-line bg-bg-subtle px-2 py-0.5">
              <input
                type="text"
                autoFocus
                placeholder="Find in PDF…"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && searchHits.length > 0) {
                    const nextIdx = (searchHitIndex + (e.shiftKey ? -1 : 1) + searchHits.length) % searchHits.length;
                    setSearchHitIndex(nextIdx);
                    jumpToPage(searchHits[nextIdx]!);
                  }
                }}
                className="w-36 bg-transparent text-[12px] text-ink focus:outline-none"
              />
              {searchQuery.trim() && (
                <span className="text-[11px] text-ink-3">
                  {searchHits.length > 0 ? `${searchHitIndex + 1}/${searchHits.length} pg` : '0'}
                </span>
              )}
              <button
                type="button"
                onClick={() => {
                  setSearchOpen(false);
                  setSearchQuery('');
                  setSearchHits([]);
                }}
                className="px-1 text-ink-3 hover:text-ink"
                aria-label="Close search"
              >
                ×
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setSearchOpen(true)}
              className="rounded-[--radius-sm] px-2 py-1 text-[12px] hover:bg-bg-subtle"
              title="Search in PDF (⌘F)"
            >
              Find
            </button>
          )}

          {canComment && (
            <button
              type="button"
              onClick={() => {
                setPinMode((v) => !v);
                setSelectionDraft(null);
              }}
              className={[
                'rounded-[--radius-sm] border px-2.5 py-1 text-[12px] font-medium transition-colors',
                activePinMode
                  ? 'border-accent bg-accent text-white'
                  : 'border-line bg-surface text-ink hover:bg-bg-subtle',
              ].join(' ')}
              title="Click or drag anywhere on a page to pin a comment"
            >
              {activePinMode ? 'Pinning… (Esc)' : 'Pin comment'}
            </button>
          )}

          {!blockCopy && (
            <a
              href={pdfApi.fileUrl(artifactId, { download: true })}
              download={manifest?.filename || `${title}.pdf`}
              className="rounded-[--radius-sm] border border-line bg-surface px-2.5 py-1 text-[12px] text-ink hover:bg-bg-subtle"
            >
              Download
            </a>
          )}
        </div>
      </div>

      {/* Main Content Area: Optional Pages Rail + Virtualized Scroll Canvas */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {showPagesRail && pageCount > 0 && (
          <aside className="w-44 shrink-0 overflow-y-auto border-r border-line bg-surface p-2">
            <p className="px-2 pb-1.5 text-[11px] font-medium uppercase tracking-wide text-ink-3">Pages</p>
            <div className="flex flex-col gap-1">
              {pageNumbers.map((num) => {
                const count = threadsByPage.get(num)?.length ?? 0;
                const isHit = searchHits.includes(num);
                return (
                  <button
                    key={num}
                    type="button"
                    onClick={() => jumpToPage(num)}
                    className={[
                      'flex items-center justify-between rounded-[--radius-sm] px-2.5 py-1.5 text-left text-[12.5px] transition-colors',
                      currentPage === num
                        ? 'bg-accent-wash font-medium text-accent'
                        : 'text-ink-2 hover:bg-bg-subtle',
                    ].join(' ')}
                  >
                    <span className="flex items-center gap-1.5">
                      <span>Page {num}</span>
                      {isHit && <span className="h-1.5 w-1.5 rounded-full bg-amber-500" title="Search match" />}
                    </span>
                    {count > 0 && (
                      <span className="rounded-full bg-amber-100 px-1.5 py-0.2 text-[10.5px] font-medium text-amber-800 dark:bg-amber-900/40 dark:text-amber-300">
                        {count}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </aside>
        )}

        <div
          ref={scrollRef}
          className="relative min-h-0 flex-1 overflow-y-auto px-4 py-6"
          onClick={() => {
            if (!activePinMode) onFocusThread(null);
          }}
        >
          {loading && (
            <div className="flex h-64 items-center justify-center text-[13px] text-ink-3">Loading PDF…</div>
          )}
          {loadError && (
            <div className="mx-auto max-w-md rounded-[--radius] border border-line bg-surface p-5 text-center text-[13px] text-ink-2">
              <p className="font-medium text-ink">Couldn&apos;t display this PDF</p>
              <p className="mt-1 text-ink-3">{loadError}</p>
            </div>
          )}

          {!loading && !loadError && pdfDoc && (
            <div className="mx-auto flex flex-col items-center gap-5">
              {pageNumbers.map((pageNum) => {
                const info = manifest?.pages[pageNum - 1];
                const baseWidth = info?.width ?? 612;
                const baseHeight = info?.height ?? 792;
                const swapped = rotation === 90 || rotation === 270;
                const effBaseW = swapped ? baseHeight : baseWidth;
                const effBaseH = swapped ? baseWidth : baseHeight;
                const scale = scaleForPage(effBaseW);
                const pageThreads = threadsByPage.get(pageNum) ?? [];
                const isSearchHit = searchHits.includes(pageNum);

                return (
                  <PdfPageCanvas
                    key={pageNum}
                    pdfDoc={pdfDoc}
                    pageNumber={pageNum}
                    scale={scale}
                    rotation={rotation}
                    placeholderWidth={Math.round(effBaseW * scale)}
                    placeholderHeight={Math.round(effBaseH * scale)}
                    scrollRoot={scrollRef}
                    threads={pageThreads}
                    activeThreadId={activeThreadId}
                    pinMode={activePinMode}
                    isSearchHit={isSearchHit}
                    registerRef={(el) => {
                      if (el) pageRefs.current.set(pageNum, el);
                      else pageRefs.current.delete(pageNum);
                    }}
                    onTextSelection={handleTextSelection}
                    onAreaSelect={(rect, clientX, clientY) => {
                      setSelectionDraft(null);
                      setPendingComment({
                        page: pageNum,
                        mode: 'area',
                        rects: [rect],
                        snippet: `Page ${pageNum} area`,
                        clientX,
                        clientY,
                      });
                    }}
                    onClickThread={(threadId) => {
                      onRevealThread(threadId);
                    }}
                  />
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* Floating "Comment" pill on text selection */}
      {selectionDraft && !pendingComment && canComment && (
        <div
          className="fixed z-40 -translate-x-1/2"
          style={{ left: selectionDraft.clientX, top: selectionDraft.clientY }}
        >
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              setPendingComment({
                page: selectionDraft.page,
                mode: 'text',
                rects: selectionDraft.rects,
                snippet: selectionDraft.snippet,
                prefix: selectionDraft.prefix,
                suffix: selectionDraft.suffix,
                clientX: selectionDraft.clientX,
                clientY: Math.min(window.innerHeight - 240, selectionDraft.clientY + 36),
              });
              setSelectionDraft(null);
              window.getSelection()?.removeAllRanges();
            }}
            className="rounded-full border border-line bg-ink px-3 py-1 text-[12px] font-medium text-surface shadow-lg transition-transform hover:scale-105"
          >
            Comment
          </button>
        </div>
      )}

      {/* Floating Comment Composer popover */}
      {pendingComment && (
        <div
          className="fixed z-50 w-80 max-w-[calc(100vw-24px)] rounded-[--radius] border border-line bg-surface p-3 shadow-xl"
          style={{
            left: Math.min(window.innerWidth - 336, Math.max(12, pendingComment.clientX - 160)),
            top: Math.min(window.innerHeight - 220, Math.max(64, pendingComment.clientY)),
          }}
          onClick={(e) => e.stopPropagation()}
        >
          <div className="mb-2 flex items-center justify-between text-[11.5px] text-ink-3">
            <span className="truncate font-medium text-ink-2">
              Page {pendingComment.page} · {pendingComment.mode === 'area' ? 'Pinned area' : `"${pendingComment.snippet.slice(0, 48)}"`}
            </span>
            <button
              type="button"
              onClick={() => setPendingComment(null)}
              className="ml-2 text-ink-3 hover:text-ink"
              aria-label="Cancel comment"
            >
              ×
            </button>
          </div>
          <Composer
            placeholder="Add a comment… (@ to mention)"
            mentionCandidates={mentionCandidates}
            onSubmit={submitPendingComment}
            onCancel={() => setPendingComment(null)}
          />
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Virtualized Single Page Renderer + Highlight & Pin Overlay Layer
// ---------------------------------------------------------------------------

interface PdfPageCanvasProps {
  pdfDoc: pdfjsLib.PDFDocumentProxy;
  pageNumber: number;
  scale: number;
  rotation: number;
  placeholderWidth: number;
  placeholderHeight: number;
  scrollRoot: React.RefObject<HTMLDivElement | null>;
  threads: CommentThread[];
  activeThreadId: string | null;
  pinMode: boolean;
  isSearchHit: boolean;
  registerRef: (el: HTMLDivElement | null) => void;
  onTextSelection: (pageNum: number, pageEl: HTMLDivElement) => void;
  onAreaSelect: (rect: PdfAnchorRect, clientX: number, clientY: number) => void;
  onClickThread: (threadId: string) => void;
}

function PdfPageCanvas({
  pdfDoc,
  pageNumber,
  scale,
  rotation,
  placeholderWidth,
  placeholderHeight,
  scrollRoot,
  threads,
  activeThreadId,
  pinMode,
  isSearchHit,
  registerRef,
  onTextSelection,
  onAreaSelect,
  onClickThread,
}: PdfPageCanvasProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const textLayerRef = useRef<HTMLDivElement | null>(null);

  const [inView, setInView] = useState(pageNumber <= 2);
  const [renderedSize, setRenderedSize] = useState<{ w: number; h: number }>({
    w: placeholderWidth,
    h: placeholderHeight,
  });
  const [dragBox, setDragBox] = useState<PdfAnchorRect | null>(null);
  const dragStartRef = useRef<{ x: number; y: number } | null>(null);

  useEffect(() => {
    setRenderedSize({ w: placeholderWidth, h: placeholderHeight });
  }, [placeholderWidth, placeholderHeight]);

  // Virtualize: only render pages within 700px of viewport.
  useEffect(() => {
    const el = containerRef.current;
    const root = scrollRoot.current;
    if (!el || !root) return;
    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];
        if (entry) setInView(entry.isIntersecting);
      },
      { root, rootMargin: '700px 0px' },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [scrollRoot]);

  // Render PDF page canvas + selectable text layer when inView.
  useEffect(() => {
    if (!inView) return;
    let cancelled = false;
    let renderTask: pdfjsLib.RenderTask | null = null;
    let textLayer: pdfjsLib.TextLayer | null = null;

    void (async () => {
      try {
        const page = await pdfDoc.getPage(pageNumber);
        if (cancelled) return;
        const viewport = page.getViewport({ scale, rotation });
        setRenderedSize({ w: Math.round(viewport.width), h: Math.round(viewport.height) });

        const canvas = canvasRef.current;
        if (canvas) {
          const dpr = Math.min(window.devicePixelRatio || 1, 2);
          canvas.width = Math.floor(viewport.width * dpr);
          canvas.height = Math.floor(viewport.height * dpr);
          canvas.style.width = `${viewport.width}px`;
          canvas.style.height = `${viewport.height}px`;
          const ctx = canvas.getContext('2d');
          if (ctx) {
            ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
            renderTask = page.render({ canvasContext: ctx, viewport, canvas });
            await renderTask.promise;
          }
        }
        if (cancelled) return;

        const textDiv = textLayerRef.current;
        if (textDiv) {
          textDiv.innerHTML = '';
          textDiv.style.setProperty('--scale-factor', String(viewport.scale));
          const textContent = await page.getTextContent();
          if (cancelled) return;
          textLayer = new pdfjsLib.TextLayer({
            textContentSource: textContent,
            container: textDiv,
            viewport,
          });
          await textLayer.render();
        }
      } catch {
        // Ignore cancellation errors on rapid zoom/scroll.
      }
    })();

    return () => {
      cancelled = true;
      if (renderTask) renderTask.cancel();
      if (textLayer) textLayer.cancel();
    };
  }, [inView, pdfDoc, pageNumber, scale, rotation]);

  const pointInPage = (e: ReactMouseEvent<HTMLDivElement>) => {
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) return null;
    return {
      x: clamp01((e.clientX - rect.left) / rect.width),
      y: clamp01((e.clientY - rect.top) / rect.height),
    };
  };

  return (
    <div
      ref={(el) => {
        containerRef.current = el;
        registerRef(el);
      }}
      data-page-number={pageNumber}
      className={[
        'relative select-text overflow-hidden rounded-[--radius-sm] bg-white shadow-sm ring-1 transition-shadow',
        isSearchHit ? 'ring-amber-400 ring-2' : 'ring-line',
        pinMode ? 'cursor-crosshair select-none' : '',
      ].join(' ')}
      style={{ width: renderedSize.w, height: renderedSize.h }}
      onMouseUp={() => {
        if (!pinMode && containerRef.current) {
          onTextSelection(pageNumber, containerRef.current);
        }
      }}
      onMouseDown={(e) => {
        if (!pinMode || e.button !== 0) return;
        e.preventDefault();
        const pt = pointInPage(e);
        if (!pt) return;
        dragStartRef.current = pt;
        setDragBox({ x: pt.x, y: pt.y, w: 0, h: 0 });
      }}
      onMouseMove={(e) => {
        if (!pinMode || !dragStartRef.current) return;
        const pt = pointInPage(e);
        if (!pt) return;
        const start = dragStartRef.current;
        setDragBox({
          x: Math.min(start.x, pt.x),
          y: Math.min(start.y, pt.y),
          w: Math.abs(pt.x - start.x),
          h: Math.abs(pt.y - start.y),
        });
      }}
      onMouseUpCapture={(e) => {
        if (!pinMode || !dragStartRef.current) return;
        const start = dragStartRef.current;
        const pt = pointInPage(e) ?? start;
        dragStartRef.current = null;
        const w = Math.abs(pt.x - start.x);
        const h = Math.abs(pt.y - start.y);
        const finalRect: PdfAnchorRect =
          w < 0.015 && h < 0.015
            ? {
                x: clamp01(pt.x - 0.015),
                y: clamp01(pt.y - 0.015),
                w: 0.03,
                h: 0.03,
              }
            : {
                x: Math.min(start.x, pt.x),
                y: Math.min(start.y, pt.y),
                w: clamp01(w),
                h: clamp01(h),
              };
        setDragBox(null);
        onAreaSelect(finalRect, e.clientX, e.clientY);
      }}
    >
      {inView && <canvas ref={canvasRef} className="block" />}

      {/* Selectable PDF.js Text Layer */}
      {inView && !pinMode && (
        <div ref={textLayerRef} className="textLayer pointer-events-auto absolute inset-0" />
      )}

      {/* Existing Highlight & Area-Pin Overlays */}
      <div className="pointer-events-none absolute inset-0 z-10">
        {threads.map((thread) => {
          const anchor = pdfAnchorOf(thread);
          if (!anchor) return null;
          const isActive = thread.id === activeThreadId;
          return anchor.rects.map((rect, idx) => (
            <button
              key={`${thread.id}-${idx}`}
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onClickThread(thread.id);
              }}
              title={anchor.snippet}
              style={{
                left: `${rect.x * 100}%`,
                top: `${rect.y * 100}%`,
                width: `${Math.max(rect.w * 100, 1.8)}%`,
                height: `${Math.max(rect.h * 100, 1.6)}%`,
              }}
              className={[
                'pointer-events-auto absolute rounded-[2px] transition-all',
                anchor.mode === 'area'
                  ? isActive
                    ? 'border-2 border-accent bg-accent/20 shadow-sm'
                    : 'border border-amber-500/80 bg-amber-400/20 hover:bg-amber-400/35'
                  : isActive
                    ? 'bg-accent/30 ring-2 ring-accent'
                    : 'bg-amber-300/40 hover:bg-amber-300/60',
              ].join(' ')}
            />
          ));
        })}

        {/* Active drag-select box while pinning */}
        {dragBox && (
          <div
            style={{
              left: `${dragBox.x * 100}%`,
              top: `${dragBox.y * 100}%`,
              width: `${dragBox.w * 100}%`,
              height: `${dragBox.h * 100}%`,
            }}
            className="absolute rounded-[2px] border-2 border-dashed border-accent bg-accent/15"
          />
        )}
      </div>

      {/* Subtle page number footer chip */}
      <span className="pointer-events-none absolute bottom-2 right-2.5 z-20 rounded bg-black/50 px-1.5 py-0.5 text-[10px] font-medium text-white/90">
        {pageNumber}
      </span>
    </div>
  );
}
