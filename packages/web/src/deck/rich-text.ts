/**
 * Slide text as an editable document: paragraphs that are plain, bulleted or
 * numbered, with the marks slide Markdown has. Converts both ways, so what is
 * stored stays the text agents read and write.
 */

import { Schema, type Mark, type Node as PMNode } from '@tiptap/pm/model';
import { EditorState, Plugin, type Command, type Transaction } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import { baseKeymap, chainCommands, splitBlock, toggleMark } from '@tiptap/pm/commands';
import { keymap } from '@tiptap/pm/keymap';
import { history, redo, undo } from '@tiptap/pm/history';
import { InputRule, inputRules } from '@tiptap/pm/inputrules';
import { parseText, textOf, type Para, type Run } from '@open-artifact/deck';

export const schema = new Schema({
  nodes: {
    doc: { content: 'para+' },
    para: {
      content: 'text*',
      attrs: { kind: { default: 'p' }, level: { default: 0 } },
      parseDOM: [
        { tag: 'li', getAttrs: (node) => ({ kind: (node as HTMLElement).parentElement?.tagName === 'OL' ? 'number' : 'bullet', level: 0 }) },
        { tag: 'p' }, { tag: 'div' }, { tag: 'h1' }, { tag: 'h2' }, { tag: 'h3' },
      ],
      toDOM: (node) => ['p', { 'data-kind': node.attrs.kind as string, style: `--level:${node.attrs.level as number}` }, 0],
    },
    text: {},
  },
  marks: {
    link: { attrs: { href: {} }, inclusive: false, parseDOM: [{ tag: 'a[href]', getAttrs: (node) => ({ href: (node as HTMLElement).getAttribute('href') }) }], toDOM: (mark) => ['a', { href: mark.attrs.href as string, rel: 'noopener' }, 0] },
    color: { attrs: { color: {} }, toDOM: (mark) => ['span', { 'data-color': mark.attrs.color as string }, 0] },
    bold: { parseDOM: [{ tag: 'strong' }, { tag: 'b' }], toDOM: () => ['strong', 0] },
    italic: { parseDOM: [{ tag: 'em' }, { tag: 'i' }], toDOM: () => ['em', 0] },
    underline: { parseDOM: [{ tag: 'u' }], toDOM: () => ['u', 0] },
    strike: { parseDOM: [{ tag: 's' }, { tag: 'del' }], toDOM: () => ['s', 0] },
    code: { parseDOM: [{ tag: 'code' }], toDOM: () => ['code', 0] },
  },
});

export type MarkName = 'bold' | 'italic' | 'underline' | 'strike' | 'code';
const FLAGS: MarkName[] = ['bold', 'italic', 'underline', 'strike', 'code'];

export function docFromText(text: string): PMNode {
  const paras = parseText(text).map((para) =>
    schema.node('para', { kind: para.kind, level: para.level }, para.runs.filter((run) => run.text).map((run) => {
      const marks: Mark[] = FLAGS.filter((flag) => run[flag]).map((flag) => schema.mark(flag));
      if (run.href) marks.push(schema.mark('link', { href: run.href }));
      if (run.color) marks.push(schema.mark('color', { color: run.color }));
      return schema.text(run.text, marks);
    })),
  );
  return schema.node('doc', null, paras.length ? paras : [schema.node('para')]);
}

export function parasOf(doc: PMNode): Para[] {
  const counts: number[] = [];
  return doc.children.map((node) => {
    const kind = node.attrs.kind as Para['kind'];
    const level = kind === 'p' ? 0 : (node.attrs.level as number);
    const runs: Run[] = node.children.map((child) => {
      const run: Run = { text: child.text ?? '' };
      for (const mark of child.marks) {
        if (mark.type.name === 'link') run.href = mark.attrs.href as string;
        else if (mark.type.name === 'color') run.color = mark.attrs.color as string;
        else run[mark.type.name as MarkName] = true;
      }
      return run;
    });
    counts.length = kind === 'p' ? 0 : Math.min(counts.length, kind === 'number' ? level + 1 : level);
    if (kind === 'number') counts[level] = (counts[level] ?? 0) + 1;
    return { kind, level, ...(kind === 'number' ? { number: counts[level]! } : {}), runs };
  });
}
export const textFromDoc = (doc: PMNode): string => textOf(parasOf(doc));

/** Runs over the paragraphs the selection touches. */
function eachPara(state: EditorState, change: (tr: Transaction, node: PMNode, at: number) => void): Transaction {
  const { from, to } = state.selection;
  const tr = state.tr;
  state.doc.forEach((node, offset) => {
    if (offset <= to && offset + node.nodeSize >= from) change(tr, node, offset);
  });
  return tr;
}

