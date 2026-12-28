import { Extension, type AnyExtension, type NodeViewRenderer, type JSONContent } from '@tiptap/core';
import type { MarkdownParseHelpers, MarkdownToken } from '@tiptap/core';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { Fragment, Slice, type Node as PMNode, type Schema } from '@tiptap/pm/model';
import { Mapping } from '@tiptap/pm/transform';
import StarterKit from '@tiptap/starter-kit';
import { TaskList, TaskItem } from '@tiptap/extension-list';
import { TableKit } from '@tiptap/extension-table';
import Image from '@tiptap/extension-image';
import Highlight from '@tiptap/extension-highlight';
import { BlockMath, InlineMath } from '@tiptap/extension-mathematics';
import { CodeBlockLowlight } from '@tiptap/extension-code-block-lowlight';
import { createLowlight, common } from 'lowlight';
import {
  ArtifactEmbed,
  Audio,
  Bookmark,
  Callout,
  Column,
  Columns,
  DateChip,
  DocLink,
  Embed,
  FileBlock,
  Mention,
  Pdf,
  SubPage,
  TableOfContents,
  TextColor,
  Toggle,
  Video,
} from './blocks.js';
import { formatAttrs, readLeaf, startOf, parseAttrs } from './directives.js';
import { EmojiShortcodes } from './emoji.js';
import { ySyncPluginKey, yUndoPluginKey } from '@tiptap/y-tiptap';
import { BLOCK_ID_PATTERN, newBlockId } from './ids.js';
import {
  ARTIFACT_ID_PATTERN,
  EMAIL_PATTERN,
  SLUG_PATTERN,
  isSafeHref,
  isSafeImageSrc,
  isSafeMediaSrc,
} from './safety.js';
import { SuggestInsert, SuggestDelete } from './suggest/marks.js';

/** Block types that carry a stable `blockId` when they sit at the top level. */
export const BLOCK_TYPES = [
  'paragraph',
  'heading',
  'bulletList',
  'orderedList',
  'taskList',
  'blockquote',
  'codeBlock',
  'horizontalRule',
  'image',
  'table',
  'callout',
  'toggle',
  'columns',
  'toc',
  'embed',
  'bookmark',
  'docLink',
  'subPage',
  'artifactEmbed',
  'video',
  'audio',
  'file',
  'pdf',
  'blockMath',
] as const;

const blockIdKey = new PluginKey('blockId');

/**
 * Adds the `blockId` attribute, and in an editor keeps top-level ids present
 * and unique (splitting a paragraph copies its attributes, so the new half
 * would otherwise share the id). Remote Yjs changes are left alone: the
 * client that made them already assigned ids.
 */
const PASTE_NEEDS_CONTENT = new Set([
  'callout',
  'toggle',
  'column',
  'blockquote',
  'listItem',
  'taskItem',
  'tableCell',
  'tableHeader',
]);

function isHttpPasteUrl(url: unknown): url is string {
  if (typeof url !== 'string') return false;
  try {
    const { protocol } = new URL(url);
    return protocol === 'http:' || protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * Strips copied `blockId`s and drops links/images/blocks that the server's
 * `sanitizeDoc()` would later reject. Doing this at paste time prevents two
 * Yjs undo bugs:
 *  1) Pasted blocks stealing an existing block's `blockId` and mutating an
 *     untouched block below.
 *  2) The server's `settle()` pushing a remote `'server:sanitize'` rewrite
 *     mid-edit, which scrambles the local Y.UndoManager stack.
 */
