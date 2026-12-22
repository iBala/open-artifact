/** The slide being worked on: selecting, moving, resizing, turning and typing. */

import { useEffect, useMemo, useRef, useState, type MutableRefObject, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { SLIDE_H, SLIDE_W, elementIsEmpty, fittedTable, lookOf, paletteOf, type Deck, type DeckOp, type Element, type ElementOf, type Frame, type Slide } from '@open-artifact/deck';
import { SlideView, fitWidth, useSize } from './SlideView';
import { TextEditor, type TextControls } from './TextEditor';
import { boundsOf, boxAround, centerOf, hitTest, lineBetween, lineEnds, overlaps, resizeFrame, rotatePoint, snapLines, snapMove, tidyFrame, turnTowards, type Guide, type Handle, type Point } from './geometry';

export type Editing = { id: string; cell?: [number, number] } | null;

interface Props {
  deck: Deck;
  slide: Slide;
  number: number;
  /** Objects can be changed, not only chosen. */
  writable: boolean;
  selected: string[];
  onSelect: (ids: string[]) => void;
  editing: Editing;
  onEditing: (editing: Editing) => void;
  apply: (ops: DeckOp[]) => boolean;
  controls: MutableRefObject<TextControls | null>;
  onActive: (active: Set<string>) => void;
  onPickImage: (elementId: string) => void;
  onDropFiles: (files: File[], at: Point) => void;
  /** Objects with open comments, and the one a comment in the margin is about. */
  commented: Map<string, number>;
  highlighted: string | null;
  onComment: (elementId: string) => void;
  /** Commenting by pointing: a click names an object, or null for the slide, instead of selecting it. */
  onPick: ((elementId: string | null, at: { x: number; y: number }) => void) | null;
}

type Patch = Partial<Pick<Element, 'frame' | 'rotation'>> & { line?: Partial<ElementOf<'line'>['props']> };
type Drag =
  | { kind: 'move'; from: Point; moved: boolean; clicked: string; additive: boolean }
  | { kind: 'resize'; from: Point; handle: Handle; id: string }
  | { kind: 'end'; which: 0 | 1; id: string }
  | { kind: 'turn'; id: string }
  | { kind: 'marquee'; from: Point };

const HANDLES: Array<[Handle, number, number]> = [['nw', 0, 0], ['n', 0.5, 0], ['ne', 1, 0], ['e', 1, 0.5], ['se', 1, 1], ['s', 0.5, 1], ['sw', 0, 1], ['w', 0, 0.5]];

export function Canvas(props: Props) {
  const { deck, slide, writable, selected, editing } = props;
  const stage = useRef<HTMLDivElement>(null);
  const surface = useRef<HTMLDivElement>(null);
  const width = fitWidth(useSize(stage));
  const scale = width / SLIDE_W || 1;
  const drag = useRef<Drag | null>(null);
  const [patches, setPatches] = useState<Map<string, Patch>>(new Map());
  const patched = useRef(patches);
  const [guides, setGuides] = useState<Guide[]>([]);
  /** What a click would comment on: an object, null for the slide, undefined for nothing. */
  const [pointed, setPointed] = useState<string | null | undefined>(undefined);
  const picking = props.onPick !== null;
  useEffect(() => setPointed(undefined), [picking, slide.id]);
  const [marquee, setMarquee] = useState<Frame | null>(null);

  const preview = (next: Map<string, Patch>) => {
    patched.current = next;
    setPatches(next);
  };

  /** The slide with whatever is being dragged where it is now. */
  const shown = useMemo<Slide>(() => {
    if (!patches.size) return slide;
    return {
      ...slide,
      elements: slide.elements.map((el) => {
        const patch = patches.get(el.id);
        if (!patch) return el;
        const { line, ...rest } = patch;
        return { ...el, ...rest, ...(line && el.type === 'line' ? { props: { ...el.props, ...line } } : {}) } as Element;
      }),
    };
  }, [slide, patches]);
  const chosen = shown.elements.filter((el) => selected.includes(el.id));
  const typing = editing ? shown.elements.find((el) => el.id === editing.id) : undefined;
  const typingText = typing?.type === 'text' || typing?.type === 'shape' ? typing : null;

  // While it is typed in, a shape keeps its outline and loses its words.
  const drawn = useMemo<Slide>(
    () => (typingText?.type === 'shape' ? { ...shown, elements: shown.elements.map((el) => (el.id === typingText.id ? ({ ...typingText, props: { ...typingText.props, text: '' } } as Element) : el)) } : shown),
    [shown, typingText],
  );

  const pointOf = (event: { clientX: number; clientY: number }): Point => {
    const rect = surface.current!.getBoundingClientRect();
    return { x: (event.clientX - rect.left) / scale, y: (event.clientY - rect.top) / scale };
  };
  const cancel = () => {
    drag.current = null;
    preview(new Map());
    setGuides([]);
    setMarquee(null);
  };
  useEffect(cancel, [slide.id]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && drag.current) {
        event.stopPropagation();
        cancel();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);

  const begin = (event: ReactPointerEvent, next: Drag) => {
    event.preventDefault();
    event.stopPropagation();
    (document.activeElement as HTMLElement | null)?.blur?.();
    surface.current?.focus({ preventScroll: true });
    surface.current?.setPointerCapture?.(event.pointerId);
    drag.current = next;
  };

  const onPointerDown = (event: ReactPointerEvent) => {
    if (event.button !== 0) return;
    const at = pointOf(event);
    const hit = hitTest(slide.elements, at, 10 / scale);
    if (props.onPick) {
      event.preventDefault();
      return props.onPick(hit?.id ?? null, { x: event.clientX, y: event.clientY });
    }
    if (!hit) {
      if (!event.shiftKey) props.onSelect([]);
      return begin(event, { kind: 'marquee', from: at });
    }
    const already = selected.includes(hit.id);
    if (event.shiftKey) props.onSelect(already ? selected.filter((id) => id !== hit.id) : [...selected, hit.id]);
    else if (!already) props.onSelect([hit.id]);
    begin(event, { kind: 'move', from: at, moved: false, clicked: hit.id, additive: event.shiftKey });
  };

  const onPointerMove = (event: ReactPointerEvent) => {
    if (picking && event.pointerType !== 'touch') setPointed(hitTest(slide.elements, pointOf(event), 10 / scale)?.id ?? null);
    const now = drag.current;
    if (!now) return;
    const at = pointOf(event);
    const reach = event.altKey ? 0 : 7 / scale;
    if (now.kind === 'marquee') {
      const box = boxAround([{ ...now.from, w: 0, h: 0 }, { ...at, w: 0, h: 0 }]);
      if (box.w * scale < 4 && box.h * scale < 4) return;
      setMarquee(box);
      props.onSelect(slide.elements.filter((el) => overlaps(boundsOf(el), box)).map((el) => el.id));
      return;
    }
    if (!writable) return;
    const others = (ids: string[]) => snapLines(slide.elements.filter((el) => !ids.includes(el.id)).map(boundsOf));
    if (now.kind === 'move') {
      if (!now.moved && Math.hypot(at.x - now.from.x, at.y - now.from.y) * scale < 4) return;
      now.moved = true;
      const moving = slide.elements.filter((el) => selected.includes(el.id));
      if (!moving.length) return;
      let dx = at.x - now.from.x;
      let dy = at.y - now.from.y;
      // Shift keeps to one direction.
      if (event.shiftKey && Math.abs(dx) > Math.abs(dy)) dy = 0;
      else if (event.shiftKey) dx = 0;
      const box = boxAround(moving.map(boundsOf));
      const snap = snapMove({ ...box, x: box.x + dx, y: box.y + dy }, others(selected), reach);
      dx += event.shiftKey && dx === 0 ? 0 : snap.dx;
      dy += event.shiftKey && dy === 0 ? 0 : snap.dy;
      preview(new Map(moving.map((el) => [el.id, { frame: tidyFrame({ ...el.frame, x: el.frame.x + dx, y: el.frame.y + dy }) }])));
      setGuides(snap.guides);
      return;
    }
    const el = slide.elements.find((e) => e.id === now.id);
    if (!el) return;
    if (now.kind === 'resize') {
      const corner = now.handle.length === 2;
      const { frame, guides: lines } = resizeFrame(el.frame, now.handle, { x: at.x - now.from.x, y: at.y - now.from.y }, { rotation: el.rotation ?? 0, keep: corner && (event.shiftKey || (el.type === 'image' && el.props.src !== null)), lines: others([el.id]), reach });
      preview(new Map([[el.id, { frame }]]));
      setGuides(lines);
    } else if (now.kind === 'turn') {
      preview(new Map([[el.id, { rotation: turnTowards(el.frame, at, event.altKey) }]]));
    } else if (now.kind === 'end' && el.type === 'line') {
      const ends = lineEnds(el);
      const still = ends[now.which === 0 ? 1 : 0];
      let to = at;
      if (event.shiftKey) {
        const step = Math.PI / 4;
        const angle = Math.round(Math.atan2(at.y - still.y, at.x - still.x) / step) * step;
        const length = Math.hypot(at.x - still.x, at.y - still.y);
        to = { x: still.x + Math.cos(angle) * length, y: still.y + Math.sin(angle) * length };
      } else {
        const snap = snapMove({ ...at, w: 0, h: 0 }, { x: [still.x, ...others([el.id]).x], y: [still.y, ...others([el.id]).y] }, reach);
        to = { x: at.x + snap.dx, y: at.y + snap.dy };
        setGuides(snap.guides);
      }
      const line = lineBetween(now.which === 0 ? to : still, now.which === 0 ? still : to);
      // Dragged past the other end, left and right change places, and so do the arrowheads.
      preview(new Map([[el.id, { frame: line.frame, line: { flip: line.flip, ...(line.swapped ? { start: el.props.end, end: el.props.start } : {}) } }]]));
    }
  };

  const onPointerUp = (event: ReactPointerEvent) => {
    const now = drag.current;
    if (!now) return;
    const changes = patched.current;
    if (now.kind === 'move' && !now.moved && !now.additive && selected.length > 1) props.onSelect([now.clicked]);
    if (changes.size) {
      const ops: DeckOp[] = [];
      if (now.kind === 'end') {
        const [id, patch] = [...changes][0]!;
        ops.push({ op: 'update_element', id, frame: patch.frame!, props: { ...patch.line } });
      } else {
        ops.push({ op: 'set_frames', items: [...changes].map(([id, patch]) => ({ id, ...patch.frame, ...(patch.rotation !== undefined ? { rotation: patch.rotation } : {}) })) });
      }
      props.apply(ops);
    }
    surface.current?.releasePointerCapture?.(event.pointerId);
    cancel();
  };

  const onDoubleClick = (event: { clientX: number; clientY: number }) => {
    if (!writable || picking) return;
    const at = pointOf(event);
    const hit = hitTest(slide.elements, at, 10 / scale);
    if (!hit) return;
    startEditing(hit, at);
  };
  const startEditing = (el: Element, at?: Point) => {
    if (el.type === 'image') return props.onPickImage(el.id);
    if (el.type === 'table') return props.onEditing({ id: el.id, cell: at ? cellAt(deck, slide, el, at) : [0, 0] });
    if (el.type === 'text' || el.type === 'shape' || el.type === 'code') props.onEditing({ id: el.id });
  };

  const one = chosen.length === 1 && !typing ? chosen[0]! : null;
  return (
    <div className="oa-deck-stage" ref={stage}>
      {width > 0 && (
        <div
          ref={surface}
          className="oa-deck-surface"
          style={{ width, height: SLIDE_H * scale }}
          tabIndex={0}
          role="group"
          aria-label={`Slide ${props.number}`}
          data-oa-canvas=""
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={cancel}
          onPointerLeave={() => setPointed(undefined)}
          data-oa-picking={picking ? '' : undefined}
          onDoubleClick={onDoubleClick}
          onDragOver={(event) => event.dataTransfer.types.includes('Files') && event.preventDefault()}
          onDrop={(event) => {
            const files = [...event.dataTransfer.files];
            if (!files.length) return;
            event.preventDefault();
            props.onDropFiles(files, pointOf(event));
          }}
        >
          <SlideView deck={deck} slide={drawn} width={width} number={props.number} placeholders={writable} inert hide={typingText?.type === 'text' ? typingText.id : null} />
          <div className="oa-deck-over" style={{ transform: `scale(${scale})`, ['--px' as string]: `${1 / scale}px` }}>
            {[...props.commented].map(([id, count]) => {
              const el = shown.elements.find((e) => e.id === id);
              if (!el) return null;
              const box = boundsOf(el);
              return (
                <button key={id} type="button" className="oa-deck-badge" style={{ left: box.x + box.w, top: box.y }} onPointerDown={(event) => event.stopPropagation()} onClick={() => props.onComment(id)} aria-label={`${count} comment${count === 1 ? '' : 's'}`}>
                  {count}
                </button>
              );
            })}
            {shown.elements.filter((el) => el.id === props.highlighted).map((el) => <Outline key={el.id} el={el} className="is-comment" />)}
            {!typing && chosen.map((el) => <Outline key={el.id} el={el} className="is-selected" />)}
            {pointed === null && <div className="oa-deck-outline is-pick" style={{ left: 0, top: 0, width: SLIDE_W, height: SLIDE_H }} />}
            {pointed && shown.elements.filter((el) => el.id === pointed).map((el) => <Outline key={el.id} el={el} className="is-pick" />)}
            {one && writable && !picking && <Handles el={one} begin={begin} pointOf={pointOf} />}
            {guides.map((guide, i) => <div key={i} className={`oa-deck-guide is-${guide.axis}`} style={guide.axis === 'x' ? { left: guide.at } : { top: guide.at }} />)}
            {marquee && <div className="oa-deck-marquee" style={{ left: marquee.x, top: marquee.y, width: marquee.w, height: marquee.h }} />}
            {typingText && (
              <TextEditor
                key={typingText.id}
                deck={deck}
                slide={slide}
                element={typingText}
                controls={props.controls}
                onActive={props.onActive}
                onDone={(text) => {
                  if (text !== null) props.apply([{ op: 'set_text', id: typingText.id, text }]);
                  props.onEditing(null);
                }}
              />
            )}
            {typing?.type === 'code' && <PlainEditor el={typing} deck={deck} slide={slide} value={typing.props.code} onDone={(code) => { if (code !== null) props.apply([{ op: 'update_element', id: typing.id, props: { code } }]); props.onEditing(null); }} />}
            {typing?.type === 'table' && editing?.cell && <CellEditor key={editing.cell.join()} el={typing} deck={deck} slide={slide} cell={editing.cell} apply={props.apply} onMove={(cell) => props.onEditing(cell ? { id: typing.id, cell } : null)} />}
          </div>
        </div>
      )}
      {writable && slide.elements.length > 0 && slide.elements.every(elementIsEmpty) && !typing && <p className="oa-deck-hint">Double-click a box to type</p>}
    </div>
  );
}

const turned = (el: Element) => (el.rotation ? `rotate(${el.rotation}deg)` : undefined);

function Outline({ el, className }: { el: Element; className: string }): ReactNode {
  if (el.type === 'line') {
    const [a, b] = lineEnds(el);
    return (
      <svg className={`oa-deck-lineout ${className}`} width={SLIDE_W} height={SLIDE_H} aria-hidden="true">
        <line x1={a.x} y1={a.y} x2={b.x} y2={b.y} />
      </svg>
    );
  }
  return <div className={`oa-deck-outline ${className}`} data-oa-selected={el.id} style={{ left: el.frame.x, top: el.frame.y, width: el.frame.w, height: el.frame.h, transform: turned(el) }} />;
}

function Handles({ el, begin, pointOf }: { el: Element; begin: (event: ReactPointerEvent, drag: Drag) => void; pointOf: (event: ReactPointerEvent) => Point }) {
  if (el.type === 'line') {
    return lineEnds(el).map((p, i) => <span key={i} className="oa-deck-handle is-round" style={{ left: p.x, top: p.y, cursor: 'crosshair' }} data-handle={i ? 'end' : 'start'} onPointerDown={(event) => begin(event, { kind: 'end', which: i as 0 | 1, id: el.id })} />);
  }
  const center = centerOf(el.frame);
  const place = (fx: number, fy: number, out = 0) => rotatePoint({ x: el.frame.x + el.frame.w * fx, y: el.frame.y + el.frame.h * fy - out }, center, el.rotation ?? 0);
  const cursors = ['ns-resize', 'nesw-resize', 'ew-resize', 'nwse-resize'];
  const facing: Record<Handle, number> = { n: 0, ne: 45, e: 90, se: 135, s: 180, sw: 225, w: 270, nw: 315 };
  const top = place(0.5, 0);
  return (
    <>
      <span className="oa-deck-turn" style={{ left: top.x, top: top.y, transform: `rotate(${el.rotation ?? 0}deg)` }}>
        <span className="oa-deck-handle is-round" title="Turn" data-handle="turn" onPointerDown={(event) => begin(event, { kind: 'turn', id: el.id })} />
      </span>
      {HANDLES.map(([name, fx, fy]) => {
        const p = place(fx, fy);
        const cursor = cursors[Math.round(((facing[name] + (el.rotation ?? 0) + 360) % 180) / 45) % 4];
        return <span key={name} className="oa-deck-handle" data-handle={name} style={{ left: p.x, top: p.y, cursor }} onPointerDown={(event) => begin(event, { kind: 'resize', handle: name, id: el.id, from: pointOf(event) })} />;
      })}
    </>
  );
}

function PlainEditor({ el, deck, slide, value, onDone }: { el: Element; deck: Deck; slide: Slide; value: string; onDone: (value: string | null) => void }) {
  const look = lookOf(deck, slide, el, paletteOf(deck, slide));
  const [text, setText] = useState(value);
  return (
    <textarea
      autoFocus
      spellCheck={false}
      aria-label="Code"
      className="oa-deck-plain"
      style={{ left: el.frame.x, top: el.frame.y, width: el.frame.w, height: el.frame.h, padding: look.padding, fontSize: Math.min(look.size, 28), lineHeight: look.lineHeight, color: look.color, background: look.fill ?? undefined }}
      value={text}
      onChange={(event) => setText(event.target.value)}
      onPointerDown={(event) => event.stopPropagation()}
      onBlur={() => onDone(text === value ? null : text)}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === 'Escape') event.currentTarget.blur();
      }}
    />
  );
}

