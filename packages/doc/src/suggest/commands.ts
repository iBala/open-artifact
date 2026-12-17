import type { Mark as PMMark, Node as PMNode } from '@tiptap/pm/model';
import { TextSelection, type EditorState, type Transaction } from '@tiptap/pm/state';
import { newBlockId } from '../ids.js';
import type { SuggestionAttrs, SuggestionAuthor } from './marks.js';

export type Decision = 'accept' | 'reject';

const now = () => new Date().toISOString();

function attrsFor(author: SuggestionAuthor, id = newBlockId(), threadId: string | null = null): SuggestionAttrs {
  return { id, authorId: author.id, authorKind: author.kind, authorName: author.name, createdAt: now(), threadId };
}

const markOf = (node: PMNode, name: string): PMMark | undefined => node.marks.find((m) => m.type.name === name);

interface TextSpan {
  from: number;
  to: number;
  node: PMNode;
}

function textSpans(doc: PMNode, from: number, to: number): TextSpan[] {
  const spans: TextSpan[] = [];
  doc.nodesBetween(from, to, (node, pos) => {
    if (!node.isText) return;
    spans.push({ from: Math.max(from, pos), to: Math.min(to, pos + node.nodeSize), node });
  });
  return spans;
}

/**
 * Proposes deleting [from, to). Text this author proposed themselves is really
 * removed (taking back your own suggestion); everything else is marked
 * `suggestDelete`. Text already proposed for deletion is left as it is.
 * Returns the transaction, or null when there is nothing to do.
 */
export function suggestDeleteRange(
  state: EditorState,
  from: number,
  to: number,
  author: SuggestionAuthor,
  tr: Transaction = state.tr,
): Transaction | null {
  if (from >= to) return null;
  const { schema } = state;
  const deleteType = schema.marks.suggestDelete!;
  const attrs = attrsFor(author);
  const spans = textSpans(tr.doc, from, to);
  if (spans.length === 0) return null;
  let changed = false;
  // Work from the end so earlier positions stay valid.
  for (const span of [...spans].reverse()) {
    const insert = markOf(span.node, 'suggestInsert');
    if (insert && insert.attrs.authorId === author.id) {
      tr.delete(span.from, span.to);
      changed = true;
    } else if (!markOf(span.node, 'suggestDelete')) {
      tr.addMark(span.from, span.to, deleteType.create(attrs));
      changed = true;
    }
  }
  return changed ? tr : null;
}

/**
 * Proposes inserting `text` at `pos` (after deleting [pos, to) as a suggestion
 * when a range is selected). Consecutive typing by the same author continues
 * the same suggestion id, so a word typed letter by letter is one suggestion.
 */
export function suggestInsertText(
  state: EditorState,
  pos: number,
  to: number,
  text: string,
  author: SuggestionAuthor,
): Transaction {
  const tr = state.tr;
  let at = pos;
  if (to > pos) {
    suggestDeleteRange(state, pos, to, author, tr);
    at = tr.mapping.map(to);
  }
  const before = tr.doc.resolve(at).nodeBefore;
  const continuing = before ? markOf(before, 'suggestInsert') : undefined;
  const attrs =
    continuing && continuing.attrs.authorId === author.id
      ? (continuing.attrs as SuggestionAttrs)
      : attrsFor(author);
  const insertMark = state.schema.marks.suggestInsert!.create(attrs);
  const $at = tr.doc.resolve(at);
  // Keep the surrounding formatting (bold, link…) but never a suggestion mark from someone else.
  const inherited = ($at.marks() ?? []).filter((m) => m.type.name !== 'suggestInsert' && m.type.name !== 'suggestDelete');
  tr.insert(at, state.schema.text(text, [...inherited, insertMark]));
  tr.setSelection(TextSelection.create(tr.doc, at + text.length));
  return tr;
}

/** The position of the nearest character before `pos` that is not already proposed for deletion. */
export function previousLiveChar(doc: PMNode, pos: number): number | null {
  let p = pos;
  while (p > 0) {
    const $p = doc.resolve(p);
    const before = $p.nodeBefore;
    if (!before) return null; // start of a block: joining blocks is not suggested in the spike
    if (before.isText && !markOf(before, 'suggestDelete')) return p - 1;
    if (!before.isText) return null;
    p -= 1;
  }
  return null;
}

