/**
 * Edits by block id: the one vocabulary that agents (edit_doc over MCP) and the
 * server's AI both use, so both pass through the same validation.
 *
 * A batch is worked out on a ProseMirror copy of the doc, checked against the
 * schema, then written into the Y.Doc as one minimal-diff transaction. So it
 * lands all at once or not at all, and concurrent edits by people in other
 * blocks merge untouched.
 *
 * In 'suggest' mode nothing is changed outright: new text carries a
 * suggestInsert mark and removed text a suggestDelete mark, for a person to
 * accept or reject. Changes that cannot be shown that way (moving a block,
 * changing its attributes, or editing code blocks, images and dividers, which
 * cannot carry marks) are refused in that mode with an error that says so.
 */

import type { JSONContent } from '@tiptap/core';
import type { Mark as PMMark, Node as PMNode } from '@tiptap/pm/model';
import { EditorState, type Transaction } from '@tiptap/pm/state';
import type * as Y from 'yjs';
import { BLOCK_ID_PATTERN, ensureBlockIds, newBlockId } from './ids.js';
import { parseMarkdown } from './markdown.js';
import { sanitizeDoc } from './safety.js';
import { docNodeFromJSON, getDocSchema } from './schema.js';
import type { SuggestionAttrs } from './suggest/marks.js';
import { applyDocToYDoc, yDocToDoc } from './ydoc.js';
import { docOpSchema } from './op-schema.js';

export type DocOp =
  /** New blocks, written in extended Markdown, after a block (null: at the top) or before one. */
  | { op: 'insert'; after?: string | null; before?: string; markdown: string }
  /** Replace one block with blocks written in extended Markdown. */
  | { op: 'replace'; id: string; markdown: string }
  /** Change a block's attributes, such as a heading level or a callout colour. */
  | { op: 'update'; id: string; attrs: Record<string, unknown> }
  /** Replace text inside a block: `find` (exact, first match) or the whole text. */
  | { op: 'setText'; id: string; find?: string; text: string }
  /** Move a block after another (null: to the top). */
  | { op: 'move'; id: string; after: string | null }
  | { op: 'delete'; id: string };

export interface OpAuthor {
  /** A user id, or the connection id for an agent. */
  id: string;
  kind: 'user' | 'ai' | 'agent';
  name: string;
}

export interface ApplyOptions {
  /** 'suggest' marks changes as suggestions for a person to accept; 'direct' applies them. */
  mode: 'suggest' | 'direct';
  author: OpAuthor;
  /** The comment thread these changes answer, linked from each suggestion. */
  threadId?: string;
  /** Refuse the whole batch unless the doc is still at this revision (see docRevision). */
  ifRevision?: string;
}

export interface OpError {
  index: number;
  blockId?: string;
  /** A short rule name, such as 'unknown_block' or 'invalid_markdown'. */
  rule: string;
  /** Says what to do instead, so an agent can correct itself. */
  message: string;
}

export interface OpResult {
  ok: boolean;
  applied: number;
  errors: OpError[];
  /** Ids of suggestions created, when mode is 'suggest'. */
  suggestionIds: string[];
  /** The revision after the batch. */
  revision: string;
}

/** The most ops one batch may carry. Larger edits go in several batches. */
export const MAX_OPS_PER_BATCH = 200;

const OP_NAMES = ['insert', 'replace', 'update', 'setText', 'move', 'delete'] as const;

/** Attributes an op may never set: they belong to the system, not the content. */
const RESERVED_ATTRS = new Set(['blockId']);

class OpFailure extends Error {
  constructor(
    readonly rule: string,
    message: string,
    readonly blockId?: string,
  ) {
    super(message);
  }
}

/** The origin given to the Yjs transaction, so listeners can tell who wrote it. */
export interface OpsOrigin {
  source: 'ops';
  author: OpAuthor;
}

/**
 * Applies a batch in one Yjs transaction: all of it, or none of it when any op
 * fails. Never throws for a bad op; the errors say what was wrong.
 */
