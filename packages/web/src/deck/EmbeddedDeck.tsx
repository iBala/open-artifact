/** A deck inside something else (a doc, a dashboard): one slide at a time, and Present. */

import { useCallback, useRef, useState } from 'react';
import { withBase } from '../base-path';
import { useDeckState } from './DeckReader';
import { Present } from './Present';
import { SlideView, useSize } from './SlideView';
import { Icon } from './icons';
import './deck.css';

export default function EmbeddedDeck({ artifactId, slug }: { artifactId: string; slug?: string }) {
  const { deck, gone } = useDeckState(artifactId);
  const box = useRef<HTMLDivElement>(null);
  const { width } = useSize(box);
  const [at, setAt] = useState(0);
  const [presenting, setPresenting] = useState(false);
  const close = useCallback(() => setPresenting(false), []);
  if (gone) return <p className="oa-deck-gone">This deck isn’t available to you.</p>;
  // Slides somebody skipped are not part of the show.
  const slides = deck?.slides.filter((slide) => !slide.hidden) ?? [];
  const index = Math.min(at, Math.max(0, slides.length - 1));
  const slide = slides[index];
  return (
    <div className="oa-deck-embed" data-oa-embedded-deck={artifactId}>
      <div ref={box} aria-live="polite">
        {deck && slide && width > 0 ? <SlideView deck={deck} slide={slide} width={width} number={index + 1} guarded /> : <div className="oa-deck-waiting" style={{ aspectRatio: '16 / 9' }} />}
      </div>
      <div className="oa-deck-embed-bar">
        <button type="button" disabled={index === 0} onClick={() => setAt(index - 1)} aria-label="Previous slide">‹</button>
        <span>{slides.length ? index + 1 : 0} / {slides.length}</span>
        <button type="button" disabled={index >= slides.length - 1} onClick={() => setAt(index + 1)} aria-label="Next slide">›</button>
        <button type="button" disabled={!slides.length} onClick={() => setPresenting(true)}><Icon name="play" size={11} /> Present</button>
        {slug && <a href={withBase(`/a/${slug}`)}>{deck?.title ?? 'Open the deck'}</a>}
      </div>
      {presenting && deck && <Present deck={deck} from={slide?.id ?? null} guarded onClose={close} />}
    </div>
  );
}
