/**
 * Stable ids inside a deck. Comments, operations and suggestions address
 * things by id, like `b:` blocks in docs.
 *
 *   s:k3f9x2ab  a slide
 *   e:k3f9x2ab  an element on a slide
 *   sg:k3f9x2ab a pending suggestion
 */

export type IdKind = 's' | 'e' | 'sg';

const ALPHABET = '0123456789abcdefghijklmnopqrstuvwxyz';
const BODY = '[0-9a-z][0-9a-z_-]{0,31}';

export const ID_PATTERNS: Record<IdKind, RegExp> = {
  s: new RegExp(`^s:${BODY}$`),
  e: new RegExp(`^e:${BODY}$`),
  sg: new RegExp(`^sg:${BODY}$`),
};

interface CryptoLike {
  getRandomValues(bytes: Uint8Array): Uint8Array;
}

/** A new random id, e.g. newId('s') → "s:k3f9x2ab". 36^8 ≈ 2.8e12 values. */
export function newId(kind: IdKind): string {
  const bytes = new Uint8Array(8);
  const crypto = (globalThis as unknown as { crypto?: CryptoLike }).crypto;
  if (crypto?.getRandomValues) crypto.getRandomValues(bytes);
  else for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  let body = '';
  for (const b of bytes) body += ALPHABET[b % 36];
  return `${kind}:${body}`;
}

export function isId(kind: IdKind, value: unknown): value is string {
  return typeof value === 'string' && ID_PATTERNS[kind].test(value);
}
