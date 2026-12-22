/** A deck as an agent reads it: ids to address, and what is wrong with the layout. */

import { slideTitle, type Deck, type Slide } from './schema.js';
import { checkDeck } from './check.js';
import { deckRevision } from './ydoc.js';

export interface ReadOptions {
  /** Only these slides, in full. */
  slides?: string[];
  /** 'outline' lists titles and element ids; 'full' has everything. */
  detail?: 'outline' | 'full';
  /** Notes and suggestions are for people who may comment. */
  viewer?: boolean;
}

export function readDeck(deck: Deck, options: ReadOptions = {}) {
  const wanted = options.slides ? new Set(options.slides) : null;
  const shown = deck.slides.map((slide, i) => ({ slide, number: i + 1 })).filter(({ slide }) => !wanted || wanted.has(slide.id));
  const outline = options.detail === 'outline';
  const one = (slide: Slide, number: number) => ({
    id: slide.id,
    number,
    layout: slide.layout,
    title: slideTitle(slide),
    ...(slide.hidden ? { hidden: true } : {}),
    ...(outline ? {} : { ...(slide.background ? { background: slide.background } : {}), ...(options.viewer ? {} : { notes: slide.notes }) }),
    elements: outline ? slide.elements.map((e) => ({ id: e.id, type: e.type, ...(e.role ? { role: e.role } : {}) })) : slide.elements,
  });
  return {
    title: deck.title,
    revision: deckRevision(deck),
    description: deck.meta.description,
    tags: deck.meta.tags,
    theme: deck.theme,
    settings: deck.settings,
    slide_count: deck.slides.length,
    slides: shown.map(({ slide, number }) => one(slide, number)),
    ...(options.viewer
      ? {}
      : {
          suggestions: deck.suggestions.map((s) => ({ id: s.id, by: s.author.name, kind: s.author.kind, created_at: s.created_at, summary: s.summary, slides: s.slides, ...(s.thread_id ? { thread_id: s.thread_id } : {}) })),
          problems: checkDeck(deck, new Set(shown.map(({ slide }) => slide.id))).map((p) => p.message).slice(0, 60),
        }),
  };
}
export type DeckRead = ReturnType<typeof readDeck>;
