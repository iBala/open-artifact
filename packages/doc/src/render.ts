/**
 * Doc JSON to HTML, for the reading view, public pages and link previews.
 *
 * Written by hand rather than through ProseMirror's DOM serializer, so it runs
 * on the server without a DOM, and so every element and attribute it can emit
 * is listed right here. Pending suggestions are resolved away first: readers
 * see the accepted text.
 */

import type { JSONContent } from '@tiptap/core';
import katex from 'katex';
import { createLowlight, common } from 'lowlight';
import { embedFor } from './directives.js';
import { isSafeHref, isSafeImageSrc, isSafeMediaSrc, isFramablePdfSrc, ARTIFACT_ID_PATTERN } from './safety.js';
import { resolveSuggestions } from './markdown.js';

export interface RenderOptions {
  /** Looks up a linked doc or artifact, for its address and current title. */
  resolve?: (id: string) => { slug: string; title: string } | null;
  /** Where an embed's frame points. The server routes them through its own /embed page. */
  embedSrc?: (url: string) => string;
}

/** The app's own page that frames one allowlisted embed. */
export const embedPagePath = (url: string) => `/embed?url=${encodeURIComponent(url)}`;

export interface Heading {
  id: string;
  level: number;
  text: string;
}

const lowlight = createLowlight(common);

const escape = (text: string) =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

function textOf(node: JSONContent): string {
  if (node.type === 'text') return node.text ?? '';
  if (node.type === 'mention') return `@${String(node.attrs?.name ?? node.attrs?.email ?? '')}`;
  if (node.type === 'date') return String(node.attrs?.date ?? '');
  if (node.type === 'inlineMath') return String(node.attrs?.latex ?? '');
  return (node.content ?? []).map(textOf).join('');
}

/** The anchor id for a block: its stable id when it has one. */
function anchorOf(node: JSONContent, fallback: string): string {
  const id = node.attrs?.blockId;
  return typeof id === 'string' && /^[0-9a-z]{4,32}$/.test(id) ? `b-${id}` : fallback;
}

/** Headings in order, with the anchor each renders under. Feeds contents and ::toc. */
export function headingsOf(json: JSONContent): Heading[] {
  const headings: Heading[] = [];
  let index = 0;
  const walk = (node: JSONContent) => {
    if (node.type === 'heading') {
      const text = textOf(node).trim();
      if (text) headings.push({ id: anchorOf(node, `h-${index}`), level: Number(node.attrs?.level ?? 1), text });
      index += 1;
      return;
    }
    if (node.type === 'toggle' && Number(node.attrs?.level ?? 0) > 0) {
      const text = String(node.attrs?.title ?? '').trim();
      if (text) headings.push({ id: anchorOf(node, `h-${index}`), level: Number(node.attrs?.level), text });
      index += 1;
    }
    (node.content ?? []).forEach(walk);
  };
  walk(json);
  return headings;
}

/** Ids of docs and artifacts this doc links to or embeds. Feeds backlinks. */
export function linkedIdsOf(json: JSONContent): string[] {
  const ids = new Set<string>();
  const walk = (node: JSONContent) => {
    if (node.type === 'docLink' || node.type === 'subPage' || node.type === 'artifactEmbed') {
      const id = node.attrs?.id;
      if (typeof id === 'string' && ARTIFACT_ID_PATTERN.test(id)) ids.add(id);
    }
    (node.content ?? []).forEach(walk);
  };
  walk(json);
  return [...ids];
}

/** Ids of sub-pages, in order. */
export function subPageIdsOf(json: JSONContent): string[] {
  const ids: string[] = [];
  const walk = (node: JSONContent) => {
    if (node.type === 'subPage' && typeof node.attrs?.id === 'string' && ARTIFACT_ID_PATTERN.test(node.attrs.id)) ids.push(node.attrs.id);
    (node.content ?? []).forEach(walk);
  };
  walk(json);
  return ids;
}