/** All suggestion ids in the document, with their author and kind. */
export function listSuggestions(doc: PMNode): Array<SuggestionAttrs & { kind: 'insert' | 'delete'; text: string }> {
  const found = new Map<string, SuggestionAttrs & { kind: 'insert' | 'delete'; text: string }>();
  doc.descendants((node) => {
    if (!node.isText) return;
    for (const mark of node.marks) {
      if (mark.type.name !== 'suggestInsert' && mark.type.name !== 'suggestDelete') continue;
      const kind = mark.type.name === 'suggestInsert' ? 'insert' : 'delete';
      const key = `${kind}:${mark.attrs.id}`;
      const prev = found.get(key);
      if (prev) prev.text += node.text ?? '';
      else found.set(key, { ...(mark.attrs as SuggestionAttrs), kind, text: node.text ?? '' });
    }
  });
  return [...found.values()];
}

/**
 * Accepts or rejects suggestions: one id, a list of ids, or 'all'.
 * Accepting an insertion keeps the text; accepting a deletion removes it.
 * Rejecting does the opposite.
 */
export function decideSuggestions(
  state: EditorState,
  ids: string | string[] | 'all',
  decision: Decision,
  tr: Transaction = state.tr,
): Transaction {
  const wanted = ids === 'all' ? null : new Set(Array.isArray(ids) ? ids : [ids]);
  const matches = (mark: PMMark | undefined) => !!mark && (wanted === null || wanted.has(mark.attrs.id as string));
  const removals: Array<[number, number]> = [];
  const unmarks: Array<[number, number, PMMark]> = [];
  tr.doc.descendants((node, pos) => {
    if (!node.isText) return;
    const ins = markOf(node, 'suggestInsert');
    const del = markOf(node, 'suggestDelete');
    const end = pos + node.nodeSize;
    if (matches(ins)) {
      if (decision === 'accept') unmarks.push([pos, end, ins!]);
      else removals.push([pos, end]);
    }
    if (matches(del)) {
      if (decision === 'accept') removals.push([pos, end]);
      else unmarks.push([pos, end, del!]);
    }
  });
  // A top-level block whose every character is being removed goes whole, so a
  // rejected new block (or an accepted deleted one) leaves no empty line behind.
  const wholeBlocks: Array<[number, number]> = [];
  tr.doc.forEach((block, pos) => {
    let text = 0;
    let removed = 0;
    // An image, mention, maths or date in the block is content that no
    // suggestion covers (suggestion marks sit on text only), so the block is
    // not wholly removed and must not be deleted with it. A line break is
    // only layout.
    let keepsOther = false;
    block.descendants((node, offset) => {
      if (!node.isText) {
        if (node.isLeaf && node.type.name !== 'hardBreak') keepsOther = true;
        return;
      }
      text += node.nodeSize;
      const at = pos + 1 + offset;
      if (removals.some(([from, to]) => from <= at && at + node.nodeSize <= to)) removed += node.nodeSize;
    });
    if (text > 0 && removed === text && !keepsOther) wholeBlocks.push([pos, pos + block.nodeSize]);
  });
  for (const [from, to, mark] of unmarks) tr.removeMark(from, to, mark);
  const inWholeBlock = ([from, to]: [number, number]) => wholeBlocks.some(([bf, bt]) => bf <= from && to <= bt);
  // Removals last, from the end, so positions above stay valid.
  const spans = [...wholeBlocks, ...removals.filter((range) => !inWholeBlock(range))];
  // Never empty the document entirely: it must keep one block. When every
  // block would go, the first becomes an empty paragraph. Emptying it in place
  // would break a container (a quote or callout must hold a block).
  const keepsOne = wholeBlocks.length < tr.doc.childCount;
  const firstWhole = Math.min(...wholeBlocks.map(([bf]) => bf));
  for (const [from, to] of spans.sort((a, b) => b[0] - a[0])) {
    if (!keepsOne && from === firstWhole && wholeBlocks.some(([bf, bt]) => bf === from && bt === to)) {
      tr.replaceWith(tr.mapping.map(from), tr.mapping.map(to), state.schema.nodes.paragraph!.create());
      continue;
    }
    tr.delete(tr.mapping.map(from), tr.mapping.map(to));
  }
  return tr;
}