export function applyOps(ydoc: Y.Doc, ops: DocOp[], options: ApplyOptions): OpResult {
  const current = yDocToDoc(ydoc);
  const revision = revisionOf(current);
  const fail = (errors: OpError[]): OpResult => ({ ok: false, applied: 0, errors, suggestionIds: [], revision });

  if (options.ifRevision !== undefined && options.ifRevision !== revision) {
    return fail([
      {
        index: -1,
        rule: 'stale_revision',
        message: `The doc changed since revision ${options.ifRevision}; it is now at ${revision}. Read it again and resend the batch against the current block ids.`,
      },
    ]);
  }
  if (!Array.isArray(ops) || ops.length === 0) {
    return fail([{ index: -1, rule: 'empty_batch', message: 'Send at least one op.' }]);
  }
  if (ops.length > MAX_OPS_PER_BATCH) {
    return fail([
      {
        index: -1,
        rule: 'batch_too_large',
        message: `A batch holds at most ${MAX_OPS_PER_BATCH} ops; this one has ${ops.length}. Split it.`,
      },
    ]);
  }

  const before = new Set(suggestionIdsIn(current));
  const state = EditorState.create({ schema: getDocSchema(), doc: docNodeFromJSON(ensureBlockIds(current)) });
  const tr = state.tr;
  const run = new BatchRun(tr, options);

  for (const [index, op] of ops.entries()) {
    try {
      run.apply(op);
    } catch (error) {
      if (error instanceof OpFailure) {
        return fail([{ index, rule: error.rule, message: error.message, ...(error.blockId ? { blockId: error.blockId } : {}) }]);
      }
      return fail([{ index, rule: 'invalid_op', message: error instanceof Error ? error.message : String(error) }]);
    }
  }

  let next: JSONContent;
  try {
    tr.doc.check();
    const { doc: clean } = sanitizeDoc(tr.doc.toJSON() as JSONContent);
    next = ensureBlockIds(clean);
    if (!next.content?.length) next = { type: 'doc', content: [{ type: 'paragraph', attrs: { blockId: newBlockId() } }] };
    docNodeFromJSON(next);
  } catch (error) {
    return fail([
      {
        index: -1,
        rule: 'invalid_result',
        message: `The batch would leave the doc in a shape it cannot hold (${error instanceof Error ? error.message : String(error)}). Check that each op's Markdown is a whole block.`,
      },
    ]);
  }

  const origin: OpsOrigin = { source: 'ops', author: options.author };
  applyDocToYDoc(ydoc, next, origin);
  const after = suggestionIdsIn(next);
  return {
    ok: true,
    applied: ops.length,
    errors: [],
    suggestionIds: after.filter((id) => !before.has(id)),
    // Read back from the Y.Doc, so it matches what the next read reports.
    revision: docRevision(ydoc),
  };
}

/** A short fingerprint of the doc's current state, for ifRevision. */
export function docRevision(ydoc: Y.Doc): string {
  return revisionOf(yDocToDoc(ydoc));
}

/** The same fingerprint, for doc JSON. */
export function revisionOf(json: JSONContent): string {
  return fnv1a(JSON.stringify(json));
}

/**
 * Checks the shape of an op from outside (an agent's JSON), before applying
 * anything. The Zod schema (op-schema.ts) decides; the messages below say what
 * to send instead, in words an agent can act on.
 */
export function validateOpShape(value: unknown, index: number): OpError | null {
  if (docOpSchema.safeParse(value).success) return null;
  return explainOpShape(value, index) ?? { index, rule: 'invalid_op', message: 'That op does not have the shape doc_guide describes.' };
}

function explainOpShape(value: unknown, index: number): OpError | null {
  const bad = (message: string): OpError => ({ index, rule: 'invalid_op', message });
  if (typeof value !== 'object' || value === null) return bad('Each op is an object, such as { "op": "delete", "id": "k3f9x2ab" }.');
  const op = value as Record<string, unknown>;
  if (!OP_NAMES.includes(op.op as (typeof OP_NAMES)[number])) {
    return bad(`"op" must be one of ${OP_NAMES.join(', ')}.`);
  }
  const needsId = op.op !== 'insert';
  if (needsId && typeof op.id !== 'string') return bad(`A ${String(op.op)} op needs "id", a block id from read_doc.`);
  if ((op.op === 'insert' || op.op === 'replace') && typeof op.markdown !== 'string') {
    return bad(`A ${String(op.op)} op needs "markdown": the new blocks, in extended Markdown.`);
  }
  if (op.op === 'setText' && typeof op.text !== 'string') return bad('A setText op needs "text".');
  if (op.op === 'update' && (typeof op.attrs !== 'object' || op.attrs === null)) {
    return bad('An update op needs "attrs", an object such as { "level": 2 }.');
  }
  if (op.op === 'move' && !('after' in op)) return bad('A move op needs "after": a block id, or null for the top.');
  return null;
}