export function sanitizePastedSlice(slice: Slice, schema: Schema): Slice {
  const walkNode = (node: PMNode): PMNode | null => {
    const name = node.type.name;
    const attrs = node.attrs as Record<string, unknown>;

    if (name === 'image' && !isSafeImageSrc(attrs.src)) return null;
    if ((name === 'video' || name === 'audio' || name === 'file' || name === 'pdf') && !isSafeMediaSrc(attrs.src)) {
      return null;
    }
    if ((name === 'embed' || name === 'bookmark') && !isHttpPasteUrl(attrs.url)) return null;
    if ((name === 'docLink' || name === 'subPage') && (typeof attrs.id !== 'string' || !ARTIFACT_ID_PATTERN.test(attrs.id))) {
      return null;
    }
    if (name === 'artifactEmbed' && (typeof attrs.id !== 'string' || !ARTIFACT_ID_PATTERN.test(attrs.id))) {
      return null;
    }
    if (name === 'date' && (typeof attrs.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(attrs.date))) {
      return null;
    }
    if (name === 'mention' && (typeof attrs.email !== 'string' || !EMAIL_PATTERN.test(attrs.email))) {
      const fallback = `@${String(attrs.name ?? attrs.email ?? '')}`;
      return fallback.length > 1 ? schema.text(fallback) : null;
    }

    const nextMarks = node.marks.filter((mark) => mark.type.name !== 'link' || isSafeHref(mark.attrs?.href));
    const marksChanged = nextMarks.length !== node.marks.length;

    let nextAttrs = attrs;
    let attrsChanged = false;
    if ('blockId' in attrs && attrs.blockId !== null) {
      nextAttrs = { ...nextAttrs, blockId: null };
      attrsChanged = true;
    }
    if (
      name === 'artifactEmbed' &&
      attrs.slug !== null &&
      attrs.slug !== undefined &&
      (typeof attrs.slug !== 'string' || !SLUG_PATTERN.test(attrs.slug))
    ) {
      nextAttrs = { ...nextAttrs, slug: null };
      attrsChanged = true;
    }

    if (node.isText) {
      return marksChanged ? node.mark(nextMarks) : node;
    }

    let nextContent = node.content;
    let contentChanged = false;
    if (node.childCount > 0) {
      const children: PMNode[] = [];
      for (let i = 0; i < node.childCount; i += 1) {
        const child = node.child(i);
        const cleaned = walkNode(child);
        if (cleaned !== child) contentChanged = true;
        if (cleaned) children.push(cleaned);
      }
      if (children.length === 0 && PASTE_NEEDS_CONTENT.has(name) && schema.nodes.paragraph) {
        children.push(schema.nodes.paragraph.create());
        contentChanged = true;
      }
      if (contentChanged) {
        nextContent = Fragment.fromArray(children);
      }
    }

    if (!attrsChanged && !contentChanged && !marksChanged) return node;
    return node.type.create(nextAttrs, nextContent, nextMarks);
  };

  let changed = false;
  const top: PMNode[] = [];
  for (let i = 0; i < slice.content.childCount; i += 1) {
    const child = slice.content.child(i);
    const cleaned = walkNode(child);
    if (cleaned !== child) changed = true;
    if (cleaned) top.push(cleaned);
  }
  if (!changed) return slice;
  return new Slice(Fragment.fromArray(top), slice.openStart, slice.openEnd);
}

export const BlockId = Extension.create({
  name: 'blockId',
  addGlobalAttributes() {
    return [
      {
        types: [...BLOCK_TYPES],
        attributes: {
          blockId: {
            default: null,
            parseHTML: (element: HTMLElement) => element.getAttribute('data-block-id'),
            renderHTML: (attributes: Record<string, unknown>) =>
              attributes.blockId ? { 'data-block-id': attributes.blockId } : {},
          },
        },
      },
    ];
  },
  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: blockIdKey,
        props: {
          transformPasted(slice, view) {
            return sanitizePastedSlice(slice, view.state.schema);
          },
        },
        appendTransaction(transactions, oldState, state) {
          if (!transactions.some((tr) => tr.docChanged)) return null;
          if (transactions.some((tr) => tr.getMeta(ySyncPluginKey) || tr.getMeta(yUndoPluginKey))) return null;

          // Reserve existing valid blockIds for blocks that survived from oldState,
          // so inserting/pasting above an existing block never steals its id.
          const combinedMapping = new Mapping();
          for (const tr of transactions) combinedMapping.appendMapping(tr.mapping);
          const reservedByOffset = new Map<number, string>();
          const seen = new Set<string>();
          oldState.doc.forEach((oldNode, oldOffset) => {
            const oldId = oldNode.attrs?.blockId as string | null | undefined;
            if (!oldId || !BLOCK_ID_PATTERN.test(oldId) || seen.has(oldId)) return;
            const mapped = combinedMapping.mapResult(oldOffset, 1);
            if (mapped.deleted) return;
            const candidate = state.doc.nodeAt(mapped.pos);
            if (candidate && candidate.attrs?.blockId === oldId && !reservedByOffset.has(mapped.pos)) {
              reservedByOffset.set(mapped.pos, oldId);
              seen.add(oldId);
            }
          });

          let tr = state.tr;
          let changed = false;
          state.doc.forEach((node, offset) => {
            if (!node.type.spec.attrs || !('blockId' in node.type.spec.attrs)) return;
            const id = node.attrs.blockId as string | null;
            if (reservedByOffset.get(offset) === id) return;
            if (id && BLOCK_ID_PATTERN.test(id) && !seen.has(id)) {
              seen.add(id);
              return;
            }
            const fresh = newBlockId();
            seen.add(fresh);
            tr = tr.setNodeAttribute(offset, 'blockId', fresh);
            changed = true;
          });
          return changed ? tr.setMeta('addToHistory', false) : null;
        },
      }),
    ];
  },
});

