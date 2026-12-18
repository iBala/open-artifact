/**
 * The live-editing guard (the driver's `guard`, F1): what a person's editor
 * may change over the realtime connection, outside the ops pipeline.
 *
 * - Viewers and commenters may not change the structure at all.
 * - Editors may change anything that still parses, except dataset
 *   references: which version a dataset points at, its schema, access and
 *   source change only through data ops on the server, so a browser can
 *   never repoint a dashboard at another blob or turn a per-viewer dataset
 *   into a shared one.
 */

import * as Y from 'yjs';
import { validateDashboard } from './safety.js';
import { canonicalJson, readYDoc, structureRevision } from './ydoc.js';

export type LiveRole = 'viewer' | 'commenter' | 'editor' | 'owner';

export interface LiveCheck {
  ok: boolean;
  reason?: string;
}

export function checkLiveUpdate(before: Y.Doc, update: Uint8Array, role: LiveRole): LiveCheck {
  const after = new Y.Doc();
  Y.applyUpdate(after, Y.encodeStateAsUpdate(before));
  try {
    Y.applyUpdate(after, update);
  } catch {
    return { ok: false, reason: 'The update could not be read.' };
  }
  const was = readYDoc(before).structure;
  const now = readYDoc(after);
  if (role === 'viewer' || role === 'commenter') {
    return structureRevision(was) === structureRevision(now.structure)
      ? { ok: true }
      : { ok: false, reason: `A ${role} cannot change the dashboard.` };
  }
  if (now.dropped.length) return { ok: false, reason: `The update leaves invalid entries: ${now.dropped.join(', ')}.` };
  if (canonicalJson(was.datasets) !== canonicalJson(now.structure.datasets)) {
    return { ok: false, reason: 'Datasets change only through data operations (put_dataset and the like), not live edits.' };
  }
  // Changed widgets must still be safe to render.
  const old = new Map(was.widgets.map((w) => [w.id, canonicalJson(w)]));
  const changed = new Set(now.structure.widgets.filter((w) => old.get(w.id) !== canonicalJson(w)).map((w) => w.id));
  if (changed.size) {
    const unsafe = validateDashboard(now.structure).find((i) => changed.has(i.id) && (i.rule === 'unsafe_markdown' || i.rule === 'unsafe_src'));
    if (unsafe) return { ok: false, reason: unsafe.message };
  }
  return { ok: true };
}
