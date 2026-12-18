/**
 * What every chart shares: series from query rows, nice axis ticks, series
 * colours from the theme, and the element's size.
 *
 * Charts are our own SVG (see the dashboard README section in the lane
 * report for the measurement behind that choice): colours are the theme's
 * CSS variables used directly, so light/dark and a host's brand apply
 * without redrawing, and the result is testable in jsdom.
 */

import { useLayoutEffect, useRef, useState } from 'react';
import { colorToCss, formatValue, type Column, type Format, type Row } from '@open-artifact/dashboard/engine';

export interface Series {
  key: string;
  label: string;
  values: Array<number | null>;
}

export interface SeriesData {
  categories: string[];
  /** The raw x value per category, for formatting and datum anchors. */
  rawCategories: unknown[];
  series: Series[];
}

const num = (v: unknown): number | null => {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v))) return Number(v);
  return null;
};

/**
 * Wide data (one field per series, y_keys) or long data (series_key splits
 * the first y field into a series per value) into categories × series.
 */
export function toSeries(rows: Row[], columns: Column[], xKey: string, yKeys: string[], seriesKey?: string): SeriesData {
  const label = (key: string) => columns.find((c) => c.key === key)?.label ?? key;
  const xColumn = columns.find((c) => c.key === xKey);
  const xText = (v: unknown) => (xColumn && (xColumn.type === 'date' || xColumn.type === 'datetime') ? formatValue(v, { style: xColumn.type }) : v === null || v === undefined ? '—' : String(v));
  if (seriesKey) {
    const yKey = yKeys[0]!;
    const catIndex = new Map<string, number>();
    const rawCategories: unknown[] = [];
    const seriesIndex = new Map<string, Series>();
    for (const row of rows) {
      const cat = String(row[xKey] ?? '—');
      if (!catIndex.has(cat)) {
        catIndex.set(cat, rawCategories.length);
        rawCategories.push(row[xKey]);
      }
    }
    for (const row of rows) {
      const name = String(row[seriesKey] ?? '—');
      let s = seriesIndex.get(name);
      if (!s) {
        s = { key: name, label: name, values: new Array(rawCategories.length).fill(null) };
        seriesIndex.set(name, s);
      }
      const i = catIndex.get(String(row[xKey] ?? '—'))!;
      const v = num(row[yKey]);
      s.values[i] = v === null ? s.values[i]! : (s.values[i] ?? 0) + v;
    }
    return { categories: rawCategories.map(xText), rawCategories, series: [...seriesIndex.values()] };
  }
  return {
    categories: rows.map((r) => xText(r[xKey])),
    rawCategories: rows.map((r) => r[xKey]),
    series: yKeys.map((key) => ({ key, label: label(key), values: rows.map((r) => num(r[key])) })),
  };
}

/** Round numbers for an axis from min to max, about `count` of them. */
export function niceTicks(min: number, max: number, count = 5): number[] {
  if (!Number.isFinite(min) || !Number.isFinite(max)) return [0];
  if (min === max) {
    if (min === 0) return [0, 1];
    const pad = Math.abs(min) * 0.1;
    min -= pad;
    max += pad;
  }
  const span = max - min;
  const raw = span / Math.max(1, count);
  const mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const norm = raw / mag;
  const step = (norm >= 5 ? 10 : norm >= 2 ? 5 : norm >= 1 ? 2 : 1) * mag;
  const start = Math.floor(min / step) * step;
  const end = Math.ceil(max / step) * step;
  const out: number[] = [];
  for (let v = start; v <= end + step / 2; v += step) out.push(Math.abs(v) < step / 1e6 ? 0 : Number(v.toPrecision(12)));
  return out;
}

/** The colour of series i: the widget's palette, else the theme's. */
export function seriesColor(i: number, palette?: string[]): string {
  if (palette && palette.length) return colorToCss(palette[i % palette.length]!);
  return `var(--oa-palette-${(i % 12) + 1})`;
}

/** Axis labels: compact numbers in the column's format. */
export function axisFormat(format: Format | undefined): Format {
  if (!format) return { style: 'number', compact: true };
  if (format.style === 'number' || format.style === 'currency') return { ...format, compact: true, decimals: undefined };
  return format;
}

/**
 * Keeps at most `max` points of a long series for drawing, choosing in each
 * bucket the point farthest from the bucket's straight line (largest-triangle).
 * Indices are returned so tooltips still read the real rows.
 */
export function downsample(values: Array<number | null>, max: number): number[] {
  const n = values.length;
  if (n <= max || max < 3) return values.map((_, i) => i);
  const out = [0];
  const bucket = (n - 2) / (max - 2);
  let a = 0;
  for (let b = 0; b < max - 2; b++) {
    const start = Math.floor(b * bucket) + 1;
    const end = Math.min(Math.floor((b + 1) * bucket) + 1, n - 1);
    const nextStart = end;
    const nextEnd = Math.min(Math.floor((b + 2) * bucket) + 1, n);
    let avgX = 0;
    let avgY = 0;
    let count = 0;
    for (let j = nextStart; j < nextEnd; j++) {
      const v = values[j];
      if (v === null || v === undefined) continue;
      avgX += j;
      avgY += v;
      count++;
    }
    if (count) {
      avgX /= count;
      avgY /= count;
    }
    const ay = values[a] ?? 0;
    let best = start;
    let bestArea = -1;
    for (let j = start; j < end; j++) {
      const v = values[j];
      if (v === null || v === undefined) continue;
      const area = Math.abs((a - avgX) * (v - ay) - (a - j) * (avgY - ay));
      if (area > bestArea) {
        bestArea = area;
        best = j;
      }
    }
    out.push(best);
    a = best;
  }
  out.push(n - 1);
  return out;
}

export interface Size {
  width: number;
  height: number;
}

/** The element's size, kept current. jsdom has no layout: it gets a fixed size. */
export function useSize<T extends HTMLElement>(fallback: Size = { width: 560, height: 240 }) {
  const ref = useRef<T>(null);
  const [size, setSize] = useState<Size>(fallback);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const measure = () => {
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) setSize((s) => (Math.abs(s.width - r.width) < 1 && Math.abs(s.height - r.height) < 1 ? s : { width: r.width, height: r.height }));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return [ref, size] as const;
}

/** Text width estimate for SVG labels, without measuring: ~0.6em per character at 11px. */
export const textWidth = (text: string, px = 11) => text.length * px * 0.6;

export function truncate(text: string, maxPx: number, px = 11): string {
  if (textWidth(text, px) <= maxPx) return text;
  const chars = Math.max(1, Math.floor(maxPx / (px * 0.6)) - 1);
  return `${text.slice(0, chars)}…`;
}
