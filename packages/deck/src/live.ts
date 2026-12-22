/**
 * What a person's editor may write over the live connection. An editor may
 * change anything that leaves a valid deck; a commenter, nothing: their
 * suggestions go through the server as operations.
 */

import * as Y from 'yjs';
import { canonicalJson, deckRevision, readYDoc } from './ydoc.js';

export interface LiveCheck {
  ok: boolean;
  reason?: string;
}

export function checkLiveUpdate(before: Y.Doc, update: Uint8Array, role: 'viewer' | 'commenter' | 'editor'): LiveCheck {
  const after = new Y.Doc();
  try {
    Y.applyUpdate(after, Y.encodeStateAsUpdate(before));
    Y.applyUpdate(after, update);
  } catch {
    return { ok: false, reason: 'The update could not be read.' };
  }
  const was = readYDoc(before).deck;
  const now = readYDoc(after);
  after.destroy();
  if (role !== 'editor') return deckRevision(was) === deckRevision(now.deck) ? { ok: true } : { ok: false, reason: `A ${role} cannot change the deck.` };
  // An object left behind by a slide somebody else just deleted is not this editor's doing.
  const bad = now.dropped.filter((id) => !id.startsWith('e:') || !orphan(before, update, id));
  if (bad.length) return { ok: false, reason: `The update leaves invalid entries: ${bad.slice(0, 5).join(', ')}.` };
  // Suggestions name their author, so only the server writes them; an editor may clear them by deciding.
  const held = new Map(was.suggestions.map((s) => [s.id, canonicalJson(s)]));
  if (now.deck.suggestions.some((s) => held.get(s.id) !== canonicalJson(s))) return { ok: false, reason: 'Suggestions are added through the server.' };
  return { ok: true };
}

function orphan(before: Y.Doc, update: Uint8Array, id: string): boolean {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, Y.encodeStateAsUpdate(before));
  Y.applyUpdate(doc, update);
  const entry = doc.getMap<unknown>('elements').get(id);
  const slide = entry instanceof Y.Map ? entry.get('slide') : null;
  return typeof slide === 'string' && !doc.getMap('slides').has(slide);
}