/** Which cell of a table is under a point. */
function cellAt(deck: Deck, slide: Slide, el: Element & { type: 'table' }, p: Point): [number, number] {
  const fitted = fittedTable(el, lookOf(deck, slide, el, paletteOf(deck, slide)));
  if (!fitted) return [0, 0];
  const at = el.rotation ? rotatePoint(p, centerOf(el.frame), -el.rotation) : p;
  const find = (sizes: number[], offset: number) => {
    let sum = 0;
    const index = sizes.findIndex((size) => (sum += size) >= offset);
    return index < 0 ? sizes.length - 1 : index;
  };
  return [find(fitted.rows, at.y - el.frame.y), find(fitted.columns, at.x - el.frame.x)];
}

function CellEditor({ el, deck, slide, cell: [row, col], apply, onMove }: { el: Element & { type: 'table' }; deck: Deck; slide: Slide; cell: [number, number]; apply: (ops: DeckOp[]) => boolean; onMove: (cell: [number, number] | null) => void }) {
  const look = lookOf(deck, slide, el, paletteOf(deck, slide));
  const fitted = fittedTable(el, look)!;
  const value = el.props.rows[row]?.[col] ?? '';
  const [text, setText] = useState(value);
  const saved = useRef(false);
  const save = () => {
    if (saved.current) return;
    saved.current = true;
    if (text !== value) apply([{ op: 'set_text', id: el.id, cell: [row, col], text }]);
  };
  const go = (by: number) => {
    save();
    const wide = el.props.rows[0]!.length;
    const next = row * wide + col + by;
    onMove(next < 0 || next >= wide * el.props.rows.length ? null : [Math.floor(next / wide), next % wide]);
  };
  const sum = (sizes: number[], n: number) => sizes.slice(0, n).reduce((a, b) => a + b, 0);
  return (
    <textarea
      autoFocus
      onFocus={(event) => event.currentTarget.select()}
      aria-label={`Row ${row + 1}, column ${col + 1}`}
      className="oa-deck-plain is-cell"
      style={{ left: el.frame.x + sum(fitted.columns, col), top: el.frame.y + sum(fitted.rows, row), width: fitted.columns[col], minHeight: fitted.rows[row], height: fitted.rows[row], padding: `${fitted.padY}px ${fitted.padX}px`, fontSize: fitted.size, lineHeight: look.lineHeight }}
      value={text}
      onChange={(event) => setText(event.target.value)}
      onPointerDown={(event) => event.stopPropagation()}
      onBlur={() => {
        if (saved.current) return;
        save();
        onMove(null);
      }}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === 'Tab') {
          event.preventDefault();
          go(event.shiftKey ? -1 : 1);
        } else if (event.key === 'Enter' && !event.shiftKey) {
          event.preventDefault();
          go(el.props.rows[0]!.length);
        } else if (event.key === 'Escape') {
          event.preventDefault();
          saved.current = true;
          onMove(null);
        }
      }}
    />
  );
}
