/** The slides down the left: choosing, reordering, and the menu for each. */

import { useEffect, useRef, useState } from 'react';
import { slideTitle, type Deck, type DeckOp } from '@open-artifact/deck';
import { Popover, MenuItem } from '../components/folders/Menu';
import { SlideView } from './SlideView';
import { duplicateSlideOp, moveSlideOp } from './commands';
import type { Peer } from './useDeck';

const THUMB = 152;

export function Filmstrip({ deck, current, onChoose, writable, apply, peers, comments, suggested }: {
  deck: Deck;
  current: string;
  onChoose: (id: string) => void;
  writable: boolean;
  apply: (ops: DeckOp[]) => boolean;
  peers: Peer[];
  comments: Map<string, number>;
  suggested: Set<string>;
}) {
  const list = useRef<HTMLOListElement>(null);
  const [dragged, setDragged] = useState<string | null>(null);
  const [gap, setGap] = useState<number | null>(null);
  const [menu, setMenu] = useState<{ id: string; anchor: HTMLElement } | null>(null);

  useEffect(() => {
    list.current?.querySelector(`[data-slide="${CSS.escape(current)}"]`)?.scrollIntoView?.({ block: 'nearest' });
  }, [current]);

  const step = (by: 1 | -1) => {
    const next = deck.slides[deck.slides.findIndex((s) => s.id === current) + by];
    if (next) onChoose(next.id);
  };
  const remove = (id: string) => {
    const at = deck.slides.findIndex((s) => s.id === id);
    const next = deck.slides[at + 1] ?? deck.slides[at - 1];
    if (apply([{ op: 'delete_slide', id }]) && id === current && next) onChoose(next.id);
  };
  const duplicate = (id: string) => {
    const made = duplicateSlideOp(deck.slides.find((s) => s.id === id)!);
    if (apply([made.op])) onChoose(made.id);
  };
  const shift = (id: string, by: 1 | -1) => {
    const at = deck.slides.findIndex((s) => s.id === id);
    const op = moveSlideOp(deck, id, by === 1 ? at + 2 : at - 1);
    if (op && at + by >= 0 && at + by < deck.slides.length) apply([op]);
  };
  const chosen = menu && deck.slides.find((s) => s.id === menu.id);

  return (
    <nav className="oa-deck-strip oa-scroll" aria-label="Slides">
      <ol
        ref={list}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            const by = event.key === 'ArrowDown' ? 1 : -1;
            if (writable && (event.altKey || event.metaKey)) shift(current, by);
            else step(by);
          } else if (writable && (event.key === 'Backspace' || event.key === 'Delete')) {
            event.preventDefault();
            remove(current);
          } else if (writable && event.key.toLowerCase() === 'd' && (event.metaKey || event.ctrlKey)) {
            event.preventDefault();
            duplicate(current);
          }
        }}
        onDragOver={(event) => {
          if (!dragged) return;
          event.preventDefault();
          const items = [...(list.current?.querySelectorAll<HTMLElement>('[data-slide]') ?? [])];
          const at = items.findIndex((item) => event.clientY < item.getBoundingClientRect().top + item.offsetHeight / 2);
          setGap(at < 0 ? items.length : at);
        }}
        onDrop={(event) => {
          event.preventDefault();
          const op = dragged && gap !== null ? moveSlideOp(deck, dragged, gap) : null;
          if (op) apply([op]);
          setDragged(null);
          setGap(null);
        }}
      >
        {deck.slides.map((slide, i) => {
          const here = peers.filter((peer) => peer.slide === slide.id);
          return (
            <li key={slide.id} data-slide={slide.id} className={`${gap === i ? 'is-gap ' : ''}${gap === i + 1 && i === deck.slides.length - 1 ? 'is-gap-after' : ''}`}>
              <span className="oa-deck-thumb-number">{i + 1}</span>
              <button
                type="button"
                className={`oa-deck-thumb${slide.hidden ? ' is-hidden' : ''}`}
                aria-current={slide.id === current ? 'true' : undefined}
                aria-label={`Slide ${i + 1}: ${slideTitle(slide) || 'untitled'}${slide.hidden ? ', skipped' : ''}`}
                tabIndex={slide.id === current ? 0 : -1}
                draggable={writable}
                onDragStart={(event) => {
                  event.dataTransfer.effectAllowed = 'move';
                  event.dataTransfer.setData('text/plain', slideTitle(slide));
                  setDragged(slide.id);
                }}
                onDragEnd={() => {
                  setDragged(null);
                  setGap(null);
                }}
                onClick={() => onChoose(slide.id)}
                onContextMenu={(event) => {
                  if (!writable) return;
                  event.preventDefault();
                  onChoose(slide.id);
                  setMenu({ id: slide.id, anchor: event.currentTarget });
                }}
              >
                <SlideView deck={deck} slide={slide} width={THUMB} number={i + 1} inert />
                {slide.hidden && <span className="oa-deck-thumb-tag">Skipped</span>}
              </button>
              <span className="oa-deck-thumb-marks">
                {comments.has(slide.id) && <span className="oa-deck-dot is-comment" title={`${comments.get(slide.id)} open comments`}>{comments.get(slide.id)}</span>}
                {suggested.has(slide.id) && <span className="oa-deck-dot is-suggested" title="Has a suggestion">✎</span>}
                {here.map((peer) => <span key={peer.id} className="oa-deck-dot" style={{ background: peer.color }} title={`${peer.name} is here`}>{peer.name.slice(0, 1).toUpperCase()}</span>)}
              </span>
            </li>
          );
        })}
      </ol>
      <Popover anchor={menu?.anchor ?? null} open={menu !== null} onClose={() => setMenu(null)} label="Slide actions" width={200}>
        {chosen && (
          <>
            <MenuItem icon="plus" onSelect={() => { setMenu(null); duplicate(chosen.id); }}>Duplicate</MenuItem>
            <MenuItem icon="dots" onSelect={() => { setMenu(null); apply([{ op: 'update_slide', id: chosen.id, hidden: !chosen.hidden }]); }}>{chosen.hidden ? 'Stop skipping' : 'Skip when presenting'}</MenuItem>
            <MenuItem icon="trash" onSelect={() => { setMenu(null); remove(chosen.id); }}>Delete</MenuItem>
          </>
        )}
      </Popover>
    </nav>
  );
}