// ---------------------------------------------------------------------------

interface Located {
  node: PMNode;
  pos: number;
  index: number;
}

class BatchRun {
  private readonly schema = getDocSchema();

  constructor(
    private readonly tr: Transaction,
    private readonly options: ApplyOptions,
  ) {}

  private get suggesting(): boolean {
    return this.options.mode === 'suggest';
  }

  apply(op: DocOp): void {
    // Each op is its own suggestion: its deletion and insertion share one id,
    // so a replacement is accepted or rejected whole, and two unrelated ops in
    // one batch can be decided apart.
    this.opSuggestionId = null;
    switch (op.op) {
      case 'insert':
        return this.insert(op);
      case 'replace':
        return this.replace(op);
      case 'update':
        return this.update(op);
      case 'setText':
        return this.setText(op);
      case 'move':
        return this.move(op);
      case 'delete':
        return this.remove(op);
      default:
        throw new OpFailure('invalid_op', `Unknown op "${(op as { op: string }).op}". Use one of ${OP_NAMES.join(', ')}.`);
    }
  }

  // --- the ops --------------------------------------------------------------

  private insert(op: Extract<DocOp, { op: 'insert' }>): void {
    const blocks = this.blocksFrom(op.markdown);
    let at: number;
    if (op.before !== undefined) {
      at = this.find(op.before).pos;
    } else if (op.after === null) {
      at = 0;
    } else if (op.after === undefined) {
      at = this.tr.doc.content.size;
    } else {
      const target = this.find(op.after);
      at = target.pos + target.node.nodeSize;
    }
    this.insertBlocks(at, blocks);
  }

  private replace(op: Extract<DocOp, { op: 'replace' }>): void {
    const target = this.find(op.id);
    const blocks = this.blocksFrom(op.markdown);
    if (this.suggesting) {
      this.requireMarkable(target.node, op.id, 'replace');
      this.markDeleted(target.pos, target.pos + target.node.nodeSize);
      const after = this.find(op.id);
      this.insertBlocks(after.pos + after.node.nodeSize, blocks);
      return;
    }
    // The first new block keeps the old one's id, so comments and links to it survive.
    blocks[0] = blocks[0]!.type.create({ ...blocks[0]!.attrs, blockId: op.id }, blocks[0]!.content, blocks[0]!.marks);
    this.tr.replaceWith(target.pos, target.pos + target.node.nodeSize, blocks);
  }

  private update(op: Extract<DocOp, { op: 'update' }>): void {
    const target = this.find(op.id);
    if (this.suggesting) {
      throw new OpFailure(
        'cannot_suggest',
        `Changing a block's attributes cannot be shown as a suggestion. To propose it, replace block ${op.id} instead, or ask for direct edits.`,
        op.id,
      );
    }
    const known = target.node.type.spec.attrs ?? {};
    const attrs: Record<string, unknown> = { ...target.node.attrs };
    for (const [key, value] of Object.entries(op.attrs)) {
      if (RESERVED_ATTRS.has(key)) {
        throw new OpFailure('reserved_attr', `"${key}" is kept by the system and cannot be set.`, op.id);
      }
      if (!(key in known)) {
        const allowed = Object.keys(known).filter((k) => !RESERVED_ATTRS.has(k));
        throw new OpFailure(
          'unknown_attr',
          `A ${target.node.type.name} block has no "${key}" attribute.${allowed.length ? ` It has: ${allowed.join(', ')}.` : ' It has no attributes to set; use replace.'}`,
          op.id,
        );
      }
      attrs[key] = value;
    }
    try {
      target.node.type.create(attrs, target.node.content, target.node.marks).check();
    } catch (error) {
      throw new OpFailure('invalid_attr', `Those attributes do not fit a ${target.node.type.name} block: ${String(error)}`, op.id);
    }
    this.tr.setNodeMarkup(target.pos, undefined, attrs);
  }

  private setText(op: Extract<DocOp, { op: 'setText' }>): void {
    const target = this.find(op.id);
    if (!target.node.isTextblock && op.find === undefined) {
      throw new OpFailure(
        'not_a_text_block',
        `Block ${op.id} is a ${target.node.type.name}, which holds other blocks. Give "find" to change part of its text, or use replace.`,
        op.id,
      );
    }
    const range = op.find === undefined ? this.wholeText(target) : this.findText(target, op.find, op.id);
    if (this.suggesting) {
      this.requireMarkable(this.tr.doc.resolve(range.from).parent, op.id, 'setText');
      if (range.to > range.from) this.markDeleted(range.from, range.to);
      const at = this.tr.mapping.map(range.to);
      if (op.text) this.insertSuggestedText(at, op.text);
      return;
    }
    if (op.text) {
      this.tr.insertText(op.text, range.from, range.to);
    } else if (range.to > range.from) {
      this.tr.delete(range.from, range.to);
    }
  }