export function docToHtml(json: JSONContent, options: RenderOptions = {}): string {
  const doc = resolveSuggestions(json, 'reject');
  // The first heading is the doc's title: a contents list starts after it.
  const titled = doc.content?.[0]?.type === 'heading';
  const headings = headingsOf(doc).slice(titled ? 1 : 0);
  let headingIndex = 0;

  const renderMarks = (text: string, marks: JSONContent['marks']): string => {
    let html = escape(text);
    for (const mark of marks ?? []) {
      const a = mark.attrs ?? {};
      switch (mark.type) {
        case 'bold':
          html = `<strong>${html}</strong>`;
          break;
        case 'italic':
          html = `<em>${html}</em>`;
          break;
        case 'strike':
          html = `<s>${html}</s>`;
          break;
        case 'underline':
          html = `<u>${html}</u>`;
          break;
        case 'code':
          html = `<code>${html}</code>`;
          break;
        case 'highlight':
          html = `<mark data-color="${escape(String(a.color ?? 'yellow'))}">${html}</mark>`;
          break;
        case 'textColor':
          html = `<span data-text-color="${escape(String(a.color ?? 'gray'))}">${html}</span>`;
          break;
        case 'link':
          if (isSafeHref(a.href)) {
            // Trimmed first: " https://x" is still an outside link, and must
            // still get rel and the leaving page.
            const href = String(a.href).trim();
            const external = /^https?:/i.test(href);
            html = `<a href="${escape(href)}"${external ? ' rel="noopener noreferrer nofollow"' : ''}>${html}</a>`;
          }
          break;
        default:
          break;
      }
    }
    return html;
  };

  const children = (node: JSONContent) => (node.content ?? []).map(render).join('');

  const linkCard = (node: JSONContent, kind: string): string => {
    const id = String(node.attrs?.id ?? '');
    const found = options.resolve?.(id) ?? null;
    const title = found?.title ?? (node.attrs?.title as string | null) ?? 'A doc you can’t open';
    const href = found ? `/a/${found.slug}` : null;
    const inner = `<span class="oa-doclink-icon" aria-hidden="true">${kind === 'subPage' ? '▤' : '↗'}</span><span>${escape(title)}</span>`;
    return href
      ? `<a class="oa-doclink" data-kind="${kind}" href="${escape(href)}">${inner}</a>`
      : `<span class="oa-doclink oa-doclink-missing" data-kind="${kind}">${inner}</span>`;
  };

  const katexHtml = (latex: string, displayMode: boolean) => {
    try {
      return katex.renderToString(latex, { displayMode, throwOnError: false, output: 'html', strict: 'ignore', trust: false });
    } catch {
      return `<code>${escape(latex)}</code>`;
    }
  };

  function render(node: JSONContent): string {
    const a = node.attrs ?? {};
    switch (node.type) {
      case 'doc':
        return children(node);
      case 'text':
        return renderMarks(node.text ?? '', node.marks);
      case 'hardBreak':
        return '<br>';
      case 'paragraph':
        return `<p id="${anchorOf(node, '')}">${children(node)}</p>`.replace(' id=""', '');
      case 'heading': {
        const level = Math.min(3, Math.max(1, Number(a.level ?? 1)));
        const anchor = anchorOf(node, `h-${headingIndex}`);
        headingIndex += 1;
        return `<h${level} id="${anchor}">${children(node)}</h${level}>`;
      }
      case 'blockquote':
        return `<blockquote>${children(node)}</blockquote>`;
      case 'bulletList':
        return `<ul>${children(node)}</ul>`;
      case 'orderedList': {
        const start = Number(a.start ?? 1);
        return `<ol${start !== 1 ? ` start="${start}"` : ''}>${children(node)}</ol>`;
      }
      case 'listItem':
        return `<li>${children(node)}</li>`;
      case 'taskList':
        return `<ul class="oa-tasks">${children(node)}</ul>`;
      case 'taskItem':
        return `<li data-checked="${a.checked ? 'true' : 'false'}"><input type="checkbox" disabled${a.checked ? ' checked' : ''}><div>${children(node)}</div></li>`;
      case 'horizontalRule':
        return '<hr>';
      case 'codeBlock': {
        const language = typeof a.language === 'string' ? a.language : '';
        const code = textOf(node);
        if (language === 'mermaid') return `<pre class="oa-mermaid" data-language="mermaid"><code>${escape(code)}</code></pre>`;
        let highlighted = escape(code);
        if (language && lowlight.registered(language)) {
          try {
            highlighted = hastToHtml(lowlight.highlight(language, code));
          } catch {
            // Fall back to plain text.
          }
        }
        return `<pre data-language="${escape(language)}"><code class="hljs${language ? ` language-${escape(language)}` : ''}">${highlighted}</code></pre>`;
      }
      case 'image': {
        if (!isSafeImageSrc(a.src)) return '';
        const width = typeof a.width === 'number' ? ` width="${a.width}"` : '';
        const caption = a.title ? `<figcaption>${escape(String(a.title))}</figcaption>` : '';
        return `<figure class="oa-image" data-align="${escape(String(a.align ?? 'center'))}"><img src="${escape(String(a.src))}" alt="${escape(String(a.alt ?? ''))}"${width} loading="lazy">${caption}</figure>`;
      }
      case 'table':
        return `<div class="oa-table"><table><tbody>${children(node)}</tbody></table></div>`;
      case 'tableRow':
        return `<tr>${children(node)}</tr>`;
      case 'tableHeader':
      case 'tableCell': {
        const tag = node.type === 'tableHeader' ? 'th' : 'td';
        const span = (Number(a.colspan ?? 1) > 1 ? ` colspan="${Number(a.colspan)}"` : '') + (Number(a.rowspan ?? 1) > 1 ? ` rowspan="${Number(a.rowspan)}"` : '');
        return `<${tag}${span}>${children(node)}</${tag}>`;
      }
      case 'callout':
        return `<div class="oa-callout" data-color="${escape(String(a.color ?? 'blue'))}"><span class="oa-callout-emoji" aria-hidden="true">${escape(String(a.emoji ?? '💡'))}</span><div class="oa-callout-body">${children(node)}</div></div>`;
      case 'toggle': {
        const raw = Math.trunc(Number(a.level ?? 0));
        const level = Number.isFinite(raw) && raw >= 1 && raw <= 3 ? raw : 0;
        const title = escape(String(a.title ?? ''));
        const summary = level > 0 ? `<h${level} id="${anchorOf(node, `h-${headingIndex++}`)}">${title}</h${level}>` : title;
        return `<details class="oa-toggle" open><summary>${summary}</summary><div class="oa-toggle-body">${children(node)}</div></details>`;
      }
      case 'columns':
        return `<div class="oa-columns" style="--cols:${(node.content ?? []).length}">${children(node)}</div>`;
      case 'column':
        return `<div class="oa-column">${children(node)}</div>`;
      case 'toc':
        return headings.length
          ? `<nav class="oa-toc" aria-label="Contents"><ul>${headings
              .map((h) => `<li data-level="${h.level - Math.min(...headings.map((x) => x.level)) + 1}"><a href="#${h.id}">${escape(h.text)}</a></li>`)
              .join('')}</ul></nav>`
          : '';
      case 'embed': {
        const target = embedFor(a.url);
        if (!target) return render({ type: 'bookmark', attrs: { url: a.url } });
        return `<div class="oa-embed" data-provider="${escape(target.provider)}" style="--ratio:${(target.aspect * 100).toFixed(2)}%"><iframe src="${escape(options.embedSrc ? options.embedSrc(String(a.url)) : target.src)}" title="${escape(target.provider)}" loading="lazy" sandbox="allow-scripts allow-same-origin allow-popups allow-presentation allow-forms" allow="fullscreen; encrypted-media; picture-in-picture" referrerpolicy="strict-origin-when-cross-origin"></iframe></div>`;
      }
      case 'bookmark': {
        const url = String(a.url ?? '');
        if (!/^https?:\/\//i.test(url)) return '';
        let host = url;
        try {
          host = new URL(url).hostname;
        } catch {
          // keep the raw url
        }
        return `<a class="oa-bookmark" href="${escape(url)}" rel="noopener noreferrer nofollow"><span class="oa-bookmark-title">${escape(String(a.title ?? host))}</span>${a.description ? `<span class="oa-bookmark-desc">${escape(String(a.description))}</span>` : ''}<span class="oa-bookmark-url">${escape(host)}</span></a>`;
      }
      case 'docLink':
      case 'subPage':
        return linkCard(node, node.type);
      case 'artifactEmbed': {
        const found = options.resolve?.(String(a.id ?? '')) ?? null;
        if (!found) return linkCard(node, 'artifactEmbed');
        const height = typeof a.height === 'number' ? a.height : 420;
        return `<div class="oa-artifact-embed"><iframe src="/a/${escape(found.slug)}/content" title="${escape(found.title)}" style="height:${height}px" sandbox="allow-scripts allow-popups allow-forms" loading="lazy"></iframe></div>`;
      }
      case 'video':
      case 'audio':
      case 'file':
      case 'pdf': {
        if (!isSafeMediaSrc(a.src)) return '';
        const src = escape(String(a.src));
        const name = escape(String(a.name ?? 'File'));
        const caption = a.caption ? `<figcaption>${escape(String(a.caption))}</figcaption>` : '';
        if (node.type === 'video') return `<figure class="oa-media"><video src="${src}" controls preload="metadata"></video>${caption}</figure>`;
        if (node.type === 'audio') return `<figure class="oa-media"><audio src="${src}" controls preload="metadata"></audio>${caption}</figure>`;
        if (node.type === 'pdf') {
          // Only our own stored PDFs go in a frame; anywhere else is a link.
          if (!isFramablePdfSrc(a.src)) {
            return `<figure class="oa-media"><a class="oa-file" href="${src}" rel="noopener noreferrer nofollow"><span aria-hidden="true">📄</span> ${name}</a>${caption}</figure>`;
          }
          // No sandbox attribute: Chrome refuses to show a PDF in a sandboxed
          // frame. The source is our own asset route, which serves the file
          // with its sniffed type, so nothing foreign runs in this frame.
          return `<figure class="oa-media oa-pdf"><iframe src="${src}" title="${name}" loading="lazy" referrerpolicy="no-referrer"></iframe>${caption}</figure>`;
        }
        return `<a class="oa-file" href="${src}" download="${name}"><span aria-hidden="true">📎</span> ${name}</a>`;
      }
      case 'blockMath':
        return `<div class="oa-math">${katexHtml(String(a.latex ?? ''), true)}</div>`;
      case 'inlineMath':
        return katexHtml(String(a.latex ?? ''), false);
      case 'mention':
        return `<span class="oa-mention">@${escape(String(a.name ?? a.email ?? ''))}</span>`;
      case 'date':
        return `<time class="oa-date" datetime="${escape(String(a.date ?? ''))}">${escape(String(a.date ?? ''))}</time>`;
      default:
        // Anything unknown keeps its text, never its markup.
        return node.content ? children(node) : '';
    }
  }

  return render(doc);
}

interface HastNode {
  type: string;
  value?: string;
  tagName?: string;
  properties?: { className?: string[] };
  children?: HastNode[];
}

/** lowlight's output is spans with classes only; write exactly that. */
function hastToHtml(node: HastNode): string {
  if (node.type === 'text') return escape(node.value ?? '');
  const inner = (node.children ?? []).map(hastToHtml).join('');
  if (node.type === 'element' && node.tagName === 'span') {
    const classes = (node.properties?.className ?? []).filter((c) => /^hljs-[\w-]+$/.test(c)).join(' ');
    return classes ? `<span class="${classes}">${inner}</span>` : inner;
  }
  return inner;
}
