/**
 * Comments on blocks, in the editor: where a thread sits, and how a selection
 * becomes a place to comment.
 *
 * A thread holds a block id and, optionally, a character range in that
 * block's text, counted the way the server counts it: proposed (not yet
 * accepted) text is left out, so a range stays put while suggestions come and go.
 */

import { Extension } from '@tiptap/core';
import { Plugin, PluginKey, type EditorState } from '@tiptap/pm/state';
import { Decoration, DecorationSet, type EditorView } from '@tiptap/pm/view';
import type { Node as PMNode } from '@tiptap/pm/model';
import type { CommentThread } from '@open-artifact/shared';

export interface BlockPlace {
  blockId: string;
  from: number;
  to: number;
  snippet: string;
}

interface AnchorsState {
  threads: CommentThread[];
  activeId: string | null;
  decorations: DecorationSet;
}

export const anchorsKey = new PluginKey<AnchorsState>('oaCommentAnchors');

const counts = (node: PMNode) => node.isText && !node.marks.some((mark) => mark.type.name === 'suggestInsert');

/** The top-level block a position is in, with where it starts. */
function topBlockAt(doc: PMNode, pos: number): { node: PMNode; start: number } | null {
  const resolved = doc.resolve(Math.min(pos, doc.content.size));
  if (resolved.depth === 0) {
    const node = resolved.nodeAfter;
    return node ? { node, start: pos } : null;
  }
  return { node: resolved.node(1), start: resolved.before(1) };
}

/** Character offset of a position within its block's text, as the server counts. */
function offsetIn(block: PMNode, blockStart: number, pos: number): number {
  let offset = 0;
  block.descendants((node, at) => {
    const start = blockStart + 1 + at;
    if (!counts(node)) return;
    if (start >= pos) return false;
    offset += Math.min(node.nodeSize, pos - start);
    return;
  });
  return offset;
}

/** The selection as a place to comment, or null when it is not inside one block. */
export function placeOf(state: EditorState): BlockPlace | null {
  const { from, to, empty } = state.selection;
  if (empty) return null;
  const start = topBlockAt(state.doc, from);
  const end = topBlockAt(state.doc, to);
  if (!start || !end) return null;
  const blockId = start.node.attrs.blockId as string | undefined;
  if (!blockId) return null;
  if (start.start !== end.start) {
    // Across blocks: comment on the first one, as a whole.
    return { blockId, from: 0, to: 0, snippet: start.node.textContent.slice(0, 280) };
  }
  const a = offsetIn(start.node, start.start, from);
  const b = offsetIn(start.node, start.start, to);
  const snippet = state.doc.textBetween(from, to, ' ').trim().slice(0, 280);
  if (!snippet) return null;
  return { blockId, from: a, to: b, snippet };
}

/**
 * The thing at an element of the page: a list item, a table cell or a line
 * inside a larger block, or else the whole block. Null between blocks, and on
 * an empty line, where there is nothing to comment on.
 */
export function placeAt(view: EditorView, target: Element): { element: Element; place: BlockPlace } | null {
  let top: Element | null = target;
  while (top && top.parentElement !== view.dom) top = top.parentElement;
  if (!top) return null;

  let block: { node: PMNode; start: number } | null = null;
  view.state.doc.forEach((node, start) => {
    if (!block && view.nodeDOM(start) === top) block = { node, start };
  });
  if (!block) return null;
  const { node, start } = block as { node: PMNode; start: number };
  const blockId = node.attrs.blockId as string | undefined;
  if (!blockId || (node.isTextblock && !node.textContent)) return null;

  const part = target.closest('li, td, th') ?? target.closest('p, h1, h2, h3, h4, h5, h6, pre');
  if (part && part !== top && top.contains(part)) {
    const from = offsetIn(node, start, view.posAtDOM(part, 0));
    const to = offsetIn(node, start, view.posAtDOM(part, part.childNodes.length));
    const snippet = part.textContent?.replace(/\s+/g, ' ').trim().slice(0, 280);
    if (to > from && snippet) return { element: part, place: { blockId, from, to, snippet } };
  }
  const { alt, title, name } = node.attrs as Record<string, unknown>;
  const snippet = [node.textContent.trim(), alt, title, name].find((one) => typeof one === 'string' && one !== '');
  return { element: top, place: { blockId, from: 0, to: 0, snippet: String(snippet ?? 'This block').slice(0, 280) } };
}

/** Document positions for a range of a block's text. */
function rangeIn(block: PMNode, blockStart: number, from: number, to: number): [number, number] | null {
  let seen = 0;
  let start: number | null = null;
  let end: number | null = null;
  block.descendants((node, at) => {
    if (end !== null) return false;
    if (!counts(node)) return;
    const pos = blockStart + 1 + at;
    const length = node.nodeSize;
    if (start === null && from < seen + length) start = pos + (from - seen);
    if (start !== null && to <= seen + length) end = pos + (to - seen);
    seen += length;
    return;
  });
  return start !== null && end !== null && end > start ? [start, end] : null;
}

function build(doc: PMNode, threads: CommentThread[], activeId: string | null): DecorationSet {
  const blocks = new Map<string, { node: PMNode; start: number }>();
  doc.forEach((node, offset) => {
    const id = node.attrs.blockId as string | undefined;
    if (id) blocks.set(id, { node, start: offset });
  });

  const decorations: Decoration[] = [];
  for (const thread of threads) {
    if (thread.status !== 'open' || thread.anchor.kind !== 'block' || thread.anchorLost) continue;
    const block = blocks.get(thread.anchor.blockId);
    if (!block) continue;
    const attrs = {
      class: `oa-commented${thread.id === activeId ? ' is-active' : ''}`,
      'data-oa-thread': thread.id,
    };
    const { from, to } = thread.anchor;
    const range = from !== null && to !== null && to > from ? rangeIn(block.node, block.start, from, to) : null;
    if (range) decorations.push(Decoration.inline(range[0], range[1], attrs));
    else
      decorations.push(
        Decoration.node(block.start, block.start + block.node.nodeSize, {
          class: `oa-commented-block${thread.id === activeId ? ' is-active' : ''}`,
          'data-oa-thread': thread.id,
        }),
      );
  }
  return DecorationSet.create(doc, decorations);
}

export const CommentAnchors = Extension.create({
  name: 'oaCommentAnchors',

  addProseMirrorPlugins() {
    return [
      new Plugin<AnchorsState>({
        key: anchorsKey,
        state: {
          init: (_, state) => ({ threads: [], activeId: null, decorations: DecorationSet.create(state.doc, []) }),
          apply(tr, value, _old, state) {
            const next = tr.getMeta(anchorsKey) as Partial<AnchorsState> | undefined;
            if (next) {
              const threads = next.threads ?? value.threads;
              const activeId = next.activeId !== undefined ? next.activeId : value.activeId;
              return { threads, activeId, decorations: build(state.doc, threads, activeId) };
            }
            if (!tr.docChanged) return value;
            return { ...value, decorations: build(state.doc, value.threads, value.activeId) };
          },
        },
        props: {
          decorations: (state) => anchorsKey.getState(state)?.decorations,
        },
      }),
    ];
  },
});
