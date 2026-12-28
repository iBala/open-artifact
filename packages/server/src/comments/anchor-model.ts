/**
 * Comment anchors any type can use.
 *
 * A thread's place is stored as `{kind, target, data}`:
 *
 *   kind    document | heading | element | block | widget | datum | slide
 *   target  the stable id the thread hangs on: a heading id (Markdown), an
 *           element id (HTML), a block id (doc), a widget id (dashboard),
 *           an object or slide id (deck).
 *           Empty when there is none (a document comment, a passage before
 *           the first heading, an HTML element with no id).
 *   data    JSON for that kind: the quote, its occurrence, an element's path,
 *           a range inside a block, a data point's key.
 *
 * The API keeps answering with the shapes clients already know (see Anchor in
 * anchors.ts): toStored and fromStored are the only places that translate.
 * Each type's driver says which kinds it accepts and re-finds them after its
 * content changes (AnchorResolver).
 */

import { relocate, type Anchor, type TextAnchor } from './anchors.js';
import { relocateElement, type ElementAnchor } from './html-source.js';
import type { PdfAnchor, PdfAnchorRect } from '@open-artifact/shared';

export const ANCHOR_KINDS = ['document', 'heading', 'element', 'block', 'widget', 'datum', 'slide', 'pdf'] as const;
export type AnchorKind = (typeof ANCHOR_KINDS)[number];

export interface StoredAnchor {
  kind: AnchorKind;
  target: string;
  data: Record<string, unknown>;
}

/** A comment on one widget of a dashboard. */
export interface WidgetAnchor {
  kind: 'widget';
  widgetId: string;
  snippet: string;
}

/** A comment on one data point of a widget, by the point's key. */
export interface DatumAnchor {
  kind: 'datum';
  widgetId: string;
  key: string;
  snippet: string;
}

/** A comment on a slide, or on one object of it. */
export interface SlideAnchor {
  kind: 'slide';
  slideId: string;
  elementId: string | null;
  snippet: string;
}

/** Every anchor the API can answer with. */
export type AnyAnchor = Anchor | WidgetAnchor | DatumAnchor | SlideAnchor | PdfAnchor;

/** How a type's driver treats comment anchors. */
export interface AnchorResolver {
  /** The kinds a thread on this type may have. 'document' is always among them. */
  kinds: readonly AnchorKind[];
  /**
   * After the content was replaced (a re-publish, an idle version of a doc):
   * whether a positioned thread is still there, whether what it is about
   * changed under it, and its refreshed anchor when the type keeps one up to
   * date. Kinds the type has no content for are reported lost, never deleted,
   * so a later version can bring them back.
   */
  relocate(anchor: StoredAnchor, content: string): { found: boolean; drifted: boolean; anchor?: StoredAnchor };
}

export const DOCUMENT_STORED: StoredAnchor = { kind: 'document', target: '', data: {} };

