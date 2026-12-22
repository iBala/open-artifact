/** Moving, resizing and snapping, in slide units. No browser needed. */

import { SLIDE_H, SLIDE_W, type Element, type Frame } from '@open-artifact/deck';

export interface Point { x: number; y: number }
export type Handle = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';
export interface Guide { axis: 'x' | 'y'; at: number }

const MARGIN = 120;
const MIN = 8;
const tidy = (v: number) => Math.round(v * 10) / 10;
export const tidyFrame = (f: Frame): Frame => ({ x: tidy(f.x), y: tidy(f.y), w: tidy(f.w), h: tidy(f.h) });

export function rotatePoint(p: Point, center: Point, degrees: number): Point {
  const a = (degrees * Math.PI) / 180;
  const dx = p.x - center.x;
  const dy = p.y - center.y;
  return { x: center.x + dx * Math.cos(a) - dy * Math.sin(a), y: center.y + dx * Math.sin(a) + dy * Math.cos(a) };
}
export const centerOf = (f: Frame): Point => ({ x: f.x + f.w / 2, y: f.y + f.h / 2 });

/** Where a line starts and ends. */
export function lineEnds(el: Element & { type: 'line' }): [Point, Point] {
  const { x, y, w, h } = el.frame;
  return el.props.flip ? [{ x, y: y + h }, { x: x + w, y }] : [{ x, y }, { x: x + w, y: y + h }];
}
/** The frame and direction of a line between two points. `swapped` when the start is now on the right. */
export function lineBetween(a: Point, b: Point): { frame: Frame; flip: boolean; swapped: boolean } {
  const swapped = a.x > b.x;
  const [l, r] = swapped ? [b, a] : [a, b];
  return { frame: tidyFrame({ x: l.x, y: Math.min(l.y, r.y), w: r.x - l.x, h: Math.abs(r.y - l.y) }), flip: r.y < l.y, swapped };
}

/** The front-most object at a point. `reach` is how near counts for a line. */
export function hitTest(elements: Element[], p: Point, reach: number): Element | null {
  for (let i = elements.length - 1; i >= 0; i -= 1) {
    const el = elements[i]!;
    const at = el.rotation ? rotatePoint(p, centerOf(el.frame), -el.rotation) : p;
    if (el.type === 'line') {
      const [a, b] = lineEnds(el);
      const length = Math.hypot(b.x - a.x, b.y - a.y) || 1;
      const t = Math.min(1, Math.max(0, ((at.x - a.x) * (b.x - a.x) + (at.y - a.y) * (b.y - a.y)) / length ** 2));
      if (Math.hypot(at.x - (a.x + t * (b.x - a.x)), at.y - (a.y + t * (b.y - a.y))) <= reach) return el;
      continue;
    }
    const { x, y, w, h } = el.frame;
    if (at.x >= x && at.x <= x + w && at.y >= y && at.y <= y + h) return el;
  }
  return null;
}

/** The upright box around an object, turned or not. */
export function boundsOf(el: Pick<Element, 'frame' | 'rotation'>): Frame {
  if (!el.rotation) return el.frame;
  const { x, y, w, h } = el.frame;
  const corners = [[x, y], [x + w, y], [x, y + h], [x + w, y + h]].map(([px, py]) => rotatePoint({ x: px!, y: py! }, centerOf(el.frame), el.rotation!));
  return boxAround(corners.map((c) => ({ x: c.x, y: c.y, w: 0, h: 0 })));
}
export function boxAround(frames: Frame[]): Frame {
  const x = Math.min(...frames.map((f) => f.x));
  const y = Math.min(...frames.map((f) => f.y));
  return { x, y, w: Math.max(...frames.map((f) => f.x + f.w)) - x, h: Math.max(...frames.map((f) => f.y + f.h)) - y };
}
export const overlaps = (a: Frame, b: Frame): boolean => a.x <= b.x + b.w && b.x <= a.x + a.w && a.y <= b.y + b.h && b.y <= a.y + a.h;

/** Lines worth lining up with: the slide's edges, margins and centre, and the other objects. */
export function snapLines(others: Frame[]): { x: number[]; y: number[] } {
  return {
    x: [0, MARGIN, SLIDE_W / 2, SLIDE_W - MARGIN, SLIDE_W, ...others.flatMap((f) => [f.x, f.x + f.w / 2, f.x + f.w])],
    y: [0, SLIDE_H / 2, SLIDE_H, ...others.flatMap((f) => [f.y, f.y + f.h / 2, f.y + f.h])],
  };
}

function nearest(edges: number[], lines: number[], reach: number): { by: number; at: number } | null {
  let best: { by: number; at: number } | null = null;
  for (const edge of edges) for (const at of lines) {
    const by = at - edge;
    if (Math.abs(by) <= reach && (!best || Math.abs(by) < Math.abs(best.by))) best = { by, at };
  }
  return best;
}

export function snapMove(box: Frame, lines: { x: number[]; y: number[] }, reach: number): { dx: number; dy: number; guides: Guide[] } {
  const x = nearest([box.x, box.x + box.w / 2, box.x + box.w], lines.x, reach);
  const y = nearest([box.y, box.y + box.h / 2, box.y + box.h], lines.y, reach);
  return { dx: x?.by ?? 0, dy: y?.by ?? 0, guides: [...(x ? [{ axis: 'x' as const, at: x.at }] : []), ...(y ? [{ axis: 'y' as const, at: y.at }] : [])] };
}

