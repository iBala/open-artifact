import type { JSONContent } from '@tiptap/core';

const ALPHABET = '0123456789abcdefghijklmnopqrstuvwxyz';

/** A short random block id, e.g. "k3f9x2ab". 36^8 ≈ 2.8e12 values. */
export function newBlockId(): string {
  const bytes = new Uint8Array(8);
  globalThis.crypto.getRandomValues(bytes);
  let id = '';
  for (const b of bytes) id += ALPHABET[b % 36];
  return id;
}

export const BLOCK_ID_PATTERN = /^[0-9a-z]{4,32}$/;

/**
 * Gives every top-level block an id, keeping the ids it already has and
 * replacing duplicates. Returns a new document; the input is not changed.
 */
export function ensureBlockIds(doc: JSONContent): JSONContent {
  const seen = new Set<string>();
  const content = (doc.content ?? []).map((node) => {
    const current = node.attrs?.blockId;
    const keep = typeof current === 'string' && BLOCK_ID_PATTERN.test(current) && !seen.has(current);
    const blockId = keep ? (current as string) : newBlockId();
    seen.add(blockId);
    return { ...node, attrs: { ...(node.attrs ?? {}), blockId } };
  });
  return { ...doc, content };
}

/** The ids of the top-level blocks, in order. */
export function blockIdsOf(doc: JSONContent): string[] {
  return (doc.content ?? []).map((node) => String(node.attrs?.blockId ?? ''));
}
