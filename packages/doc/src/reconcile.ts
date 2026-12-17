/**
 * Carrying block ids across a whole-doc replacement.
 *
 * When a doc is replaced by new Markdown (the CLI, update_artifact, a PUT), the
 * parser mints a fresh id for every block. Ids are what comments, suggestions
 * and agents hold on to, so a replacement that changes one paragraph must not
 * orphan the comments on the other forty. This matches the new blocks to the
 * old ones and gives each match its old id:
 *
 * 1. A block whose id was written out (`<!-- b:id -->`) and still exists keeps it.
 * 2. Blocks that are unchanged are matched in order (longest common subsequence).
 *    Unchanged blocks that moved are then matched by content anywhere.
 * 3. Between two matches, leftover new and old blocks of the same type pair up
 *    in order: that is a block edited in place, and it keeps its id.
 *
 * Anything left is new and keeps its fresh id.
 */

import type { JSONContent } from '@tiptap/core';
import { newBlockId } from './ids.js';

/** The LCS table is quadratic; past this many blocks, match only by marker and in-place pairing. */
const MAX_LCS_CELLS = 4_000_000;

export function carryBlockIds(previous: JSONContent, next: JSONContent): JSONContent {
  const oldBlocks = previous.content ?? [];
  const newBlocks = next.content ?? [];
  if (oldBlocks.length === 0 || newBlocks.length === 0) return next;

  const oldIds = oldBlocks.map(idOf);
  const oldIdSet = new Set(oldIds.filter((id): id is string => id !== null));
  const assigned: (string | null)[] = newBlocks.map(() => null);
  const used = new Set<string>();

  // 1. Ids written out explicitly and still present.
  newBlocks.forEach((block, index) => {
    const id = idOf(block);
    if (id && oldIdSet.has(id) && !used.has(id)) {
      assigned[index] = id;
      used.add(id);
    }
  });

  // 2. Unchanged blocks, in order.
  const oldKeys = oldBlocks.map(signature);
  const newKeys = newBlocks.map(signature);
  const pairs: [number, number][] = [];
  if (oldBlocks.length * newBlocks.length <= MAX_LCS_CELLS) {
    const n = oldBlocks.length;
    const m = newBlocks.length;
    const table = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
    for (let i = n - 1; i >= 0; i -= 1) {
      for (let j = m - 1; j >= 0; j -= 1) {
        table[i]![j] =
          oldKeys[i] === newKeys[j] ? table[i + 1]![j + 1]! + 1 : Math.max(table[i + 1]![j]!, table[i]![j + 1]!);
      }
    }
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
      if (oldKeys[i] === newKeys[j]) {
        pairs.push([i, j]);
        i += 1;
        j += 1;
      } else if (table[i + 1]![j]! >= table[i]![j + 1]!) i += 1;
      else j += 1;
    }
  }
  for (const [i, j] of pairs) {
    const id = oldIds[i];
    if (id && assigned[j] === null && !used.has(id)) {
      assigned[j] = id;
      used.add(id);
    }
  }

  // 2b. Unchanged blocks that moved: same content, anywhere, first come first served.
  newBlocks.forEach((_, j) => {
    if (assigned[j] !== null) return;
    const i = oldKeys.findIndex((key, index) => key === newKeys[j] && oldIds[index] && !used.has(oldIds[index]!));
    if (i < 0) return;
    assigned[j] = oldIds[i]!;
    used.add(oldIds[i]!);
  });

  // 3. Edited in place: leftovers of the same type between the same two anchors.
  const anchors: [number, number][] = [[-1, -1], ...pairs, [oldBlocks.length, newBlocks.length]];
  for (let k = 0; k + 1 < anchors.length; k += 1) {
    const [oldFrom, newFrom] = anchors[k]!;
    const [oldTo, newTo] = anchors[k + 1]!;
    const leftoverOld: number[] = [];
    for (let i = oldFrom + 1; i < oldTo; i += 1) {
      const id = oldIds[i];
      if (id && !used.has(id)) leftoverOld.push(i);
    }
    for (let j = newFrom + 1; j < newTo; j += 1) {
      if (assigned[j] !== null) continue;
      const match = leftoverOld.findIndex((i) => oldBlocks[i]!.type === newBlocks[j]!.type);
      if (match < 0) continue;
      const id = oldIds[leftoverOld[match]!]!;
      assigned[j] = id;
      used.add(id);
      leftoverOld.splice(0, match + 1); // Keep order: nothing before the match pairs later.
    }
  }

  // Fresh ids must not collide with a carried one.
  return {
    ...next,
    content: newBlocks.map((block, index) => {
      const id = assigned[index];
      if (id) return withId(block, id);
      const own = idOf(block);
      return own && used.has(own) ? withId(block, newBlockId()) : block;
    }),
  };
}

function idOf(block: JSONContent): string | null {
  const id = block.attrs?.blockId;
  return typeof id === 'string' && id ? id : null;
}

function withId(block: JSONContent, id: string): JSONContent {
  return { ...block, attrs: { ...(block.attrs ?? {}), blockId: id } };
}

/** What a block is, without its id: two blocks with the same signature are the same block. */
function signature(block: JSONContent): string {
  return JSON.stringify(block, (key, value: unknown) => (key === 'blockId' ? undefined : value));
}