/**
 * A frame dragged by one of its handles. The opposite side stays where it is on
 * screen, also when the object is turned. `keep` holds the proportions.
 */
export function resizeFrame(start: Frame, handle: Handle, delta: Point, options: { rotation?: number; keep?: boolean; lines?: { x: number[]; y: number[] }; reach?: number } = {}): { frame: Frame; guides: Guide[] } {
  const rotation = options.rotation ?? 0;
  const local = rotation ? rotatePoint(delta, { x: 0, y: 0 }, -rotation) : { ...delta };
  const west = handle.includes('w');
  const north = handle.includes('n');
  const sideways = west || handle.includes('e');
  const upright = north || handle.includes('s');
  const guides: Guide[] = [];
  if (options.lines && !rotation) {
    const reach = options.reach ?? 0;
    if (sideways) {
      const edge = (west ? start.x : start.x + start.w) + local.x;
      const snap = nearest([edge], options.lines.x, reach);
      if (snap) { local.x += snap.by; guides.push({ axis: 'x', at: snap.at }); }
    }
    if (upright && !options.keep) {
      const edge = (north ? start.y : start.y + start.h) + local.y;
      const snap = nearest([edge], options.lines.y, reach);
      if (snap) { local.y += snap.by; guides.push({ axis: 'y', at: snap.at }); }
    }
  }
  let w = sideways ? Math.max(MIN, start.w + (west ? -local.x : local.x)) : start.w;
  let h = upright ? Math.max(MIN, start.h + (north ? -local.y : local.y)) : start.h;
  if (options.keep && start.w > 0 && start.h > 0) {
    const ratio = start.w / start.h;
    if (sideways) h = Math.max(MIN, w / ratio);
    else w = Math.max(MIN, h * ratio);
  }
  // Hold the opposite corner still, as seen on screen.
  const anchor = { x: west ? start.x + start.w : sideways ? start.x : start.x + start.w / 2, y: north ? start.y + start.h : upright ? start.y : start.y + start.h / 2 };
  const fixed = rotatePoint(anchor, centerOf(start), rotation);
  const offset = rotatePoint({ x: west ? w / 2 : sideways ? -w / 2 : 0, y: north ? h / 2 : upright ? -h / 2 : 0 }, { x: 0, y: 0 }, rotation);
  const center = { x: fixed.x - offset.x, y: fixed.y - offset.y };
  return { frame: tidyFrame({ x: center.x - w / 2, y: center.y - h / 2, w, h }), guides };
}

/** The turn that points an object's top at the pointer, catching every 15°. */
export function turnTowards(frame: Frame, p: Point, free: boolean): number {
  const c = centerOf(frame);
  const degrees = (Math.atan2(p.x - c.x, c.y - p.y) * 180) / Math.PI;
  if (free) return Math.round(degrees);
  const step = Math.round(degrees / 15) * 15;
  return Math.abs(step - degrees) < 5 ? step : Math.round(degrees);
}

export type Alignment = 'left' | 'center' | 'right' | 'top' | 'middle' | 'bottom' | 'spread-x' | 'spread-y';

/** Lines objects up with each other, or one object with the slide's margins. */
export function align(items: Array<Pick<Element, 'id' | 'frame' | 'rotation'>>, how: Alignment): Array<{ id: string; x?: number; y?: number }> {
  const boxes = items.map((el) => ({ id: el.id, frame: el.frame, box: boundsOf(el) }));
  if (!boxes.length) return [];
  if (how === 'spread-x' || how === 'spread-y') {
    if (boxes.length < 3) return [];
    const [pos, size] = how === 'spread-x' ? (['x', 'w'] as const) : (['y', 'h'] as const);
    const sorted = [...boxes].sort((a, b) => a.box[pos] - b.box[pos]);
    const all = boxAround(sorted.map((b) => b.box));
    const gap = (all[size] - sorted.reduce((sum, b) => sum + b.box[size], 0)) / (sorted.length - 1);
    let at = all[pos];
    return sorted.map((b) => {
      const by = at - b.box[pos];
      at += b.box[size] + gap;
      return { id: b.id, [pos]: tidy(b.frame[pos] + by) };
    });
  }
  const to = boxes.length > 1 ? boxAround(boxes.map((b) => b.box)) : { x: MARGIN, y: 88, w: SLIDE_W - 2 * MARGIN, h: SLIDE_H - 2 * 88 };
  return boxes.map(({ id, frame, box }) => {
    if (how === 'left') return { id, x: tidy(frame.x + to.x - box.x) };
    if (how === 'right') return { id, x: tidy(frame.x + to.x + to.w - box.w - box.x) };
    if (how === 'center') return { id, x: tidy(frame.x + to.x + (to.w - box.w) / 2 - box.x) };
    if (how === 'top') return { id, y: tidy(frame.y + to.y - box.y) };
    if (how === 'bottom') return { id, y: tidy(frame.y + to.y + to.h - box.h - box.y) };
    return { id, y: tidy(frame.y + to.y + (to.h - box.h) / 2 - box.y) };
  });
}