  private move(op: Extract<DocOp, { op: 'move' }>): void {
    if (this.suggesting) {
      throw new OpFailure(
        'cannot_suggest',
        `Moving a block cannot be shown as a suggestion. Propose it in a comment, or ask for direct edits.`,
        op.id,
      );
    }
    if (op.after === op.id) throw new OpFailure('invalid_move', `Block ${op.id} cannot move after itself.`, op.id);
    const source = this.find(op.id);
    if (op.after !== null) this.find(op.after); // Fails clearly if the anchor is unknown.
    const node = source.node;
    this.tr.delete(source.pos, source.pos + node.nodeSize);
    const at = op.after === null ? 0 : (() => {
      const anchor = this.find(op.after);
      return anchor.pos + anchor.node.nodeSize;
    })();
    this.tr.insert(at, node);
  }

  private remove(op: Extract<DocOp, { op: 'delete' }>): void {
    const target = this.find(op.id);
    if (this.suggesting) {
      this.requireMarkable(target.node, op.id, 'delete');
      this.markDeleted(target.pos, target.pos + target.node.nodeSize);
      return;
    }
    this.tr.delete(target.pos, target.pos + target.node.nodeSize);
  }

  // --- helpers --------------------------------------------------------------

  private find(id: string): Located {
    if (typeof id !== 'string' || !BLOCK_ID_PATTERN.test(id)) {
      throw new OpFailure('invalid_block_id', `"${String(id)}" is not a block id. Ids look like k3f9x2ab; read_doc shows them as <!-- b:k3f9x2ab -->.`);
    }
    let found: Located | null = null;
    this.tr.doc.forEach((node, pos, index) => {
      if (!found && node.attrs.blockId === id) found = { node, pos, index };
    });
    if (!found) {
      throw new OpFailure(
        'unknown_block',
        `No block b:${id} in this doc. Ids belong to top-level blocks; call read_doc for the current ids.`,
        id,
      );
    }
    return found;
  }

  private blocksFrom(markdown: string): PMNode[] {
    if (typeof markdown !== 'string' || markdown.trim() === '') {
      throw new OpFailure('empty_markdown', 'The "markdown" is empty. Give the new blocks in extended Markdown (see doc_guide).');
    }
    let json: JSONContent;
    try {
      json = parseMarkdown(markdown).doc;
    } catch (error) {
      throw new OpFailure('invalid_markdown', `That Markdown could not be read as blocks: ${String(error)}`);
    }
    // Fresh ids for every new block, whatever markers the Markdown carried, so
    // an agent cannot clone an existing block's id.
    return (json.content ?? []).map((block) => {
      const node = this.schema.nodeFromJSON({ ...block, attrs: { ...(block.attrs ?? {}), blockId: newBlockId() } });
      return node;
    });
  }

  private insertBlocks(at: number, blocks: PMNode[]): void {
    if (this.suggesting) {
      for (const block of blocks) this.requireMarkable(block, undefined, 'insert');
    }
    this.tr.insert(at, blocks);
    if (this.suggesting) {
      const size = blocks.reduce((sum, block) => sum + block.nodeSize, 0);
      this.tr.addMark(at, at + size, this.suggestionMark('suggestInsert'));
    }
  }

  private insertSuggestedText(at: number, text: string): void {
    const $at = this.tr.doc.resolve(at);
    const inherited = ($at.marks() ?? []).filter((m) => m.type.name !== 'suggestInsert' && m.type.name !== 'suggestDelete');
    this.tr.insert(at, this.schema.text(text, [...inherited, this.suggestionMark('suggestInsert')]));
  }

