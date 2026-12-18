/**
 * Stable ids for the things inside a dashboard. Comments, operations and
 * suggestions all address things by id, like `b:` blocks in docs.
 *
 *   w:k3f9x2ab  a widget
 *   f:k3f9x2ab  a filter
 *   s:k3f9x2ab  a section or tab
 *   d:k3f9x2ab  a dataset
 */

export type IdKind = 'w' | 'f' | 's' | 'd';

export const ID_KINDS: Record<IdKind, string> = { w: 'widget', f: 'filter', s: 'section', d: 'dataset' };

const ALPHABET = '0123456789abcdefghijklmnopqrstuvwxyz';

/** The part after the prefix: 1 to 32 lowercase letters, digits, "_" or "-", starting with a letter or digit. */
const BODY = '[0-9a-z][0-9a-z_-]{0,31}';

export const ID_PATTERNS: Record<IdKind, RegExp> = {
  w: new RegExp(`^w:${BODY}$`),
  f: new RegExp(`^f:${BODY}$`),
  s: new RegExp(`^s:${BODY}$`),
  d: new RegExp(`^d:${BODY}$`),
};

interface CryptoLike {
  getRandomValues(bytes: Uint8Array): Uint8Array;
}

function randomBytes(count: number): Uint8Array {
  const bytes = new Uint8Array(count);
  const crypto = (globalThis as unknown as { crypto?: CryptoLike }).crypto;
  if (crypto?.getRandomValues) crypto.getRandomValues(bytes);
  else for (let i = 0; i < count; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  return bytes;
}

/** A new random id with the given prefix, e.g. newId('w') → "w:k3f9x2ab". 36^8 ≈ 2.8e12 values. */
export function newId(kind: IdKind): string {
  let body = '';
  for (const b of randomBytes(8)) body += ALPHABET[b % 36];
  return `${kind}:${body}`;
}

export const newWidgetId = (): string => newId('w');
export const newFilterId = (): string => newId('f');
export const newSectionId = (): string => newId('s');
export const newDatasetId = (): string => newId('d');

export function isId(kind: IdKind, value: unknown): value is string {
  return typeof value === 'string' && ID_PATTERNS[kind].test(value);
}

/** The kind of an id from its prefix, or null when it is not an id. */
export function kindOfId(value: unknown): IdKind | null {
  if (typeof value !== 'string') return null;
  for (const kind of Object.keys(ID_PATTERNS) as IdKind[]) {
    if (ID_PATTERNS[kind].test(value)) return kind;
  }
  return null;
}

/** A pending suggestion's id, e.g. "sg:k3f9x2ab". */
export function newSuggestionId(): string {
  let body = '';
  for (const b of randomBytes(8)) body += ALPHABET[b % 36];
  return `sg:${body}`;
}