function str(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function numOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** The stored form of an anchor as the API describes it. */
export function toStored(anchor: AnyAnchor): StoredAnchor {
  switch (anchor.kind) {
    case 'text':
      return {
        kind: 'heading',
        target: anchor.headingId ?? '',
        data: { snippet: anchor.snippet, occurrence: anchor.occurrence },
      };
    case 'element':
      return {
        kind: 'element',
        target: anchor.elementId ?? '',
        data: { snippet: anchor.snippet, path: anchor.path, tag: anchor.tag, text: anchor.text },
      };
    case 'block':
      return {
        kind: 'block',
        target: anchor.blockId,
        data: { snippet: anchor.snippet, from: anchor.from, to: anchor.to },
      };
    case 'widget':
      return { kind: 'widget', target: anchor.widgetId, data: { snippet: anchor.snippet } };
    case 'datum':
      return { kind: 'datum', target: anchor.widgetId, data: { key: anchor.key, snippet: anchor.snippet } };
    case 'slide':
      // Hung on the object when there is one, so the thread is lost only with it.
      return { kind: 'slide', target: anchor.elementId ?? anchor.slideId, data: { slideId: anchor.slideId, snippet: anchor.snippet } };
    case 'pdf':
      return {
        kind: 'pdf',
        target: String(anchor.page),
        data: {
          page: anchor.page,
          mode: anchor.mode,
          rects: anchor.rects,
          snippet: anchor.snippet,
          ...(anchor.prefix ? { prefix: anchor.prefix } : {}),
          ...(anchor.suffix ? { suffix: anchor.suffix } : {}),
        },
      };
    default:
      return DOCUMENT_STORED;
  }
}

/** The anchor as the API describes it, from its stored form. */
export function fromStored(stored: StoredAnchor): AnyAnchor {
  const { data } = stored;
  switch (stored.kind) {
    case 'heading':
      return {
        kind: 'text',
        headingId: stored.target === '' ? null : stored.target,
        snippet: str(data.snippet),
        occurrence: numOrNull(data.occurrence) ?? 0,
      };
    case 'element':
      return {
        kind: 'element',
        elementId: stored.target === '' ? null : stored.target,
        path: str(data.path),
        tag: str(data.tag),
        text: str(data.text),
        snippet: str(data.snippet),
      };
    case 'block':
      return {
        kind: 'block',
        blockId: stored.target,
        from: numOrNull(data.from),
        to: numOrNull(data.to),
        snippet: str(data.snippet),
      };
    case 'widget':
      return { kind: 'widget', widgetId: stored.target, snippet: str(data.snippet) };
    case 'datum':
      return { kind: 'datum', widgetId: stored.target, key: str(data.key), snippet: str(data.snippet) };
    case 'slide': {
      const slideId = str(data.slideId) || stored.target;
      return { kind: 'slide', slideId, elementId: stored.target === slideId ? null : stored.target, snippet: str(data.snippet) };
    }
    case 'pdf': {
      const page = numOrNull(data.page) ?? (Number.parseInt(stored.target, 10) || 1);
      const mode = data.mode === 'area' ? 'area' : 'text';
      const rawRects = Array.isArray(data.rects) ? data.rects : [];
      const rects: PdfAnchorRect[] = [];
      for (const r of rawRects) {
        if (!r || typeof r !== 'object') continue;
        const rect = r as Record<string, unknown>;
        const x = numOrNull(rect.x);
        const y = numOrNull(rect.y);
        const w = numOrNull(rect.w);
        const h = numOrNull(rect.h);
        if (x !== null && y !== null && w !== null && h !== null) {
          rects.push({ x, y, w, h });
        }
      }
      const prefix = str(data.prefix);
      const suffix = str(data.suffix);
      return {
        kind: 'pdf',
        page,
        mode,
        rects,
        snippet: str(data.snippet),
        ...(prefix ? { prefix } : {}),
        ...(suffix ? { suffix } : {}),
      };
    }
    default:
      return { kind: 'document' };
  }
}

/** Reads the stored columns, tolerating anything odd as a document anchor. */
export function parseStored(kind: string, target: string | null, data: string | null): StoredAnchor {
  if (!(ANCHOR_KINDS as readonly string[]).includes(kind)) return DOCUMENT_STORED;
  let parsed: Record<string, unknown> = {};
  if (data) {
    try {
      const value: unknown = JSON.parse(data);
      if (typeof value === 'object' && value !== null && !Array.isArray(value)) parsed = value as Record<string, unknown>;
    } catch {
      // A corrupt blob reads as no data; the kind and target still hold.
    }
  }
  return { kind: kind as AnchorKind, target: target ?? '', data: parsed };
}

/** A quoted passage under a heading, found again in new Markdown. */
export function relocateHeading(anchor: StoredAnchor, markdown: string): { found: boolean; drifted: boolean } {
  const text = fromStored(anchor) as TextAnchor;
  return { found: relocate(markdown, text).found, drifted: false };
}

/**
 * An HTML element found again in new source. Its words are refreshed every
 * time the match holds, so a version that later drops the id can still be
 * matched by path against what the element says now.
 */
export function relocateHtmlElement(
  anchor: StoredAnchor,
  html: string,
): { found: boolean; drifted: boolean; anchor?: StoredAnchor } {
  const moved = relocateElement(html, fromStored(anchor) as ElementAnchor);
  if (!moved.found) return { found: false, drifted: false };
  return {
    found: true,
    drifted: moved.drifted,
    anchor: {
      ...anchor,
      data: { ...anchor.data, path: moved.anchor.path, tag: moved.anchor.tag, text: moved.anchor.text },
    },
  };
}

/** The positioned kinds re-checked against text content after a re-publish. */
export const TEXT_POSITIONED_KINDS: readonly AnchorKind[] = ['heading', 'element'];

/** The positioned kinds re-checked against a live document's ids. */
export const LIVE_POSITIONED_KINDS: readonly AnchorKind[] = ['block', 'widget', 'datum', 'slide'];