export function setList(kind: 'bullet' | 'number'): Command {
  return (state, dispatch) => {
    let every = true;
    eachPara(state, (_, node) => { if (node.attrs.kind !== kind) every = false; });
    dispatch?.(eachPara(state, (tr, node, at) => tr.setNodeMarkup(at, null, every ? { kind: 'p', level: 0 } : { ...node.attrs, kind })));
    return true;
  };
}
const indent = (by: 1 | -1): Command => (state, dispatch) => {
  dispatch?.(eachPara(state, (tr, node, at) => {
    if (node.attrs.kind !== 'p') tr.setNodeMarkup(at, null, { ...node.attrs, level: Math.min(4, Math.max(0, (node.attrs.level as number) + by)) });
  }));
  return true;
};
const listOf = (state: EditorState) => state.selection.$from.parent;
/** Enter on an empty item, or Backspace at the start of one, ends the list. */
const leaveList = (when: (state: EditorState) => boolean): Command => (state, dispatch) => {
  if (listOf(state).attrs.kind === 'p' || !state.selection.empty || !when(state)) return false;
  dispatch?.(state.tr.setNodeMarkup(state.selection.$from.before(), null, { kind: 'p', level: 0 }));
  return true;
};
const splitItem: Command = (state, dispatch) => {
  const { kind, level } = listOf(state).attrs;
  if (kind === 'p') return false;
  return splitBlock(state, dispatch && ((tr) => dispatch(tr.setNodeMarkup(tr.selection.$from.before(), null, { kind, level }))));
};

export function setLink(href: string | null): Command {
  return (state, dispatch) => {
    const { from, to, empty } = state.selection;
    if (empty) return false;
    const tr = state.tr.removeMark(from, to, schema.marks.link);
    dispatch?.(href ? tr.addMark(from, to, schema.mark('link', { href })) : tr);
    return true;
  };
}
export function setColor(color: string | null): Command {
  return (state, dispatch) => {
    const { from, to, empty } = state.selection;
    if (empty) return false;
    const tr = state.tr.removeMark(from, to, schema.marks.color);
    dispatch?.(color ? tr.addMark(from, to, schema.mark('color', { color })) : tr);
    return true;
  };
}
export const toggle = (name: MarkName): Command => toggleMark(schema.marks[name]!);

export function activeMarks(state: EditorState): Set<string> {
  const { from, to, empty, $from } = state.selection;
  const names = new Set<string>();
  if (empty) for (const mark of state.storedMarks ?? $from.marks()) names.add(mark.type.name);
  else for (const type of Object.values(schema.marks)) if (state.doc.rangeHasMark(from, to, type)) names.add(type.name);
  names.add(listOf(state).attrs.kind as string);
  return names;
}

/** The bullet or number in front of each item. */
const markers = new Plugin({
  props: {
    decorations: (state) => {
      const paras = parasOf(state.doc);
      const out: Decoration[] = [];
      state.doc.forEach((node, offset, index) => {
        const para = paras[index]!;
        if (para.kind !== 'p') out.push(Decoration.node(offset, offset + node.nodeSize, { 'data-mark': para.kind === 'number' ? `${para.number}.` : para.level % 2 ? '–' : '•' }));
      });
      return DecorationSet.create(state.doc, out);
    },
  },
});

const listRule = (pattern: RegExp, kind: 'bullet' | 'number') =>
  new InputRule(pattern, (state, _match, start, end) => (listOf(state).attrs.kind === 'p' ? state.tr.delete(start, end).setNodeMarkup(state.selection.$from.before(), null, { kind, level: 0 }) : null));

export function stateFor(text: string, keys: Record<string, Command>): EditorState {
  return EditorState.create({
    doc: docFromText(text),
    plugins: [
      markers,
      history(),
      inputRules({ rules: [listRule(/^[-*]\s$/, 'bullet'), listRule(/^1[.)]\s$/, 'number')] }),
      keymap({
        ...keys,
        'Mod-b': toggle('bold'), 'Mod-i': toggle('italic'), 'Mod-u': toggle('underline'), 'Mod-Shift-x': toggle('strike'), 'Mod-e': toggle('code'),
        'Mod-z': undo, 'Mod-Shift-z': redo, 'Mod-y': redo,
        'Mod-Shift-8': setList('bullet'), 'Mod-Shift-7': setList('number'),
        Enter: chainCommands(leaveList((s) => listOf(s).content.size === 0), splitItem, splitBlock),
        Backspace: leaveList((s) => s.selection.$from.parentOffset === 0),
        Tab: indent(1), 'Shift-Tab': indent(-1),
      }),
      keymap(baseKeymap),
    ],
  });
}
