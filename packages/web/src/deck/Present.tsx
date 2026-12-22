/**
 * Presenting: the deck full screen, and a presenter window with the notes, the
 * next slide and a clock. The second window belongs to this page, so the two
 * are always on the same slide.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { slideTitle, type Deck } from '@open-artifact/deck';
import { SlideView, fitWidth, useSize } from './SlideView';

export const presentable = (deck: Deck) => deck.slides.filter((slide) => !slide.hidden);

export function Present({ deck, from, guarded, onClose }: { deck: Deck; from: string | null; guarded?: boolean; onClose: (at: string | null) => void }) {
  const slides = useMemo(() => presentable(deck), [deck]);
  // Starting from a skipped slide starts at the next one that shows.
  const [at, setAt] = useState<string | null>(() => {
    const start = deck.slides.findIndex((slide) => slide.id === from);
    return (deck.slides.slice(Math.max(0, start)).find((slide) => !slide.hidden) ?? slides[0])?.id ?? null;
  });
  const [ended, setEnded] = useState(false);
  const [black, setBlack] = useState(false);
  const [presenter, setPresenter] = useState<Window | null>(null);
  const [blocked, setBlocked] = useState(false);
  const [idle, setIdle] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const width = fitWidth(useSize(root));
  const found = slides.findIndex((slide) => slide.id === at);
  // The slide being shown may be deleted by somebody editing.
  const last = useRef(0);
  const index = found >= 0 ? found : Math.min(last.current, slides.length - 1);
  last.current = index;
  const slide = slides[index];
  const typed = useRef('');

  const go = useCallback((to: number) => {
    setBlack(false);
    if (to >= slides.length) return setEnded(true);
    setEnded(false);
    setAt(slides[Math.max(0, to)]?.id ?? null);
  }, [slides]);
  const position = useRef({ index, ended, go });
  position.current = { index, ended, go };
  const close = useCallback(() => {
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
    onClose(slides[last.current]?.id ?? null);
  }, [onClose, slides]);
  const closing = useRef(close);
  closing.current = close;

  const step = useCallback((by: 1 | -1) => {
    const { index: i, ended: over, go: to } = position.current;
    to(over && by === -1 ? i : i + by);
  }, []);
  // Chrome leaves full screen to show a second window. That is not somebody stopping.
  const opening = useRef(0);
  const openPresenter = useCallback(() => {
    opening.current = Date.now();
    const opened = window.open('', 'oa-presenter', 'popup,width=1120,height=720');
    setBlocked(!opened);
    if (!opened) return;
    opened.document.title = 'Presenter view';
    opened.document.body.replaceChildren();
    setPresenter(opened);
  }, []);

  const onKey = useCallback((event: KeyboardEvent) => {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const { key } = event;
    const act = (work: () => void) => {
      event.preventDefault();
      event.stopPropagation();
      work();
    };
    if (/^\d$/.test(key)) {
      typed.current += key;
      return;
    }
    const number = Number(typed.current);
    typed.current = '';
    if (key === 'Enter' && number > 0) return act(() => position.current.go(Math.min(number, slides.length) - 1));
    if (['ArrowRight', 'ArrowDown', 'PageDown', ' ', 'Enter', 'n'].includes(key)) return act(() => step(1));
    if (['ArrowLeft', 'ArrowUp', 'PageUp', 'Backspace', 'p'].includes(key)) return act(() => step(-1));
    if (key === 'Home') return act(() => position.current.go(0));
    if (key === 'End') return act(() => position.current.go(slides.length - 1));
    if (key === 'b' || key === '.') return act(() => setBlack((on) => !on));
    if (key === 's') return act(openPresenter);
    if (key === 'Escape') return act(() => closing.current());
  }, [slides.length, step, openPresenter]);

  useEffect(() => {
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onKey]);

  useEffect(() => {
    root.current?.focus();
    // Full screen where it is allowed (not on iPhones); otherwise it fills the window.
    root.current?.requestFullscreen?.().catch(() => undefined);
    let was = false;
    const changed = () => {
      if (document.fullscreenElement) was = true;
      else if (was && Date.now() - opening.current > 2000) closing.current();
    };
    document.addEventListener('fullscreenchange', changed);
    return () => document.removeEventListener('fullscreenchange', changed);
  }, []);

  useEffect(() => {
    if (!presenter) return;
    presenter.addEventListener('keydown', onKey, true);
    const timer = window.setInterval(() => presenter.closed && setPresenter(null), 700);
    return () => {
      presenter.removeEventListener('keydown', onKey, true);
      window.clearInterval(timer);
    };
  }, [presenter, onKey]);
  const windowNow = useRef(presenter);
  windowNow.current = presenter;
  useEffect(() => () => windowNow.current?.close(), []);

  // The pointer and the controls go away while nothing moves.
  useEffect(() => {
    let timer = window.setTimeout(() => setIdle(true), 2500);
    const moved = () => {
      setIdle(false);
      window.clearTimeout(timer);
      timer = window.setTimeout(() => setIdle(true), 2500);
    };
    window.addEventListener('pointermove', moved);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('pointermove', moved);
    };
  }, []);

  const touch = useRef<number | null>(null);
  const swiped = useRef(false);
  const transition = deck.settings.transition;

  return createPortal(
    <div
      ref={root}
      className={`oa-deck-present${idle ? ' is-idle' : ''}`}
      role="dialog"
      aria-modal="true"
      aria-label={`Presenting ${deck.title}`}
      tabIndex={-1}
      onClick={(event) => {
        if (swiped.current) return void (swiped.current = false);
        if ((event.target as Element).closest('a, button')) return;
        // Back to full screen, once the notes are on the other display.
        if (presenter && !document.fullscreenElement) void root.current?.requestFullscreen?.().catch(() => undefined);
        step(event.clientX < window.innerWidth * 0.2 ? -1 : 1);
      }}
      onTouchStart={(event) => (touch.current = event.touches[0]?.clientX ?? null)}
      onTouchEnd={(event) => {
        const by = (event.changedTouches[0]?.clientX ?? 0) - (touch.current ?? 0);
        if (Math.abs(by) < 40) return;
        swiped.current = true;
        window.setTimeout(() => (swiped.current = false), 400);
        step(by < 0 ? 1 : -1);
      }}
    >
      {ended || !slide ? (
        <p className="oa-deck-end">{slide ? 'End of the deck' : 'There are no slides to present'}</p>
      ) : (
        !black && width > 0 && <SlideView key={slide.id} deck={deck} slide={slide} width={width} number={deck.slides.indexOf(slide) + 1} guarded={guarded ?? false} className={`is-${transition}`} />
      )}
      <p className="oa-visually-hidden" aria-live="polite">{slide && !ended ? `Slide ${index + 1} of ${slides.length}: ${slideTitle(slide)}` : ''}</p>
      <div className="oa-deck-present-bar">
        <button type="button" onClick={() => step(-1)} aria-label="Previous slide">‹</button>
        <span>{Math.min(index + 1, slides.length)} / {slides.length}</span>
        <button type="button" onClick={() => step(1)} aria-label="Next slide">›</button>
        <button type="button" onClick={openPresenter}>Presenter view</button>
        <button type="button" onClick={close}>Exit</button>
        {blocked && <span role="alert">Your browser blocked the window. Allow pop-ups for this site.</span>}
      </div>
      {presenter && !presenter.closed && createPortal(<PresenterView deck={deck} slides={slides} index={index} ended={ended} step={step} />, presenter.document.body)}
    </div>,
    document.body,
  );
}

const PRESENTER_CSS = `
*{box-sizing:border-box}body{margin:0;background:#14161b;color:#e6e9ee;font:14px/1.5 -apple-system,system-ui,sans-serif}
.p{display:grid;grid-template-columns:minmax(0,1.7fr) minmax(0,1fr);grid-template-rows:auto 1fr;gap:16px;height:100vh;padding:16px}
.p header{grid-column:1/-1;display:flex;align-items:center;gap:12px;font-variant-numeric:tabular-nums}
.p header b{font-size:26px;font-weight:600}.p header span{flex:1;color:#a3abb8}
.p button{font:inherit;color:inherit;background:#272c36;border:0;border-radius:6px;padding:6px 14px;cursor:pointer}.p button:hover{background:#353c49}
.s{min-width:0;min-height:0;overflow:hidden}.n{overflow:auto;white-space:pre-wrap;font-size:18px;line-height:1.55;margin-top:14px}
.r{display:flex;flex-direction:column;min-height:0;min-width:0}.l{color:#a3abb8;font-size:12px;margin:0 0 6px}
.oa-deck-slide{position:relative;overflow:hidden}.oa-deck-scaled{transform-origin:0 0;width:1920px;height:1080px}.oa-slide p,.oa-slide div{margin:0}`;

function PresenterView({ deck, slides, index, ended, step }: { deck: Deck; slides: Deck['slides']; index: number; ended: boolean; step: (by: 1 | -1) => void }) {
  const [started, setStarted] = useState(() => Date.now());
  const [now, setNow] = useState(started);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 500);
    return () => window.clearInterval(timer);
  }, []);
  const left = useRef<HTMLDivElement>(null);
  const right = useRef<HTMLDivElement>(null);
  const here = useSize(left);
  const beside = useSize(right);
  const slide = slides[index];
  const next = ended ? undefined : slides[index + 1];
  const seconds = Math.max(0, Math.floor((now - started) / 1000));
  const clock = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
  return (
    <div className="p">
      <style>{PRESENTER_CSS}</style>
      <header>
        <b>{clock}</b>
        <button type="button" onClick={() => setStarted(Date.now())}>Restart clock</button>
        <span>{new Date(now).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</span>
        <button type="button" onClick={() => step(-1)}>Previous</button>
        {ended ? 'End' : `${index + 1} of ${slides.length}`}
        <button type="button" onClick={() => step(1)}>Next</button>
      </header>
      <div className="s" ref={left}>{slide && <SlideView deck={deck} slide={slide} width={Math.min(here.width, fitWidth(here))} number={deck.slides.indexOf(slide) + 1} inert />}</div>
      <div className="r" ref={right}>
        <p className="l">{next ? 'Next' : 'Last slide'}</p>
        {next && <SlideView deck={deck} slide={next} width={beside.width} number={deck.slides.indexOf(next) + 1} inert />}
        <div className="n">{slide?.notes || <span style={{ color: '#6b7482' }}>No notes on this slide</span>}</div>
      </div>
    </div>
  );
}
