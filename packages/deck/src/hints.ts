/** "did you mean" suggestions for names an agent got slightly wrong. */

import type { ZodError } from 'zod';

/** Edit distance counting a swap of two neighbouring letters as one edit. */
function distance(a: string, b: string): number {
  if (a === b) return 0;
  const d: number[][] = Array.from({ length: a.length + 1 }, (_, i) => [i, ...new Array<number>(b.length).fill(0)]);
  for (let j = 0; j <= b.length; j += 1) d[0]![j] = j;
  for (let i = 1; i <= a.length; i += 1) {
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let v = Math.min(d[i - 1]![j]! + 1, d[i]![j - 1]! + 1, d[i - 1]![j - 1]! + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, d[i - 2]![j - 2]! + 1);
      d[i]![j] = v;
    }
  }
  return d[a.length]![b.length]!;
}

const norm = (s: string) => s.toLowerCase().replace(/[\s_-]+/g, '');

/** The closest candidate, when one is close enough to be what was meant. */
export function closest(input: string, candidates: Iterable<string>): string | null {
  let best: string | null = null;
  let bestScore = Infinity;
  const n = norm(input);
  for (const c of candidates) {
    if (c === input) return c;
    const m = norm(c);
    // One name inside the other ("po" for "po_id", "barchart" for "bar") counts as close.
    const inside = Math.min(n.length, m.length) >= 2 && (n.includes(m) || m.includes(n));
    const score = m === n ? 0 : inside ? 1 : distance(n, m);
    if (score < bestScore) {
      best = c;
      bestScore = score;
    }
  }
  if (best === null) return null;
  const length = Math.max(input.length, best.length);
  const limit = length <= 4 ? 1 : length <= 8 ? 2 : 3;
  return bestScore <= limit ? best : null;
}

/** ` did you mean "x"?` or the list of choices when the list is short, or nothing. */
export function didYouMean(input: string, all: readonly string[], listUpTo = 8): string {
  const candidates = [...new Set(all)];
  const hit = closest(input, candidates);
  if (hit) return `; did you mean "${hit}"?`;
  if (candidates.length > 0 && candidates.length <= listUpTo) return `; it has ${candidates.map((c) => `"${c}"`).join(', ')}`;
  return '';
}

/** Zod issues as teaching messages, prefixed with what they belong to. */
export function zodMessages(error: ZodError, prefix: string, knownKeys?: (path: PropertyKey[]) => string[] | undefined): string[] {
  return error.issues.map((issue) => {
    const path = formatPath(issue.path);
    if (issue.code === 'unrecognized_keys') {
      const keys = (issue as { keys: string[] }).keys;
      const known = knownKeys?.(issue.path) ?? [];
      const hints = keys.map((k) => `"${k}"${known.length ? didYouMean(k, known, 16).replace(/^; it has/, ', which is not a field; it takes') : ''}`);
      return `${prefix}${path ? `${path}: ` : ''}unknown field ${hints.join(', ')}`;
    }
    return `${prefix}${path ? `${path}: ` : ''}${issue.message}`;
  });
}

export function formatPath(path: PropertyKey[]): string {
  let out = '';
  for (const p of path) {
    if (typeof p === 'number') out += `[${p}]`;
    else out += out ? `.${String(p)}` : String(p);
  }
  return out;
}
