/**
 * A deck in a Y.Doc.
 *
 *   deck         title, meta, theme, settings
 *   slides       id → Y.Map of the slide's own fields, with `rank`
 *   elements     id → Y.Map of the element, with `slide` and `rank`
 *   suggestions  id → the suggestion
 *
 * Order is a number on each entry rather than an array, so two people moving
 * things at once can never leave a slide listed twice. Each field is its own
 * key: one person drags a box while another retypes it, and both land.
 */

import * as Y from 'yjs';
import { DECK_VERSION, Element, SlideFields, Suggestion, emptyDeck, safeParseDeck, Meta, Settings, Theme, type Deck, type Slide } from './schema.js';

export const YKEYS = { deck: 'deck', slides: 'slides', elements: 'elements', suggestions: 'suggestions' } as const;

/** JSON with sorted keys and no undefined, so equal values are equal text. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map((v) => canonicalJson(v ?? null)).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value)
      .filter((k) => (value as Record<string, unknown>)[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonicalJson((value as Record<string, unknown>)[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

function fnv1a(text: string): string {
  let a = 0x811c9dc5;
  let b = 0x1000193;
  for (let i = 0; i < text.length; i += 1) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193) >>> 0;
    b = Math.imul(b ^ (c + (i & 0xff)), 0x01000193) >>> 0;
  }
  return a.toString(16).padStart(8, '0') + b.toString(16).padStart(8, '0');
}

export function deckRevision(deck: Deck): string {
  return fnv1a(canonicalJson(deck));
}

type Fields = Record<string, unknown>;

function putFields(target: Y.Map<unknown>, fields: Fields): void {
  for (const [key, value] of Object.entries(fields)) {
    if (value === undefined) {
      if (target.has(key)) target.delete(key);
    } else if (!target.has(key) || canonicalJson(target.get(key)) !== canonicalJson(value)) target.set(key, value);
  }
  for (const key of [...target.keys()]) if (!(key in fields)) target.delete(key);
}

/** Makes a map of entries hold exactly these, touching only what differs. */
function putEntries(target: Y.Map<unknown>, entries: Array<[string, Fields]>): void {
  const wanted = new Set(entries.map(([id]) => id));
  for (const id of [...target.keys()]) if (!wanted.has(id)) target.delete(id);
  for (const [id, fields] of entries) {
    const existing = target.get(id);
    if (existing instanceof Y.Map) putFields(existing, fields);
    else {
      const map = new Y.Map<unknown>();
      for (const [key, value] of Object.entries(fields)) if (value !== undefined) map.set(key, value);
      target.set(id, map);
    }
  }
}

/**
 * Ranks for ids in order, keeping as many existing ranks as possible so a
 * move changes one entry, not all of them.
 */
export function ranksFor(ids: string[], existing: (id: string) => number | undefined): Map<string, number> {
  const known = ids.map((id) => existing(id));
  // Longest increasing run of ranks that can stay.
  const best: number[] = [];
  const from: number[] = [];
  let end = -1;
  known.forEach((rank, i) => {
    best[i] = rank === undefined ? 0 : 1;
    from[i] = -1;
    if (rank === undefined) return;
    for (let j = 0; j < i; j += 1) {
      if (known[j] !== undefined && known[j]! < rank && best[j]! + 1 > best[i]!) {
        best[i] = best[j]! + 1;
        from[i] = j;
      }
    }
    if (end < 0 || best[i]! > best[end]!) end = i;
  });
  const keep = new Set<number>();
  for (let i = end; i >= 0; i = from[i]!) keep.add(i);
  const out = new Map<string, number>();
  let i = 0;
  let previous: number | null = null;
  while (i < ids.length) {
    if (keep.has(i)) {
      previous = known[i]!;
      out.set(ids[i]!, previous);
      i += 1;
      continue;
    }
    let j = i;
    while (j < ids.length && !keep.has(j)) j += 1;
    const next: number | null = j < ids.length ? known[j]! : null;
    const count = j - i;
    const start: number = previous ?? (next === null ? 0 : next - count - 1);
    const step: number = next === null ? 1 : (next - start) / (count + 1);
    if (step < 1e-9) return new Map(ids.map((id, k) => [id, k + 1])); // No room left between two: number afresh.
    for (let k = 0; k < count; k += 1) out.set(ids[i + k]!, start + step * (k + 1));
    previous = start + step * count;
    i = j;
  }
  return out;
}

