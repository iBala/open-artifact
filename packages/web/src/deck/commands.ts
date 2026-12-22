/**
 * What the editor's buttons and keys do, as deck operations. Everything new
 * gets its id here, so a draft of suggested changes replays to the same thing.
 */

import { LAYOUTS, elementIsEmpty, newId, parseText, slotOf, textOf, type Deck, type DeckOp, type Element, type ElementType, type LayoutName, type Slide } from '@open-artifact/deck';
import { boundsOf } from './geometry';

export function newSlideOp(layout: LayoutName, after: string | null): { op: DeckOp; id: string } {
  const id = newId('s');
  // Every slot is there from the start, empty, with its prompt showing.
  const content = Object.fromEntries(
    LAYOUTS[layout].slots.map((slot) => [slot.role, slot.role === 'image' ? { type: 'image', id: newId('e'), props: {} } : { type: 'text', id: newId('e'), props: { text: '' } }]),
  );
  return { id, op: { op: 'add_slide', id, after, layout, content } };
}

export function duplicateSlideOp(slide: Slide): { op: DeckOp; id: string } {
  const id = newId('s');
  return { id, op: { op: 'duplicate_slide', id: slide.id, new_id: id, element_ids: Object.fromEntries(slide.elements.map((el) => [el.id, newId('e')])) } };
}

const STARTERS: Record<ElementType, Record<string, unknown>> = {
  text: { text: '' },
  shape: { shape: 'rectangle' },
  line: { end: 'arrow' },
  image: {},
  table: { rows: [['Item', 'First', 'Second'], ['One', '', ''], ['Two', '', '']] },
  chart: { kind: 'bar', categories: ['Q1', 'Q2', 'Q3', 'Q4'], series: [{ name: 'Series 1', values: [12, 18, 15, 24] }] },
  stat: { value: '42%', label: 'What it measures' },
  code: { code: '// code' },
};

/** A new object: into an empty slot that takes it when there is one, otherwise the middle. */
export function newElementOps(slide: Slide, type: ElementType, props: Record<string, unknown> = {}, frame?: Partial<Element['frame']>): { ops: DeckOp[]; id: string } {
  const all = { ...STARTERS[type], ...props };
  if (type === 'image') {
    const waiting = slide.elements.find((el) => el.type === 'image' && !el.props.src);
    if (waiting && all.src) return { id: waiting.id, ops: [{ op: 'update_element', id: waiting.id, props: { src: all.src, ...(all.alt ? { alt: all.alt } : {}) } }] };
  }
  const id = newId('e');
  const prompt = ['chart', 'table', 'stat', 'code', 'image'].includes(type)
    ? slide.elements.find((el) => (el.type === 'text' || el.type === 'image') && elementIsEmpty(el) && slotOf(slide.layout, el.role)?.type === 'any')
    : undefined;
  if (prompt && !frame) {
    return { id, ops: [{ op: 'delete_element', id: prompt.id }, { op: 'add_element', slide: slide.id, element: { id, type, props: all, role: prompt.role, frame: prompt.frame } }] };
  }
  return { id, ops: [{ op: 'add_element', slide: slide.id, element: { id, type, props: all, ...(frame ? { frame } : {}) } }] };
}

/** What is put on the clipboard. */
export interface Clip { from: string; elements: Element[]; slides?: Slide[] }
export const CLIP_TYPE = 'application/x-open-artifact-deck';

export function readClip(text: string): Clip | null {
  try {
    const clip = JSON.parse(text) as Clip;
    return clip && typeof clip.from === 'string' && Array.isArray(clip.elements) ? clip : null;
  } catch {
    return null;
  }
}

/** Copies land beside what is already there, not on top of it. */
export function pasteOps(slide: Slide, elements: Element[]): { ops: DeckOp[]; ids: string[] } {
  const taken = (x: number, y: number) => slide.elements.some((el) => Math.abs(el.frame.x - x) < 2 && Math.abs(el.frame.y - y) < 2);
  let shift = 0;
  while (shift < 400 && elements.some((el) => taken(el.frame.x + shift, el.frame.y + shift))) shift += 40;
  const roles = new Set(slide.elements.map((el) => el.role));
  const ids: string[] = [];
  const ops = elements.map((el): DeckOp => {
    const id = newId('e');
    ids.push(id);
    const { role, ...rest } = el;
    // Its look came from its slot; without the slot, the look has to come along.
    const keep = role && !roles.has(role) && slotOf(slide.layout, role);
    const element = { ...rest, id, frame: { ...el.frame, x: el.frame.x + shift, y: el.frame.y + shift }, ...(keep ? { role } : {}) };
    return { op: 'add_element', slide: slide.id, element: JSON.parse(JSON.stringify(element)) as Record<string, unknown> };
  });
  return { ops, ids };
}

/** Bullets or numbers on every line, or off again. */
export function toggleList(text: string, kind: 'bullet' | 'number'): string {
  const paras = parseText(text);
  const on = paras.filter((p) => p.runs.length).every((p) => p.kind === kind);
  let n = 0;
  return textOf(paras.map((p) => (!p.runs.length ? p : on ? { ...p, kind: 'p' as const, level: 0 } : { ...p, kind, ...(kind === 'number' ? { number: (n += 1) } : {}) })));
}

export const slideAfter = (deck: Deck, id: string, by: 1 | -1): string | null => deck.slides[deck.slides.findIndex((s) => s.id === id) + by]?.id ?? null;

/** Moving a slide to sit at `index` in the list as it is now. */
export function moveSlideOp(deck: Deck, id: string, index: number): DeckOp | null {
  const from = deck.slides.findIndex((s) => s.id === id);
  if (from < 0 || index === from || index === from + 1) return null;
  return { op: 'move_slide', id, after: index <= 0 ? null : deck.slides[index - 1]!.id };
}

/** The next object in reading order, for Tab. */
export function nextElement(slide: Slide, current: string | null, by: 1 | -1): string | null {
  const order = [...slide.elements].sort((a, b) => { const p = boundsOf(a); const q = boundsOf(b); return Math.abs(p.y - q.y) > 40 ? p.y - q.y : p.x - q.x; });
  if (!order.length) return null;
  const at = order.findIndex((el) => el.id === current);
  return order[at < 0 ? (by === 1 ? 0 : order.length - 1) : (at + by + order.length) % order.length]!.id;
}