/** Highlight colours. Plain `==text==` is yellow; others are `:hl[text]{color=…}`. */
export const HIGHLIGHT_COLORS = ['yellow', 'green', 'blue', 'purple', 'pink', 'red', 'orange', 'gray'] as const;

const ColorHighlight = Highlight.extend({
  addAttributes() {
    return {
      color: {
        default: null,
        parseHTML: (element: HTMLElement) => element.getAttribute('data-color'),
        renderHTML: (attributes: Record<string, unknown>) =>
          attributes.color ? { 'data-color': String(attributes.color) } : {},
      },
    };
  },
  renderMarkdown: (node: JSONContent, h: { renderChildren: (n: JSONContent) => string }) => {
    const color = node.attrs?.color as string | null | undefined;
    const inner = h.renderChildren(node);
    return color && color !== 'yellow' ? `:hl[${inner}]{color=${color}}` : `==${inner}==`;
  },
}).configure({ multicolor: true });

/** Reads `:hl[text]{color=…}` into a coloured highlight. */
const HighlightDirective = Extension.create({
  name: 'highlightDirective',
  markdownTokenizer: {
    name: 'highlightDirective',
    level: 'inline',
    start: (src: string) => src.indexOf(':hl['),
    tokenize(src: string, _tokens: MarkdownToken[], lexer: { inlineTokens: (s: string) => MarkdownToken[] }) {
      const match = /^:hl\[((?:[^[\]\\]|\\.)+)\]\{([^}\n]*)\}/.exec(src);
      if (!match) return undefined;
      const color = parseAttrs(match[2]).color;
      if (!color || !(HIGHLIGHT_COLORS as readonly string[]).includes(color)) return undefined;
      return { type: 'highlightDirective', raw: match[0], color, tokens: lexer.inlineTokens(match[1]!) };
    },
  },
  parseMarkdown: (token: MarkdownToken, h: MarkdownParseHelpers) =>
    h.applyMark('highlight', h.parseInline(token.tokens ?? []), { color: token.color }),
});

/**
 * Images: standard `![alt](src "caption")` when plain; `::image{…}` once
 * resized or aligned, so width and alignment survive the snapshot.
 */
const DocImage = Image.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      align: {
        default: null,
        parseHTML: (element: HTMLElement) => element.getAttribute('data-align'),
        renderHTML: (attributes: Record<string, unknown>) =>
          attributes.align ? { 'data-align': String(attributes.align) } : {},
      },
    };
  },
  renderMarkdown: (node: JSONContent) => {
    const a = node.attrs ?? {};
    if (a.width || a.align) {
      return `::image${formatAttrs({ src: a.src, alt: a.alt, caption: a.title, width: a.width, align: a.align })}`;
    }
    const title = a.title ? ` "${String(a.title).replace(/"/g, '\\"')}"` : '';
    return `![${String(a.alt ?? '')}](${String(a.src ?? '')}${title})`;
  },
});

