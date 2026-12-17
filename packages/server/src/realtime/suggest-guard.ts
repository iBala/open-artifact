/**
 * Commenters suggest; they do not edit.
 *
 * A commenter's connection is writable so their typing can land live, as
 * suggestion marks, beside everyone else's. Each update they send is checked
 * here before it is applied: the document must read exactly the same with
 * every suggestion rejected as it did before, so all they changed is
 * suggestions. New suggestions must carry their own name, and they may not
 * take back anybody else's. Anything else is refused, whatever the client is.
 */

import * as Y from 'yjs';
import { resolveSuggestions, yDocToDoc, type JSONContent } from '@open-artifact/doc';

interface SuggestionMark {
  id: string;
  kind: 'insert' | 'delete';
  authorId: string;
}

/** Null when the update only touches this person's own suggestions; otherwise why not. */
export function checkSuggestOnlyUpdate(document: Y.Doc, update: Uint8Array, userId: string): string | null {
  const before = yDocToDoc(document);

  const trial = new Y.Doc();
  Y.applyUpdate(trial, Y.encodeStateAsUpdate(document));
  Y.applyUpdate(trial, update);
  const after = yDocToDoc(trial);
  trial.destroy();

  if (JSON.stringify(base(before)) !== JSON.stringify(base(after))) {
    return 'You can suggest changes to this doc, not make them. Turn on Suggesting.';
  }

  const was = suggestionsIn(before);
  const now = suggestionsIn(after);
  for (const [key, mark] of now) {
    if (!was.has(key) && mark.authorId !== userId) {
      return 'A suggestion must be in your own name.';
    }
  }
  for (const [key, mark] of was) {
    if (!now.has(key) && mark.authorId !== userId) {
      return "Only an editor can accept or reject somebody else's suggestion.";
    }
  }
  return null;
}

/** The doc as it reads with every suggestion rejected, and with block ids set aside. */
function base(json: JSONContent): JSONContent {
  return stripIds(resolveSuggestions(json, 'reject'));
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
      const id = String(mark.attrs?.id ?? '');
      found.set(`${kind}:${id}`, { id, kind, authorId: String(mark.attrs?.authorId ?? '') });
    }
    (node.content ?? []).forEach(walk);
  };
  walk(json);
  return found;
}
