/**
 * The doc blocks beyond standard Markdown, each with its extended-Markdown
 * syntax (see directives.ts) so the snapshot, agents and the editor agree.
 *
 * These are headless definitions. The web editor adds node views on top
 * through docExtensions({ nodeViews }).
 */

import { Mark, Node, mergeAttributes, type JSONContent } from '@tiptap/core';
import type { MarkdownParseHelpers, MarkdownRendererHelpers, MarkdownToken } from '@tiptap/core';
import { fenceFor, formatAttrs, parseAttrs, readContainer, readLeaf, startOf } from './directives.js';

type Attrs = Record<string, unknown>;

/** Container types, for working out how many colons a fence needs. */
const CONTAINERS = new Set(['callout', 'toggle', 'columns', 'column']);

function containerDepth(node: JSONContent): number {
  let deepest = 0;
  for (const child of node.content ?? []) {
    const below = containerDepth(child) + (CONTAINERS.has(child.type ?? '') ? 1 : 0);
    if (below > deepest) deepest = below;
  }
  return deepest;
}

function renderBlocks(node: JSONContent, h: MarkdownRendererHelpers): string {
  return (node.content ?? [])
    .map((child) => h.renderChildren([child]).replace(/^\n+/, '').replace(/\s+$/, ''))
    .filter((text) => text !== '')
    .join('\n\n');
}

/** Builds the markdown hooks for a `:::name{attrs}` container. */
function container(name: string, toAttrs: (raw: Record<string, string>) => Attrs, fromAttrs: (attrs: Attrs) => Attrs) {
  return {
    markdownTokenizer: {
      name,
      level: 'block' as const,
      start: (src: string) => startOf(src, new RegExp(`(^|\\n):{3,}${name}\\b`)),
      tokenize(src: string, _tokens: MarkdownToken[], lexer: { blockTokens: (s: string) => MarkdownToken[] }) {
        const found = readContainer(src, name);
        if (!found) return undefined;
        return { type: name, raw: found.raw, attrs: found.attrs, tokens: lexer.blockTokens(found.inner) };
      },
    },
    parseMarkdown: (token: MarkdownToken, h: MarkdownParseHelpers) => {
      const children = h.parseChildren(token.tokens ?? []);
      return h.createNode(name, toAttrs((token.attrs ?? {}) as Record<string, string>), children.length ? children : [{ type: 'paragraph' }]);
    },
    renderMarkdown: (node: JSONContent, h: MarkdownRendererHelpers) => {
      const fence = fenceFor(containerDepth(node));
      return `${fence}${name}${formatAttrs(fromAttrs(node.attrs ?? {}))}\n${renderBlocks(node, h)}\n${fence}`;
    },
  };
}

/** Builds the markdown hooks for a `::name{attrs}` leaf. */
function leaf(name: string, directive: string, toAttrs: (raw: Record<string, string>) => Attrs, fromAttrs: (attrs: Attrs) => Attrs) {
  return {
    markdownTokenizer: {
      name,
      level: 'block' as const,
      start: (src: string) => startOf(src, new RegExp(`(^|\\n)::${directive}\\b`)),
      tokenize(src: string) {
        const found = readLeaf(src, directive);
        if (!found) return undefined;
        return { type: name, raw: found.raw, attrs: found.attrs };
      },
    },
    parseMarkdown: (token: MarkdownToken, h: MarkdownParseHelpers) =>
      h.createNode(name, toAttrs((token.attrs ?? {}) as Record<string, string>)),
    renderMarkdown: (node: JSONContent) => `::${directive}${formatAttrs(fromAttrs(node.attrs ?? {}))}`,
  };
}

/** Attributes stored as data-* on a plain element, for copy and paste inside the editor. */
function dataAttributes(names: string[]) {
  return Object.fromEntries(
    names.map((key) => [
      key,
      {
        default: null as unknown,
        parseHTML: (element: HTMLElement) => element.getAttribute(`data-${key.toLowerCase()}`),
        renderHTML: (attributes: Attrs) =>
          attributes[key] === null || attributes[key] === undefined ? {} : { [`data-${key.toLowerCase()}`]: String(attributes[key]) },
      },
    ]),
  );
}

const str = (value: unknown): string | null => (typeof value === 'string' && value !== '' ? value : null);

// ---------------------------------------------------------------------------
// Containers
// ---------------------------------------------------------------------------

export const CALLOUT_COLORS = ['gray', 'blue', 'purple', 'green', 'yellow', 'orange', 'red', 'pink'] as const;

export const Callout = Node.create({
  name: 'callout',
  group: 'block',
  content: 'block+',
  defining: true,
  addAttributes() {
    return dataAttributes(['emoji', 'color']);
  },
  parseHTML: () => [{ tag: 'div[data-type="callout"]' }],
  renderHTML: ({ HTMLAttributes }) => ['div', mergeAttributes(HTMLAttributes, { 'data-type': 'callout' }), 0],
  ...container(
    'callout',
    (raw) => ({ emoji: raw.emoji ?? '💡', color: (CALLOUT_COLORS as readonly string[]).includes(raw.color ?? '') ? raw.color : 'blue' }),
    (attrs) => ({ emoji: attrs.emoji, color: attrs.color }),
  ),
});