  /**
   * Proposes removing [from, to). Text this author proposed in an earlier
   * suggestion is really removed, as taking back one's own suggestion should be.
   */
  private markDeleted(from: number, to: number): void {
    const mark = this.suggestionMark('suggestDelete');
    const spans: Array<{ from: number; to: number; node: PMNode }> = [];
    this.tr.doc.nodesBetween(from, to, (node, pos) => {
      if (node.isText) spans.push({ from: Math.max(from, pos), to: Math.min(to, pos + node.nodeSize), node });
    });
    for (const span of spans.reverse()) {
      const ownInsert = span.node.marks.find(
        (m) => m.type.name === 'suggestInsert' && m.attrs.authorId === this.options.author.id,
      );
      if (ownInsert) this.tr.delete(span.from, span.to);
      else if (!span.node.marks.some((m) => m.type.name === 'suggestDelete')) this.tr.addMark(span.from, span.to, mark);
    }
  }

  private opSuggestionId: string | null = null;

  /** One suggestion id per op, for both its deletion and its insertion. */
  private suggestionMark(type: 'suggestInsert' | 'suggestDelete'): PMMark {
    const id = (this.opSuggestionId ??= newBlockId());
    const attrs: SuggestionAttrs = {
      id,
      authorId: this.options.author.id,
      authorKind: this.options.author.kind,
      authorName: this.options.author.name,
      createdAt: new Date().toISOString(),
      threadId: this.options.threadId ?? null,
    };
    return this.schema.marks[type]!.create(attrs);
  }

  /** Refuses, in suggest mode, a change whose text cannot carry a suggestion mark. */
  private requireMarkable(node: PMNode, blockId: string | undefined, what: string): void {
    const markType = this.schema.marks.suggestInsert!;
    let ok = true;
    const visit = (n: PMNode) => {
      if (!ok) return;
      if (n.isTextblock) {
        if (!n.type.allowsMarkType(markType)) ok = false;
        return;
      }
      if (n.isLeaf) {
        ok = false;
        return;
      }
      n.forEach(visit);
    };
    visit(node);
    if (!ok) {
      throw new OpFailure(
        'cannot_suggest',
        `A ${what} touching a ${node.type.name === 'doc' ? 'block' : node.type.name} cannot be shown as a suggestion: code blocks, images and dividers cannot carry suggestion marks. Propose it in a comment reply, or ask for direct edits.`,
        blockId,
      );
    }
  }

  private wholeText(target: Located): { from: number; to: number } {
    return { from: target.pos + 1, to: target.pos + target.node.nodeSize - 1 };
  }

  private findText(target: Located, needle: string, id: string): { from: number; to: number } {
    if (!needle) throw new OpFailure('empty_find', '"find" is empty. Give the exact text to change, or leave it out to replace the whole text.', id);
    const segments: Array<{ pos: number; text: string }> = [];
    target.node.descendants((node, pos) => {
      if (node.isText) segments.push({ pos: target.pos + 1 + pos, text: node.text ?? '' });
    });
    // Positions for each character of the block's text, in order.
    const positions: number[] = [];
    let text = '';
    for (const segment of segments) {
      for (let i = 0; i < segment.text.length; i += 1) positions.push(segment.pos + i);
      text += segment.text;
    }
    const at = text.indexOf(needle);
    if (at < 0) {
      throw new OpFailure(
        'text_not_found',
        `"${needle.length > 60 ? `${needle.slice(0, 60)}…` : needle}" is not in block ${id}. Match its text exactly as read_doc shows it, without Markdown formatting.`,
        id,
      );
    }
    const from = positions[at]!;
    const to = positions[at + needle.length - 1]! + 1;
    if (this.tr.doc.resolve(from).parent !== this.tr.doc.resolve(to).parent) {
      throw new OpFailure('spans_blocks', `"find" must lie within one paragraph or item of block ${id}. Split it into one setText per paragraph.`, id);
    }
    return { from, to };
  }
}

function suggestionIdsIn(json: JSONContent): string[] {
  const ids = new Set<string>();
  const walk = (node: JSONContent) => {
    for (const mark of node.marks ?? []) {
      if ((mark.type === 'suggestInsert' || mark.type === 'suggestDelete') && typeof mark.attrs?.id === 'string') {
        ids.add(mark.attrs.id);
      }
    }
    (node.content ?? []).forEach(walk);
  };
  walk(json);
  return [...ids];
}

/** FNV-1a, 52 bits, as 10 base-36 characters: short, stable and dependency-free. */
function fnv1a(input: string): string {
  let hash = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  const mask = (1n << 64n) - 1n;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= BigInt(input.charCodeAt(i));
    hash = (hash * prime) & mask;
  }
  return (hash >> 12n).toString(36).padStart(10, '0').slice(-10);
}