/** Reads `::image{src alt caption width align}` into an image block. */
const ImageDirective = Extension.create({
  name: 'imageDirective',
  markdownTokenizer: {
    name: 'imageDirective',
    level: 'block',
    start: (src: string) => startOf(src, /(^|\n)::image\b/),
    tokenize(src: string) {
      const found = readLeaf(src, 'image');
      if (!found) return undefined;
      return { type: 'imageDirective', raw: found.raw, attrs: found.attrs };
    },
  },
  parseMarkdown: (token: MarkdownToken, h: MarkdownParseHelpers) => {
    const a = (token.attrs ?? {}) as Record<string, string>;
    return h.createNode('image', {
      src: a.src ?? null,
      alt: a.alt ?? null,
      title: a.caption ?? null,
      width: a.width && /^\d{2,4}$/.test(a.width) ? Number(a.width) : null,
      align: ['left', 'center', 'right'].includes(a.align ?? '') ? a.align : null,
    });
  },
});

/** Inline maths, stricter than the default so prices like "$5 and $10" stay text. */
const SafeInlineMath = InlineMath.extend({
  markdownTokenizer: {
    name: 'inlineMath',
    level: 'inline',
    start: (src: string) => src.indexOf('$'),
    tokenize: (src: string) => {
      const match = /^\$(?![\s$])([^$\n]+?)(?<!\s)\$(?![\d$])/.exec(src);
      if (!match) return undefined;
      return { type: 'inlineMath', raw: match[0], latex: match[1]!.trim() };
    },
  },
});

const lowlight = createLowlight(common);

export interface DocExtensionOptions {
  /**
   * True when the editor is bound to a Y.Doc. Turns off ProseMirror's own
   * undo history, which the Yjs undo manager replaces.
   */
  collaboration?: boolean;
  /** Node views by node name, added by the web editor on top of these headless nodes. */
  nodeViews?: Record<string, () => NodeViewRenderer>;
  /** Lets people drag table column widths. Only an editor needs it. */
  resizableTables?: boolean;
}

/**
 * StarterKit's `code` mark ships with `excludes: '_'` (excludes every other
 * mark), which silently prevents `suggestInsert` and `suggestDelete` from
 * attaching to inline code spans. When an agent suggests replacing or deleting
 * a block containing inline code (for example a table cell with `ap-southeast-1`),
 * accepting or rejecting the suggestion would leave behind a ghost block holding
 * only the inline code span. Keep `code` excluding formatting marks, while
 * allowing suggestion marks and links to coexist with it.
 */
const DocStarterKit = StarterKit.extend({
  addExtensions() {
    const parent = this.parent?.() ?? [];
    return parent.map((ext) =>
      ext.name === 'code'
        ? ext.extend({ excludes: 'bold italic strike underline highlight textColor' })
        : ext,
    );
  },
});

/** The single extension list for the doc type: server (headless) and editor. */
export function docExtensions(options: DocExtensionOptions = {}): AnyExtension[] {
  const list: AnyExtension[] = [
    DocStarterKit.configure({
      heading: { levels: [1, 2, 3] },
      codeBlock: false,
      undoRedo: options.collaboration ? false : {},
      link: {
        openOnClick: false,
        autolink: true,
        protocols: ['mailto', 'tel'],
        isAllowedUri: (url) => isSafeHref(url),
      },
    }),
    TaskList,
    TaskItem.configure({ nested: true }),
    TableKit.configure({ table: { resizable: options.resizableTables ?? false } }),
    CodeBlockLowlight.configure({ lowlight, defaultLanguage: null }),
    DocImage.configure({ inline: false, allowBase64: false }),
    ImageDirective,
    ColorHighlight,
    HighlightDirective,
    TextColor,
    BlockMath,
    SafeInlineMath,
    Callout,
    Toggle,
    Columns,
    Column,
    TableOfContents,
    Embed,
    Bookmark,
    DocLink,
    SubPage,
    ArtifactEmbed,
    Video,
    Audio,
    FileBlock,
    Pdf,
    Mention,
    DateChip,
    EmojiShortcodes,
    BlockId,
    SuggestInsert,
    SuggestDelete,
  ];
  const views = options.nodeViews;
  if (!views) return list;
  return list.map((extension) => {
    const view = views[extension.name];
    return view && extension.type === 'node' ? (extension as ReturnType<typeof Callout.extend>).extend({ addNodeView: view }) : extension;
  });
}