/** A toggle list item or, with a level, a toggle heading. The summary is plain text. */
export const Toggle = Node.create({
  name: 'toggle',
  group: 'block',
  content: 'block+',
  defining: true,
  addAttributes() {
    return {
      ...dataAttributes(['title']),
      level: {
        default: 0,
        parseHTML: (element: HTMLElement) => Number(element.getAttribute('data-level') ?? 0),
        renderHTML: (attributes: Attrs) => (attributes.level ? { 'data-level': String(attributes.level) } : {}),
      },
      open: {
        default: true,
        // Open or closed is a reader's view, not part of the document.
        rendered: false,
        keepOnSplit: false,
      },
    };
  },
  parseHTML: () => [{ tag: 'div[data-type="toggle"]' }],
  renderHTML: ({ HTMLAttributes }) => ['div', mergeAttributes(HTMLAttributes, { 'data-type': 'toggle' }), 0],
  ...container(
    'toggle',
    (raw) => ({ title: raw.title ?? '', level: Math.min(3, Math.max(0, Number(raw.level ?? 0) || 0)) }),
    (attrs) => ({ title: attrs.title ?? '', level: attrs.level || null }),
  ),
});

export const Columns = Node.create({
  name: 'columns',
  group: 'block',
  content: 'column{2,5}',
  defining: true,
  isolating: true,
  parseHTML: () => [{ tag: 'div[data-type="columns"]' }],
  renderHTML: ({ HTMLAttributes }) => ['div', mergeAttributes(HTMLAttributes, { 'data-type': 'columns' }), 0],
  ...(() => {
    const hooks = container('columns', () => ({}), () => ({}));
    return {
      ...hooks,
      parseMarkdown: (token: MarkdownToken, h: MarkdownParseHelpers) => {
        let columns = h.parseChildren(token.tokens ?? []).filter((child) => child.type === 'column');
        // Content written straight inside :::columns becomes one column.
        if (columns.length === 0) columns = [{ type: 'column', content: [{ type: 'paragraph' }] }];
        while (columns.length < 2) columns.push({ type: 'column', content: [{ type: 'paragraph' }] });
        return h.createNode('columns', {}, columns.slice(0, 5));
      },
    };
  })(),
});

export const Column = Node.create({
  name: 'column',
  content: 'block+',
  isolating: true,
  parseHTML: () => [{ tag: 'div[data-type="column"]' }],
  renderHTML: ({ HTMLAttributes }) => ['div', mergeAttributes(HTMLAttributes, { 'data-type': 'column' }), 0],
  ...container('column', () => ({}), () => ({})),
});

// ---------------------------------------------------------------------------
// Leaves
// ---------------------------------------------------------------------------

function leafNode(name: string, directive: string, attrNames: string[], toAttrs: (raw: Record<string, string>) => Attrs) {
  return Node.create({
    name,
    group: 'block',
    atom: true,
    selectable: true,
    draggable: true,
    addAttributes() {
      return dataAttributes(attrNames);
    },
    parseHTML: () => [{ tag: `div[data-type="${name}"]` }],
    renderHTML: ({ HTMLAttributes }) => ['div', mergeAttributes(HTMLAttributes, { 'data-type': name })],
    ...leaf(name, directive, toAttrs, (attrs) => Object.fromEntries(attrNames.map((key) => [key, attrs[key]]))),
  });
}

/** A live table of contents, built from the doc's headings when shown. */
export const TableOfContents = leafNode('toc', 'toc', [], () => ({}));

/** A framed embed. Only allowlisted providers frame; see embedFor. */
export const Embed = leafNode('embed', 'embed', ['url'], (raw) => ({ url: str(raw.url) }));

/** A link card. Title and description are filled in when the link is first added. */
export const Bookmark = leafNode('bookmark', 'bookmark', ['url', 'title', 'description'], (raw) => ({
  url: str(raw.url),
  title: str(raw.title),
  description: str(raw.description),
}));

/** A link to another doc, shown as a card with its current title. */
export const DocLink = leafNode('docLink', 'doc', ['id', 'title'], (raw) => ({ id: str(raw.id), title: str(raw.title) }));

/** A sub-page: a doc nested under this one. Shown like a link, and in the sidebar. */
export const SubPage = leafNode('subPage', 'page', ['id', 'title'], (raw) => ({ id: str(raw.id), title: str(raw.title) }));

/** Another artifact, live and sandboxed. */
export const ArtifactEmbed = leafNode('artifactEmbed', 'artifact', ['id', 'slug', 'height'], (raw) => ({
  id: str(raw.id),
  slug: str(raw.slug),
  height: raw.height && /^\d{2,4}$/.test(raw.height) ? Number(raw.height) : null,
}));

