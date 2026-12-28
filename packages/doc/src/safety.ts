import type { JSONContent } from '@tiptap/core';
import { embedFor } from './directives.js';

/** Link targets a doc may hold. Anything else is dropped, never rendered. */
export const SAFE_LINK_PROTOCOLS = ['http:', 'https:', 'mailto:', 'tel:'] as const;

export function isSafeHref(href: unknown): href is string {
  if (typeof href !== 'string' || href.trim() === '') return false;
  const value = href.trim();
  // Relative links (to another doc or an anchor) stay inside the app.
  if (value.startsWith('/') && !value.startsWith('//')) return true;
  if (value.startsWith('#')) return true;
  try {
    return (SAFE_LINK_PROTOCOLS as readonly string[]).includes(new URL(value).protocol);
  } catch {
    return false;
  }
}

/** A file stored on this server: exactly /api/assets/<id>, nothing after it. */
const STORED_ASSET = /^\/api\/assets\/[\w-]{4,64}$/;

export function isStoredAssetSrc(src: unknown): src is string {
  return typeof src === 'string' && STORED_ASSET.test(src);
}

/** Images may be stored assets or http(s) URLs. */
export function isSafeImageSrc(src: unknown): src is string {
  if (typeof src !== 'string') return false;
  if (src.startsWith('/')) return isStoredAssetSrc(src);
  try {
    const { protocol } = new URL(src);
    return protocol === 'http:' || protocol === 'https:';
  } catch {
    return false;
  }
}

export interface SanitizeReport {
  droppedLinks: number;
  droppedImages: number;
  /** Embeds, media, links to docs and mentions that were unsafe or malformed. */
  droppedBlocks: number;
}

/** Media may be stored assets or https URLs. */
export function isSafeMediaSrc(src: unknown): src is string {
  if (typeof src !== 'string') return false;
  if (src.startsWith('/')) return isStoredAssetSrc(src);
  try {
    return new URL(src).protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * Only a PDF stored here is shown in a frame. A PDF at any other address is
 * someone else's page, and framing it would let a doc show an arbitrary site
 * inside ours, so it is shown as a link instead.
 */
export function isFramablePdfSrc(src: unknown): src is string {
  return isStoredAssetSrc(src);
}

const NEEDS_CONTENT = new Set(['callout', 'toggle', 'column', 'blockquote', 'listItem', 'taskItem', 'tableCell', 'tableHeader']);

/** Artifact ids as the server makes them. */
export const ARTIFACT_ID_PATTERN = /^art_[A-Za-z0-9_-]{4,40}$/;
export const SLUG_PATTERN = /^[A-Za-z0-9_-]{8,64}$/;
export const EMAIL_PATTERN = /^[^\s@()<>]{1,64}@[^\s@()<>]{1,190}\.[^\s@()<>]{2,}$/;

const isHttpUrl = (url: unknown): url is string => {
  if (typeof url !== 'string') return false;
  try {
    const { protocol } = new URL(url);
    return protocol === 'http:' || protocol === 'https:';
  } catch {
    return false;
  }
};

/**
 * Removes unsafe link marks (keeping their text) and unsafe images.
 * Returns the cleaned document and what was removed, so callers can report it.
 */
export function sanitizeDoc(doc: JSONContent): { doc: JSONContent; report: SanitizeReport } {
  const report: SanitizeReport = { droppedLinks: 0, droppedImages: 0, droppedBlocks: 0 };
  const drop = (): null => {
    report.droppedBlocks += 1;
    return null;
  };
  const walk = (node: JSONContent): JSONContent | null => {
    if (node.type === 'image' && !isSafeImageSrc(node.attrs?.src)) {
      report.droppedImages += 1;
      return null;
    }
    const attrs = node.attrs ?? {};
    switch (node.type) {
      case 'embed':
        if (!isHttpUrl(attrs.url)) return drop();
        // Not a provider we frame: keep the link, as a card.
        if (!embedFor(attrs.url)) return { ...node, type: 'bookmark', attrs: { blockId: attrs.blockId ?? null, url: attrs.url, title: null, description: null } };
        break;
      case 'bookmark':
        if (!isHttpUrl(attrs.url)) return drop();
        break;
      case 'video':
      case 'audio':
      case 'file':
      case 'pdf':
        if (!isSafeMediaSrc(attrs.src)) return drop();
        break;
      case 'docLink':
      case 'subPage':
        if (typeof attrs.id !== 'string' || !ARTIFACT_ID_PATTERN.test(attrs.id)) return drop();
        break;
      case 'artifactEmbed':
        if (typeof attrs.id !== 'string' || !ARTIFACT_ID_PATTERN.test(attrs.id)) return drop();
        if (attrs.slug !== null && attrs.slug !== undefined && (typeof attrs.slug !== 'string' || !SLUG_PATTERN.test(attrs.slug))) {
          return { ...node, attrs: { ...attrs, slug: null } };
        }
        break;
      case 'mention':
        // A malformed mention keeps its words as plain text.
        if (typeof attrs.email !== 'string' || !EMAIL_PATTERN.test(attrs.email)) {
          report.droppedBlocks += 1;
          return { type: 'text', text: `@${String(attrs.name ?? attrs.email ?? '')}` };
        }
        break;
      case 'date':
        if (typeof attrs.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(attrs.date)) return drop();
        break;
    }
    const next: JSONContent = { ...node };
    if (node.marks) {
      next.marks = node.marks.filter((mark) => {
        if (mark.type !== 'link') return true;
        if (isSafeHref(mark.attrs?.href)) return true;
        report.droppedLinks += 1;
        return false;
      });
      if (next.marks.length === 0) delete next.marks;
    }
    if (node.content) {
      next.content = node.content.map(walk).filter((n): n is JSONContent => n !== null);
      // A container whose only children were dropped still needs a block inside.
      if (next.content.length === 0 && node.content.length > 0 && NEEDS_CONTENT.has(node.type ?? '')) {
        next.content = [{ type: 'paragraph' }];
      }
    }
    return next;
  };
  return { doc: walk(doc) ?? { type: 'doc', content: [] }, report };
}
