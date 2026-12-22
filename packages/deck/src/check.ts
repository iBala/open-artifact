/** Layout problems an author who cannot see the slide needs to hear about. */

import { SLIDE_H, SLIDE_W, slideTitle, type Deck, type Element, type Frame, type Slide } from './schema.js';
import { LAYOUTS } from './layouts.js';
import { colorOf, contrast, paletteOf } from './themes.js';
import { fittedCode, fittedTable, fittedText, lookOf } from './look.js';
import { elementIsEmpty } from './render.js';

export interface Problem {
  slide: string;
  element?: string;
  rule: 'text_overflow' | 'small_text' | 'off_slide' | 'low_contrast' | 'overlap' | 'empty_slot' | 'missing_alt' | 'no_title' | 'uneven_series';
  message: string;
}

/** Text smaller than this is hard to read from the back of a room (11 pt). */
const SMALL = 22;

export function checkSlide(deck: Deck, slide: Slide, number: number): Problem[] {
  const out: Problem[] = [];
  const palette = paletteOf(deck, slide);
  const add = (el: Element | null, rule: Problem['rule'], message: string) => out.push({ slide: slide.id, ...(el ? { element: el.id } : {}), rule, message: `Slide ${number} (${slide.id})${el ? `, ${el.role ?? el.type} ${el.id}` : ''}: ${message}` });
  const words: Array<{ el: Element; box: Frame }> = [];

  slide.elements.forEach((el, index) => {
    const look = lookOf(deck, slide, el, palette);
    const { x, y, w, h } = el.frame;
    if (elementIsEmpty(el)) {
      if (el.role) add(el, 'empty_slot', 'is empty; fill it or delete it. Empty slots are not shown when presenting');
      return;
    }
    if (!el.rotation && (x < -1 || y < -1 || x + w > SLIDE_W + 1 || y + h > SLIDE_H + 1)) {
      const gone = x >= SLIDE_W || y >= SLIDE_H || x + w <= 0 || y + h <= 0;
      if (gone || (el.type !== 'image' && el.type !== 'shape')) add(el, 'off_slide', `${gone ? 'is outside' : 'runs past the edge of'} the slide (the slide is ${SLIDE_W} × ${SLIDE_H})`);
    }
    if (el.type === 'image' && !el.props.alt.trim()) add(el, 'missing_alt', 'has no alt text');
    if (el.type === 'chart' && el.props.series.some((s) => s.values.length !== el.props.categories.length)) {
      add(el, 'uneven_series', `every series needs one value per category (${el.props.categories.length})`);
    }

    const text = fittedText(el, look);
    const has = text && text.paras.some((p) => p.runs.length);
    const fitted = has ? text : (fittedTable(el, look) ?? fittedCode(el, look));
    if (!fitted) return;
    if (fitted.overflow) add(el, 'text_overflow', `does not fit its box (needs about ${Math.round(fitted.height)} high, has ${Math.round(h)}). Shorten it, enlarge the box, or split the slide`);
    else if (fitted.size < SMALL && look.size > fitted.size) add(el, 'small_text', `shrank to ${Math.round(fitted.size / 2)} pt to fit; shorten it or split the slide`);

    if (has) {
      const top = look.valign === 'top' ? 0 : look.valign === 'middle' ? (text.box.h - text.height) / 2 : text.box.h - text.height;
      if (!el.rotation && el.type === 'text') words.push({ el, box: { x, y: y + text.box.y + Math.max(0, top), w, h: Math.min(text.height, text.box.h) } });
      // What is behind the words: their own fill, else the top filled box under them, else the slide.
      const under = slide.elements
        .slice(0, index)
        .reverse()
        .find((b) => (b.type === 'shape' || b.type === 'image' || lookOf(deck, slide, b, palette).fill) && b.frame.x <= x + w / 2 && b.frame.x + b.frame.w >= x + w / 2 && b.frame.y <= y + h / 2 && b.frame.y + b.frame.h >= y + h / 2);
      const onPicture = !look.fill && (under?.type === 'image' || (!under && slide.background?.image));
      const behind = look.fill ?? (under ? lookOf(deck, slide, under, palette).fill : null) ?? colorOf(slide.background?.color, palette, palette.background);
      const need = text.size >= 36 || (look.bold && text.size >= 28) ? 3 : 4.5;
      const ratio = contrast(look.color, behind);
      if (!onPicture && look.opacity > 0.5 && ratio < need) add(el, 'low_contrast', `text ${look.color} on ${behind} is hard to read (contrast ${ratio.toFixed(1)}, needs ${need})`);
    }
  });

  for (let i = 0; i < words.length; i += 1) {
    for (let j = i + 1; j < words.length; j += 1) {
      const a = words[i]!.box;
      const b = words[j]!.box;
      const ow = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
      const oh = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
      if (ow > 0 && oh > 0 && ow * oh > 0.12 * Math.min(a.w * a.h, b.w * b.h)) add(words[j]!.el, 'overlap', `overlaps the text of ${words[i]!.el.role ?? 'text'} ${words[i]!.el.id}`);
    }
  }
  if (LAYOUTS[slide.layout].slots.some((s) => s.role === 'title') && !slideTitle(slide)) add(null, 'no_title', 'has no title; lists, links and screen readers use it');
  return out;
}

export function checkDeck(deck: Deck, only?: ReadonlySet<string>): Problem[] {
  return deck.slides.flatMap((slide, i) => (only && !only.has(slide.id) ? [] : checkSlide(deck, slide, i + 1)));
}