export function writeDeck(ydoc: Y.Doc, deck: Deck, origin: unknown = 'server'): void {
  ydoc.transact(() => {
    putFields(ydoc.getMap(YKEYS.deck), { v: DECK_VERSION, title: deck.title, meta: deck.meta, theme: deck.theme, settings: deck.settings });
    const slides = ydoc.getMap<unknown>(YKEYS.slides);
    const elements = ydoc.getMap<unknown>(YKEYS.elements);
    const rankIn = (map: Y.Map<unknown>, slide?: string) => (id: string) => {
      const entry = map.get(id);
      if (!(entry instanceof Y.Map) || (slide !== undefined && entry.get('slide') !== slide)) return undefined;
      const rank = entry.get('rank');
      return typeof rank === 'number' && Number.isFinite(rank) ? rank : undefined;
    };
    const slideRanks = ranksFor(deck.slides.map((s) => s.id), rankIn(slides));
    putEntries(
      slides,
      deck.slides.map(({ id, elements: _elements, ...fields }) => [id, { ...fields, rank: slideRanks.get(id)! }]),
    );
    putEntries(
      elements,
      deck.slides.flatMap((slide) => {
        const ranks = ranksFor(slide.elements.map((e) => e.id), rankIn(elements, slide.id));
        return slide.elements.map(({ id, ...fields }): [string, Fields] => [id, { ...fields, slide: slide.id, rank: ranks.get(id)! }]);
      }),
    );
    const held = ydoc.getMap<unknown>(YKEYS.suggestions);
    const wanted = new Map(deck.suggestions.map((s) => [s.id, s]));
    for (const id of [...held.keys()]) if (!wanted.has(id)) held.delete(id);
    for (const [id, s] of wanted) if (canonicalJson(held.get(id)) !== canonicalJson(s)) held.set(id, s);
  }, origin);
}

export interface ReadResult {
  deck: Deck;
  /** What was in the document but is not valid, so was left out. */
  dropped: string[];
}

const plain = (map: Y.Map<unknown>): Fields => Object.fromEntries([...map.entries()].map(([k, v]) => [k, v instanceof Y.AbstractType ? v.toJSON() : v]));

/** Reads a deck leniently: an entry that does not parse is left out, never fatal. */
export function readYDoc(ydoc: Y.Doc): ReadResult {
  const dropped: string[] = [];
  const root = ydoc.getMap<unknown>(YKEYS.deck);
  const title = root.get('title');
  const base = emptyDeck(typeof title === 'string' && title.trim() ? title.slice(0, 300) : 'Untitled deck');
  const field = <T>(key: string, schema: { safeParse(v: unknown): { success: boolean; data?: T } }, fallback: T): T => {
    if (!root.has(key)) return fallback;
    const parsed = schema.safeParse(root.get(key));
    if (parsed.success) return parsed.data as T;
    dropped.push(key);
    return fallback;
  };
  if (root.has('title') && (typeof title !== 'string' || !title.trim() || title.length > 300)) dropped.push('title');
  base.meta = field('meta', Meta, base.meta);
  base.theme = field('theme', Theme, base.theme);
  base.settings = field('settings', Settings, base.settings);

  const slides = new Map<string, { rank: number; slide: Slide }>();
  ydoc.getMap<unknown>(YKEYS.slides).forEach((entry, id) => {
    const { rank, ...fields } = entry instanceof Y.Map ? plain(entry) : ({ rank: null } as Fields);
    const parsed = SlideFields.safeParse({ ...fields, id });
    if (!parsed.success || typeof rank !== 'number' || !Number.isFinite(rank)) dropped.push(id);
    else slides.set(id, { rank, slide: { ...parsed.data, elements: [] } });
  });
  const ranked: Array<{ rank: number; slide: string; element: Element }> = [];
  ydoc.getMap<unknown>(YKEYS.elements).forEach((entry, id) => {
    const { rank, slide, ...fields } = entry instanceof Y.Map ? plain(entry) : ({} as Fields);
    const parsed = Element.safeParse({ ...fields, id });
    if (!parsed.success || typeof rank !== 'number' || !Number.isFinite(rank) || typeof slide !== 'string' || !slides.has(slide)) dropped.push(id);
    else ranked.push({ rank, slide, element: parsed.data });
  });
  ranked.sort((a, b) => a.rank - b.rank || (a.element.id < b.element.id ? -1 : 1));
  for (const { slide, element } of ranked) slides.get(slide)!.slide.elements.push(element);
  base.slides = [...slides.values()].sort((a, b) => a.rank - b.rank || (a.slide.id < b.slide.id ? -1 : 1)).map((s) => s.slide);
  ydoc.getMap<unknown>(YKEYS.suggestions).forEach((entry, id) => {
    const parsed = Suggestion.safeParse(entry);
    if (parsed.success && parsed.data.id === id) base.suggestions.push(parsed.data);
    else dropped.push(id);
  });
  base.suggestions.sort((a, b) => (a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : a.id < b.id ? -1 : 1));
  return { deck: base, dropped };
}

export function yDocToDeck(ydoc: Y.Doc): Deck {
  return readYDoc(ydoc).deck;
}

export function deckToYDoc(deck: Deck): Y.Doc {
  const ydoc = new Y.Doc();
  writeDeck(ydoc, deck, 'seed');
  return ydoc;
}

export { safeParseDeck };
