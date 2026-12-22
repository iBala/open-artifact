/**
 * The layouts. A layout is a set of slots; an element fills a slot by having
 * its role. The slot gives the element its place when the layout is applied,
 * and its look (size, alignment) for as long as the slide keeps the layout.
 */

import type { ElementType, Frame, LayoutName, Role, Style } from './schema.js';

export interface Slot {
  role: Role;
  /** What goes there; 'any' takes a chart, table, image, big number, code or text. */
  type: 'text' | 'image' | 'any';
  frame: Frame;
  style?: Style;
  placeholder: string;
}

export interface Layout {
  label: string;
  use: string;
  slots: Slot[];
}

const M = 120;
const f = (x: number, y: number, w: number, h: number): Frame => ({ x, y, w, h });
const TITLE: Slot = { role: 'title', type: 'text', frame: f(M, 88, 1680, 150), style: { size: 72, valign: 'middle' }, placeholder: 'Add a title' };
const BODY_Y = 280;
const BODY_H = 660;
const body = (role: Role, x: number, w: number, y = BODY_Y, h = BODY_H): Slot => ({ role, type: 'text', frame: f(x, y, w, h), style: { size: 44 }, placeholder: 'Add text' });

export const LAYOUTS: Record<LayoutName, Layout> = {
  title: {
    label: 'Title',
    use: 'The first slide: the deck’s name and one line about it.',
    slots: [
      { role: 'kicker', type: 'text', frame: f(M, 120, 1200, 60), style: { size: 34, color: 'muted' }, placeholder: 'Company or date' },
      { role: 'title', type: 'text', frame: f(M, 360, 1560, 340), style: { size: 128, valign: 'bottom', line_height: 1.05 }, placeholder: 'Deck title' },
      { role: 'subtitle', type: 'text', frame: f(M, 740, 1320, 160), style: { size: 48 }, placeholder: 'One line about it' },
    ],
  },
  section: {
    label: 'Section',
    use: 'Opens a new part of a longer deck.',
    slots: [
      { role: 'title', type: 'text', frame: f(M, 380, 1560, 240), style: { size: 96, valign: 'bottom', line_height: 1.08 }, placeholder: 'Section title' },
      { role: 'subtitle', type: 'text', frame: f(M, 660, 1320, 160), style: { size: 46 }, placeholder: 'What this part covers' },
    ],
  },
  title_content: { label: 'Title and text', use: 'One idea with supporting points.', slots: [TITLE, body('body', M, 1680)] },
  two_column: {
    label: 'Two columns',
    use: 'Two related sets of points, or text beside a list.',
    slots: [TITLE, body('body', M, 800), body('body_2', 1000, 800)],
  },
  three_column: {
    label: 'Three columns',
    use: 'Three parallel items: pillars, steps, options.',
    slots: [TITLE, body('body', M, 520), body('body_2', 700, 520), body('body_3', 1280, 520)].map((s) => (s.role === 'title' ? s : { ...s, style: { size: 38 } })),
  },
  comparison: {
    label: 'Comparison',
    use: 'Two things side by side: before and after, us and them.',
    slots: [
      TITLE,
      { role: 'heading_1', type: 'text', frame: f(M, 280, 800, 80), style: { size: 46 }, placeholder: 'First' },
      body('body', M, 800, 380, 560),
      { role: 'heading_2', type: 'text', frame: f(1000, 280, 800, 80), style: { size: 46 }, placeholder: 'Second' },
      body('body_2', 1000, 800, 380, 560),
    ],
  },
  big_number: {
    label: 'Big number',
    use: 'One figure that carries the slide.',
    slots: [
      TITLE,
      { role: 'number', type: 'text', frame: f(M, 330, 1680, 330), style: { size: 280, valign: 'bottom', line_height: 1 }, placeholder: '42%' },
      { role: 'caption', type: 'text', frame: f(M, 700, 1320, 200), style: { size: 48 }, placeholder: 'What the number means' },
    ],
  },
  image_right: {
    label: 'Text and image',
    use: 'Points beside a photo, a screenshot or a chart.',
    slots: [
      { ...TITLE, frame: f(M, 88, 820, 220) },
      body('body', M, 820, 340, 600),
      { role: 'image', type: 'any', frame: f(1040, 0, 880, 1080), placeholder: 'Picture' },
    ],
  },
  visual: {
    label: 'Chart or table',
    use: 'One chart, table, picture or code sample, titled with its takeaway.',
    slots: [
      TITLE,
      { role: 'visual', type: 'any', frame: f(M, 270, 1680, 620), placeholder: 'Chart, table or picture' },
      { role: 'caption', type: 'text', frame: f(M, 910, 1680, 60), style: { size: 26 }, placeholder: 'Source or note' },
    ],
  },
  quote: {
    label: 'Quote',
    use: 'Somebody’s words, large.',
    slots: [
      { role: 'quote', type: 'text', frame: f(220, 240, 1480, 440), style: { size: 72, valign: 'bottom', line_height: 1.2 }, placeholder: 'What they said' },
      { role: 'attribution', type: 'text', frame: f(220, 730, 1480, 90), style: { size: 40 }, placeholder: 'Who said it' },
    ],
  },
  closing: {
    label: 'Closing',
    use: 'The last slide: the ask, next step or contact.',
    slots: [
      { role: 'title', type: 'text', frame: f(M, 340, 1560, 280), style: { size: 116, valign: 'bottom', line_height: 1.05 }, placeholder: 'Thank you' },
      { role: 'subtitle', type: 'text', frame: f(M, 660, 1320, 200), style: { size: 48 }, placeholder: 'Contact or next step' },
    ],
  },
  blank: { label: 'Blank', use: 'Place everything yourself.', slots: [] },
};

export function slotOf(layout: LayoutName, role: Role | undefined): Slot | undefined {
  return role ? LAYOUTS[layout].slots.find((slot) => slot.role === role) : undefined;
}

/** Whether an element of this type belongs in a slot. */
export function fitsSlot(type: ElementType, slot: Slot): boolean {
  if (type === 'line') return false;
  if (slot.type === 'any') return type !== 'shape';
  if (slot.type === 'image') return type === 'image';
  return type === 'text' || type === 'shape' || (slot.role === 'number' && type === 'stat');
}

/** Where a new element of each type goes when nobody says. */
export const DEFAULT_SIZE: Record<ElementType, { w: number; h: number }> = {
  text: { w: 720, h: 160 },
  shape: { w: 400, h: 280 },
  line: { w: 480, h: 0 },
  image: { w: 720, h: 480 },
  table: { w: 1200, h: 440 },
  chart: { w: 960, h: 560 },
  stat: { w: 440, h: 240 },
  code: { w: 1000, h: 400 },
};
