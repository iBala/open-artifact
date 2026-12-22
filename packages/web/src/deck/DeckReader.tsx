/**
 * A deck for somebody who can only view it, signed in or not: its slides one
 * under another, and Present. The copy it shows comes over REST without notes,
 * suggestions or skipped slides, and is looked at again while the page is open.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { slideTitle, type Deck } from '@open-artifact/deck';
import type { CommentThread } from '@open-artifact/shared';
import { ApiError } from '../api';
import { deckApi } from './api';
import { Present } from './Present';
import { SlideView, useSize } from './SlideView';
import { shareSlides } from './useDeck';
import { Icon } from './icons';
import './deck.css';

const LOOK_AGAIN = 15_000;

export function useDeckState(artifactId: string): { deck: Deck | null; gone: boolean } {
  const [deck, setDeck] = useState<Deck | null>(null);
  const [gone, setGone] = useState(false);
  useEffect(() => {
    let live = true;
    let revision = '';
    const read = async () => {
      if (revision && document.visibilityState === 'hidden') return;
      try {
        const answer = await deckApi.state(artifactId);
        if (!live) return;
        setGone(false);
        if (answer.revision === revision) return;
        revision = answer.revision;
        setDeck((before) => shareSlides(before, answer.deck));
      } catch (error) {
        // A dropped connection leaves what is on screen; losing access does not.
        if (live && ((error instanceof ApiError && [401, 403, 404, 410].includes(error.status)) || !revision)) setGone(true);
      }
    };
    void read();
    const timer = window.setInterval(() => void read(), LOOK_AGAIN);
    const seen = () => void read();
    document.addEventListener('visibilitychange', seen);
    return () => {
      live = false;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', seen);
    };
  }, [artifactId]);
  return { deck, gone };
}

export function DeckReader({ artifactId, thread, revealCount = 0, onTitle, compact }: { slug?: string; artifactId: string; thread?: CommentThread | null; revealCount?: number; onTitle?: (title: string) => void; compact?: boolean }) {
  const { deck, gone } = useDeckState(artifactId);
  const [from, setFrom] = useState<string | null | undefined>(undefined);
  const column = useRef<HTMLDivElement>(null);
  const { width } = useSize(column);
  const title = deck?.title;
  useEffect(() => { if (title) onTitle?.(title); }, [title, onTitle]);

  // A comment's quote in the margin leads to its slide.
  const anchor = thread?.anchor.kind === 'slide' ? thread.anchor.slideId : null;
  useEffect(() => {
    if (anchor && revealCount) column.current?.querySelector(`[data-slide="${CSS.escape(anchor)}"]`)?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }, [anchor, revealCount]);
  const close = useCallback((at: string | null) => {
    setFrom(undefined);
    if (at) column.current?.querySelector(`[data-slide="${CSS.escape(at)}"]`)?.scrollIntoView({ block: 'center' });
  }, []);

  if (gone) return <p className="oa-deck-gone">This deck could not be loaded. It may no longer be shared with you.</p>;
  return (
    <div className={`oa-deck-reader${compact ? ' is-compact' : ''}`} data-oa-deck={artifactId}>
      {deck && deck.slides.length > 0 && (
        <div className="oa-deck-reader-bar">
          <span>{deck.slides.length} slide{deck.slides.length === 1 ? '' : 's'}</span>
          <button type="button" className="oa-deck-primary" onClick={() => setFrom(null)}><Icon name="play" size={13} /> Present</button>
        </div>
      )}
      <div className="oa-deck-column" ref={column} aria-busy={!deck}>
        {!deck && width > 0 && <div className="oa-deck-waiting" style={{ height: (width * 9) / 16 }} />}
        {deck?.slides.length === 0 && <p className="oa-deck-gone">There is nothing in this deck yet.</p>}
        {deck && width > 0 && deck.slides.map((slide, i) => (
          <section key={slide.id} data-slide={slide.id} aria-label={`Slide ${i + 1}: ${slideTitle(slide)}`} className={anchor === slide.id ? 'is-comment' : ''}>
            <SlideView deck={deck} slide={slide} width={width} number={i + 1} guarded />
          </section>
        ))}
      </div>
      {deck && from !== undefined && <Present deck={deck} from={from} guarded onClose={close} />}
    </div>
  );
}
