/**
 * Commenters suggest; they do not edit.
 *
 * A commenter's connection is writable so their typing can land live, as
 * suggestion marks, beside everyone else's. Each update they send is checked
 * here before it is applied, and refused unless all of this holds:
 *
 * - It touches the doc and nothing else: no other part of the shared state.
 * - The doc reads exactly the same with every suggestion rejected as it did
 *   before, so all they changed is suggestions.
 * - Every block keeps the id it had, so comments stay on their blocks. A block
 *   that had no usable id may be given one, as every editor does on load.
 * - A new suggestion is in their own name, exactly as their account has it.
 * - Somebody else's suggestion, a person's or the AI's, is left exactly as it
 *   was: same text, same author, same everything. Only an editor decides it.
 *   Their own they may extend, trim or take back.
 *
 * Anything else is refused, whatever the client is.
 */

import * as Y from 'yjs';
import { resolveSuggestions, yDocToDoc, BLOCK_ID_PATTERN, DOC_FRAGMENT, type JSONContent } from '@open-artifact/doc';

export interface Suggester {
  id: string;
  /** The name their account shows, which their suggestions must carry. */
  name: string;
}

interface SuggestionMark {
  authorId: string;
  authorKind: string;
  authorName: string;
  /** Every attribute, as written, to tell whether anything about it changed. */
  attrs: string;
  /** The text it covers, in order. */
  text: string;
  /** Its pieces disagree about their attributes, such as who wrote it. */
  mixed: boolean;
}

/** Null when the update only touches this person's own suggestions; otherwise why not. */
export function checkSuggestOnlyUpdate(document: Y.Doc, update: Uint8Array, person: Suggester): string | null {
  const before = yDocToDoc(document);

  const trial = new Y.Doc();
  Y.applyUpdate(trial, Y.encodeStateAsUpdate(document));
  let touchedElsewhere = false;
  let after: JSONContent;
  try {
    trial.on('afterTransaction', (transaction: Y.Transaction) => {
      for (const type of transaction.changed.keys()) {
        if (rootNameOf(trial, type) !== DOC_FRAGMENT) touchedElsewhere = true;
      }
    });
    Y.applyUpdate(trial, update);
    after = yDocToDoc(trial);
  } finally {
    trial.destroy();
  }

  if (touchedElsewhere) return 'You can suggest changes to this doc, not make them. Turn on Suggesting.';

  const baseBefore = resolveSuggestions(before, 'reject');
  const baseAfter = resolveSuggestions(after, 'reject');
  if (JSON.stringify(stripIds(baseBefore)) !== JSON.stringify(stripIds(baseAfter))) {
    return 'You can suggest changes to this doc, not make them. Turn on Suggesting.';
  }
  if (!keepsBlockIds(baseBefore, baseAfter)) {
    return 'You can suggest changes to this doc, not make them. Turn on Suggesting.';
  }

  const was = suggestionsIn(before);
  const now = suggestionsIn(after);
  for (const [key, mark] of now) {
    const previous = was.get(key);
    if (!previous) {
      if (mark.mixed || mark.authorId !== person.id || mark.authorKind !== 'user' || mark.authorName !== person.name) {
        return 'A suggestion must be in your own name.';
      }
      continue;
    }
    if (previous.authorId === person.id) {
      // Their own: the text may change as they type, the author may not.
      if (mark.mixed || mark.authorId !== person.id || mark.authorKind !== 'user' || mark.authorName !== person.name) {
        return 'A suggestion must be in your own name.';
      }
      continue;
    }
    if (mark.attrs !== previous.attrs || mark.text !== previous.text) {
      return "Only an editor can change somebody else's suggestion.";
    }
  }
  for (const [key, mark] of was) {
    if (!now.has(key) && mark.authorId !== person.id) {
      return "Only an editor can accept or reject somebody else's suggestion.";
    }
  }
  return null;
}

/** The name of the root shared type a type lives under, or null if unknown. */
function rootNameOf(document: Y.Doc, type: Y.AbstractType<any>): string | null { // eslint-disable-line @typescript-eslint/no-explicit-any
  let current = type;
  while (current._item) current = current._item.parent as typeof type;
  for (const [name, root] of document.share) {
    if (root === current) return name;
  }
  return null;
}

/**
 * Every block, at any depth, that had a usable, unique id still has the same
 * one. The two trees have the same shape (checked before this), so their nodes
 * line up in document order.
 */
function keepsBlockIds(before: JSONContent, after: JSONContent): boolean {
  const was = nodesInOrder(before);
  const now = nodesInOrder(after);
  if (was.length !== now.length) return false;
  const counts = new Map<string, number>();
  for (const node of was) {
    const id = node.attrs?.blockId;
    if (typeof id === 'string') counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  return was.every((node, index) => {
    const id = node.attrs?.blockId;
    const settled = typeof id === 'string' && BLOCK_ID_PATTERN.test(id) && counts.get(id) === 1;
    return !settled || now[index]?.attrs?.blockId === id;
  });
}

function nodesInOrder(node: JSONContent, into: JSONContent[] = []): JSONContent[] {
  for (const child of node.content ?? []) {
    if (child.type === 'text') continue;
    into.push(child);
    nodesInOrder(child, into);
  }
  return into;
}

function stripIds(node: JSONContent): JSONContent {
  const next: JSONContent = { ...node };
  if (next.attrs && 'blockId' in next.attrs) {
    const rest = { ...next.attrs };
    delete rest.blockId;
    next.attrs = rest;
  }
  if (node.content) next.content = node.content.map(stripIds);
  return next;
}

function suggestionsIn(json: JSONContent): Map<string, SuggestionMark> {
  const found = new Map<string, SuggestionMark>();
  const walk = (node: JSONContent) => {
    for (const mark of node.marks ?? []) {
      if (mark.type !== 'suggestInsert' && mark.type !== 'suggestDelete') continue;
      const kind = mark.type === 'suggestInsert' ? 'insert' : 'delete';
      const attrs = mark.attrs ?? {};
      const key = `${kind}:${String(attrs.id ?? '')}`;
      const existing = found.get(key);
      const own = stableJson(attrs);
      const differs = existing !== undefined && existing.attrs !== own;
      // A piece that disagrees with the first is recorded in the text, so any
      // change to it shows, and the whole suggestion is marked mixed.
      const text = (existing?.text ?? '') + (differs ? `\u0000${own}\u0000` : '') + (node.text ?? `[${node.type}]`);
      found.set(key, {
        authorId: existing?.authorId ?? String(attrs.authorId ?? ''),
        authorKind: existing?.authorKind ?? String(attrs.authorKind ?? 'user'),
        authorName: existing?.authorName ?? String(attrs.authorName ?? ''),
        attrs: existing?.attrs ?? own,
        text,
        mixed: (existing?.mixed ?? false) || differs,
      });
    }
    (node.content ?? []).forEach(walk);
  };
  walk(json);
  return found;
}

function stableJson(value: Record<string, unknown>): string {
  return JSON.stringify(Object.keys(value).sort().map((key) => [key, value[key]]));
}