const mediaAttrs = (raw: Record<string, string>) => ({
  src: str(raw.src),
  name: str(raw.name),
  caption: str(raw.caption),
  size: raw.size && /^\d+$/.test(raw.size) ? Number(raw.size) : null,
});
export const Video = leafNode('video', 'video', ['src', 'name', 'caption', 'size'], mediaAttrs);
export const Audio = leafNode('audio', 'audio', ['src', 'name', 'caption', 'size'], mediaAttrs);
export const FileBlock = leafNode('file', 'file', ['src', 'name', 'caption', 'size'], mediaAttrs);
export const Pdf = leafNode('pdf', 'pdf', ['src', 'name', 'caption', 'size'], mediaAttrs);

// ---------------------------------------------------------------------------
// Inline
// ---------------------------------------------------------------------------

/** `@[Name](email)`: a person, by the email they sign in with. */
export const Mention = Node.create({
  name: 'mention',
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,
  addAttributes() {
    return dataAttributes(['email', 'name']);
  },
  parseHTML: () => [{ tag: 'span[data-type="mention"]' }],
  renderHTML: ({ node, HTMLAttributes }) => [
    'span',
    mergeAttributes(HTMLAttributes, { 'data-type': 'mention' }),
    `@${(node.attrs.name as string | null) ?? (node.attrs.email as string | null) ?? ''}`,
  ],
  renderText: ({ node }) => `@${(node.attrs.name as string | null) ?? (node.attrs.email as string | null) ?? ''}`,
  markdownTokenizer: {
    name: 'mention',
    level: 'inline',
    start: (src: string) => src.indexOf('@['),
    tokenize(src: string) {
      const match = /^@\[([^\]\n]{1,80})\]\(([^()\s]{3,254})\)/.exec(src);
      if (!match) return undefined;
      return { type: 'mention', raw: match[0], name: match[1], email: match[2] };
    },
  },
  parseMarkdown: (token: MarkdownToken, h: MarkdownParseHelpers) =>
    h.createNode('mention', { name: token.name as string, email: token.email as string }),
  renderMarkdown: (node: JSONContent) => {
    const name = String(node.attrs?.name ?? node.attrs?.email ?? '').replace(/[[\]]/g, '');
    return `@[${name}](${String(node.attrs?.email ?? '')})`;
  },
});

/** `@date(2026-12-20)`: a date, shown in the reader's own format. */
export const DateChip = Node.create({
  name: 'date',
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,
  addAttributes() {
    return dataAttributes(['date']);
  },
  parseHTML: () => [{ tag: 'span[data-type="date"]' }],
  renderHTML: ({ node, HTMLAttributes }) => [
    'span',
    mergeAttributes(HTMLAttributes, { 'data-type': 'date' }),
    String(node.attrs.date ?? ''),
  ],
  renderText: ({ node }) => String(node.attrs.date ?? ''),
  markdownTokenizer: {
    name: 'date',
    level: 'inline',
    start: (src: string) => src.indexOf('@date('),
    tokenize(src: string) {
      const match = /^@date\((\d{4}-\d{2}-\d{2})\)/.exec(src);
      if (!match) return undefined;
      return { type: 'date', raw: match[0], date: match[1] };
    },
  },
  parseMarkdown: (token: MarkdownToken, h: MarkdownParseHelpers) => h.createNode('date', { date: token.date as string }),
  renderMarkdown: (node: JSONContent) => `@date(${String(node.attrs?.date ?? '')})`,
});

export const TEXT_COLORS = ['gray', 'brown', 'orange', 'yellow', 'green', 'blue', 'purple', 'pink', 'red'] as const;

/** `:color[text]{color=red}`: coloured text, from a fixed palette that works in both themes. */
export const TextColor = Mark.create({
  name: 'textColor',
  addAttributes() {
    return dataAttributes(['color']);
  },
  parseHTML: () => [{ tag: 'span[data-text-color]', getAttrs: (el) => ({ color: (el as HTMLElement).getAttribute('data-text-color') }) }],
  renderHTML: ({ HTMLAttributes }) => [
    'span',
    { 'data-text-color': (HTMLAttributes['data-color'] as string | undefined) ?? 'gray' },
    0,
  ],
  markdownTokenizer: {
    name: 'textColor',
    level: 'inline',
    start: (src: string) => src.indexOf(':color['),
    tokenize(src: string, _tokens: MarkdownToken[], lexer: { inlineTokens: (s: string) => MarkdownToken[] }) {
      const match = /^:color\[((?:[^[\]\\]|\\.)+)\]\{([^}\n]*)\}/.exec(src);
      if (!match) return undefined;
      const color = parseAttrs(match[2]).color;
      if (!color || !(TEXT_COLORS as readonly string[]).includes(color)) return undefined;
      return { type: 'textColor', raw: match[0], color, tokens: lexer.inlineTokens(match[1]!) };
    },
  },
  parseMarkdown: (token: MarkdownToken, h: MarkdownParseHelpers) =>
    h.applyMark('textColor', h.parseInline(token.tokens ?? []), { color: token.color }),
  renderMarkdown: (node: JSONContent, h: MarkdownRendererHelpers) =>
    `:color[${h.renderChildren(node)}]{color=${String(node.attrs?.color ?? 'gray')}}`,
});

export { str as nonEmptyString };
