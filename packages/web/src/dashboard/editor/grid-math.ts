/** Grid arithmetic for moving and resizing widgets. Pure, so it is tested without a browser. */

import type { Rect, Widget } from '@open-artifact/dashboard';
import { GRID_COLUMNS } from '@open-artifact/dashboard/engine';

export const MAX_HEIGHT = 48;

export interface GridMetrics {
  /** Width of one column plus the gap, in px. */
  colStep: number;
  /** Height of one row plus the gap, in px. */
  rowStep: number;
}

/** Column and row steps of a rendered grid. jsdom has no layout: defaults stand in. */
export function gridMetrics(grid: HTMLElement): GridMetrics {
  const style = getComputedStyle(grid);
  const gap = parseFloat(style.columnGap || style.gap) || 12;
  const rowGap = parseFloat(style.rowGap || style.gap) || gap;
  const row = parseFloat(style.gridAutoRows) || 60;
  const width = grid.getBoundingClientRect().width || 1200;
  return { colStep: (width + gap) / GRID_COLUMNS, rowStep: row + rowGap };
}

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

export function moveRect(start: Rect, dCols: number, dRows: number): Rect {
  return {
    ...start,
    x: clamp(start.x + dCols, 0, GRID_COLUMNS - start.w),
    y: clamp(start.y + dRows, 0, 10_000),
  };
}

export function resizeRect(start: Rect, edge: 'e' | 's' | 'se', dCols: number, dRows: number): Rect {
  const w = edge === 's' ? start.w : clamp(start.w + dCols, 1, GRID_COLUMNS - start.x);
  const h = edge === 'e' ? start.h : clamp(start.h + dRows, 1, MAX_HEIGHT);
  return { ...start, w, h };
}

const overlap = (a: Rect, b: Rect) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/**
 * Where everything goes when one widget lands on `rect`: widgets it would
 * cover in the same section are pushed down below it, and those pushes
 * cascade. Returns only the widgets whose position changes (the moved one
 * included).
 */
export function placeWithPush(widgets: Widget[], movedId: string, rect: Rect): Array<{ id: string; rect: Rect }> {
  const moved = widgets.find((w) => w.id === movedId);
  if (!moved) return [];
  const section = moved.section_id ?? null;
  const placed = new Map<string, Rect>([[movedId, rect]]);
  const others = widgets
    .filter((w) => w.id !== movedId && (w.section_id ?? null) === section)
    .sort((a, b) => a.layout.y - b.layout.y || a.layout.x - b.layout.x);
  for (const w of others) {
    let r = { ...w.layout };
    // Push down until it no longer covers anything already settled.
    for (let guard = 0; guard < 1000; guard++) {
      const hit = [...placed.values()].find((p) => overlap(p, r));
      if (!hit) break;
      r = { ...r, y: hit.y + hit.h };
    }
    placed.set(w.id, r);
  }
  const out: Array<{ id: string; rect: Rect }> = [];
  for (const w of widgets) {
    const r = placed.get(w.id);
    if (r && (r.x !== w.layout.x || r.y !== w.layout.y || r.w !== w.layout.w || r.h !== w.layout.h)) out.push({ id: w.id, rect: r });
  }
  return out;
}
