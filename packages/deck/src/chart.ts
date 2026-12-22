/** Charts as SVG strings, in slide units. */

import type { PropsOf, ValueFormat } from './schema.js';
import type { Palette } from './themes.js';
import type { FontKey } from './schema.js';
import { FONTS } from './themes.js';
import { widthOf } from './measure.js';
import { esc } from './escape.js';

export type ChartProps = PropsOf<'chart'>;

export function formatValue(value: number, format: ValueFormat = {}): string {
  const { prefix = '', suffix = '', decimals, compact } = format;
  let n = Math.abs(value);
  let unit = '';
  if (compact) {
    for (const [limit, name] of [[1e9, 'B'], [1e6, 'M'], [1e3, 'K']] as const) {
      if (n >= limit) {
        n /= limit;
        unit = name;
        break;
      }
    }
  }
  const places = decimals ?? (compact && unit ? 1 : 2);
  const [whole = '0', part] = n.toFixed(places).split('.');
  const trimmed = decimals === undefined ? part?.replace(/0+$/, '') : part;
  return `${value < 0 ? '−' : ''}${prefix}${whole.replace(/\B(?=(\d{3})+$)/g, ',')}${trimmed ? `.${trimmed}` : ''}${unit}${suffix}`;
}

/** Round axis steps covering [min, max], always including zero. */
export function ticks(min: number, max: number, count = 5): number[] {
  const lo = Math.min(0, min);
  const hi = Math.max(0, max);
  if (lo === hi) return [0, 1];
  const raw = (hi - lo) / count;
  const power = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * power).find((s) => s >= raw * 0.999)!;
  const out: number[] = [];
  for (let i = Math.floor(lo / step + 1e-9); i * step < hi + step * 0.999; i += 1) out.push(Number((i * step).toPrecision(12)));
  return out;
}

/** A donut's slices: at most six, the smallest gathered into "Other". */
export function donutSlices(props: ChartProps): Array<{ name: string; value: number }> {
  const values = props.series[0]?.values ?? [];
  const all = props.categories.map((name, i) => ({ name, value: Math.max(0, values[i] ?? 0) })).filter((s) => s.value > 0);
  if (all.length <= 6) return all;
  const kept = new Set([...all].sort((a, b) => b.value - a.value).slice(0, 5));
  return [...all.filter((s) => kept.has(s)), { name: 'Other', value: all.filter((s) => !kept.has(s)).reduce((sum, s) => sum + s.value, 0) }];
}

export function showsLegend(props: ChartProps): boolean {
  return props.legend ?? (props.kind === 'donut' || props.series.length > 1);
}

/** The chart in words, for screen readers. */
export function describeChart(props: ChartProps): string {
  const cells = (values: Array<number | null>) => props.categories.slice(0, 12).map((c, i) => `${c} ${values[i] == null ? 'none' : formatValue(values[i]!, props.format)}`).join(', ');
  return `${props.kind} chart. ${props.series.map((s) => `${s.name}: ${cells(s.values)}`).join('. ')}`;
}

export function chartSvg(props: ChartProps, box: { w: number; h: number }, palette: Palette, options: { size: number; font: FontKey }): string {
  const { w, h } = box;
  const { size, font } = options;
  const colors = [1, 2, 3, 4, 5, 6].map((i) => palette[`chart${i}` as 'chart1']);
  const surface = palette.background;
  const n1 = (v: number) => String(Math.round(v * 10) / 10);
  const label = (x: number, y: number, text: string, anchor: 'start' | 'middle' | 'end' = 'start', fill = palette.muted, weight = 400) =>
    `<text x="${n1(x)}" y="${n1(y)}" text-anchor="${anchor}" fill="${fill}" font-weight="${weight}">${esc(text)}</text>`;
  const clip = (text: string, width: number): string => {
    if (widthOf(text, size, font) <= width) return text;
    let cut = text;
    while (cut.length > 1 && widthOf(`${cut}…`, size, font) > width) cut = cut.slice(0, -1);
    return `${cut.trimEnd()}…`;
  };
  const body: string[] = [];
  const legend = showsLegend(props);
  const done = () =>
    `<svg viewBox="0 0 ${n1(w)} ${n1(h)}" width="${n1(w)}" height="${n1(h)}" role="img" aria-label="${esc(describeChart(props))}" font-family="${esc(FONTS[font].css)}" font-size="${size}" style="display:block;overflow:visible;font-variant-numeric:tabular-nums">${body.join('')}</svg>`;

  if (props.kind === 'donut') {
    const slices = donutSlices(props);
    const total = slices.reduce((sum, s) => sum + s.value, 0);
    if (!total) return done();
    const legendW = legend ? Math.min(w * 0.55, Math.max(...slices.map((s) => widthOf(s.name, size, font))) + size * 6) : 0;
    const r = Math.max(20, Math.min(h / 2 - 8, (w - legendW - (legend ? 48 : 0)) / 2 - 8));
    const cx = legend ? r + 8 : w / 2;
    const cy = h / 2;
    const inner = r * 0.62;
    let angle = -Math.PI / 2;
    slices.forEach((s, i) => {
      const sweep = (s.value / total) * Math.PI * 2;
      const end = angle + Math.min(sweep, Math.PI * 2 - 0.0001);
      const p = (rad: number, a: number) => `${n1(cx + rad * Math.cos(a))} ${n1(cy + rad * Math.sin(a))}`;
      const big = sweep > Math.PI ? 1 : 0;
      body.push(`<path d="M${p(r, angle)}A${n1(r)} ${n1(r)} 0 ${big} 1 ${p(r, end)}L${p(inner, end)}A${n1(inner)} ${n1(inner)} 0 ${big} 0 ${p(inner, angle)}Z" fill="${colors[i]}" stroke="${surface}" stroke-width="${slices.length > 1 ? 4 : 0}"/>`);
      angle += sweep;
    });
    if (legend) {
      const row = Math.min(size * 1.9, h / slices.length);
      const top = cy - (row * slices.length) / 2 + row / 2;
      const x = cx + r + 56;
      slices.forEach((s, i) => {
        const y = top + i * row;
        const share = props.show_values ? formatValue(s.value, props.format) : `${Math.round((s.value / total) * 100)}%`;
        body.push(`<rect x="${n1(x)}" y="${n1(y - size * 0.35)}" width="${n1(size * 0.7)}" height="${n1(size * 0.7)}" rx="4" fill="${colors[i]}"/>`);
        body.push(label(x + size * 1.1, y + size * 0.35, clip(s.name, w - x - size * 4.6), 'start', palette.text));
        body.push(label(w, y + size * 0.35, share, 'end', palette.text, 600));
      });
    }
    return done();
  }

  const { categories, series } = props;
  const at = (s: number, c: number) => series[s]?.values[c] ?? null;
  const stacked = props.stacked && props.kind !== 'line' && series.length > 1;
  let min = 0;
  let max = 0;
  for (let c = 0; c < categories.length; c += 1) {
    const vs = series.map((_, s) => at(s, c) ?? 0);
    max = Math.max(max, stacked ? vs.filter((v) => v > 0).reduce((a, b) => a + b, 0) : Math.max(...vs));
    min = Math.min(min, stacked ? vs.filter((v) => v < 0).reduce((a, b) => a + b, 0) : Math.min(...vs));
  }
  const steps = ticks(min, max);
  const lo = steps[0]!;
  const hi = steps[steps.length - 1]!;
  const horizontal = props.kind === 'bar' && props.horizontal;
  // Every bar labelled: the value axis would only repeat it.
  const valued = props.show_values && !stacked && (props.kind === 'bar' || series.length === 1) && categories.length * series.length <= 24;
  const axis = !(valued && props.kind === 'bar');
  const tickFormat = { ...props.format, compact: props.format?.compact ?? Math.max(Math.abs(lo), hi) >= 10_000 };

  let top = valued ? size * 1.5 : size * 0.6;
  if (legend) {
    let x = 0;
    let row = 0;
    series.forEach((s, i) => {
      const name = clip(s.name, w - size * 2);
      const width = size * 1.1 + widthOf(name, size, font) + size * 1.4;
      if (x > 0 && x + width > w) {
        x = 0;
        row += 1;
      }
      const y = size * 0.55 + row * size * 1.6;
      body.push(`<rect x="${n1(x)}" y="${n1(y - size * 0.35)}" width="${n1(size * 0.7)}" height="${n1(size * 0.7)}" rx="4" fill="${colors[i]}"/>`);
      body.push(label(x + size * 1.1, y + size * 0.35, name, 'start', palette.text));
      x += width;
    });
    top += (row + 1) * size * 1.6 + size * 0.4;
  }

  if (horizontal) {
    const left = Math.min(w * 0.4, Math.max(...categories.map((c) => widthOf(c, size, font)))) + size * 0.7;
    const right = w - (valued ? size * 4 : size);
    const bottom = h - (axis ? size * 1.6 : 0);
    top = legend ? top - (valued ? size * 1.5 : size * 0.6) : 0;
    const X = (v: number) => left + ((v - lo) / (hi - lo)) * (right - left);
    if (axis) for (const t of steps) {
      body.push(`<line x1="${n1(X(t))}" x2="${n1(X(t))}" y1="${n1(top)}" y2="${n1(bottom)}" stroke="${palette.line}" stroke-width="2"/>`);
      body.push(label(X(t), h - size * 0.2, formatValue(t, tickFormat), 'middle'));
    }
    const band = (bottom - top) / categories.length;
    const groups = stacked ? 1 : series.length;
    const thick = Math.max(2, Math.min(72, (band * 0.72 - (groups - 1) * 4) / groups));
    categories.forEach((name, c) => {
      const mid = top + band * (c + 0.5);
      body.push(label(left - size * 0.7, mid + size * 0.35, clip(name, left - size * 0.7), 'end', palette.text));
      let pos = 0;
      let neg = 0;
      series.forEach((_, s) => {
        const v = at(s, c);
        if (v == null) return;
        const base = stacked ? (v < 0 ? neg : pos) : 0;
        if (stacked && v < 0) neg += v;
        else if (stacked) pos += v;
        const y = stacked ? mid - thick / 2 : mid - (groups * thick + (groups - 1) * 4) / 2 + s * (thick + 4);
        const x0 = X(base);
        const x1 = X(base + v);
        const last = !stacked || s === series.length - 1;
        body.push(barPath(x0 + (stacked && base ? 4 : 0), y, x1, y + thick, 'x', last ? 8 : 0, colors[s]!));
        if (valued) body.push(label(x1 + (v < 0 ? -10 : 10), y + thick / 2 + size * 0.35, formatValue(v, props.format), v < 0 ? 'end' : 'start', palette.text, 600));
      });
    });
    body.push(`<line x1="${n1(X(0))}" x2="${n1(X(0))}" y1="${n1(top)}" y2="${n1(bottom)}" stroke="${palette.muted}" stroke-width="2"/>`);
    return done();
  }

  const left = axis ? Math.max(...steps.map((t) => widthOf(formatValue(t, tickFormat), size, font))) + size * 0.7 : 0;
  const bottom = h - size * 1.8;
  const Y = (v: number) => bottom - ((v - lo) / (hi - lo)) * (bottom - top);
  if (axis) for (const t of steps) {
    if (t !== 0) body.push(`<line x1="${n1(left)}" x2="${n1(w)}" y1="${n1(Y(t))}" y2="${n1(Y(t))}" stroke="${palette.line}" stroke-width="2"/>`);
    body.push(label(left - size * 0.7, Y(t) + size * 0.35, formatValue(t, tickFormat), 'end'));
  }
  const band = (w - left) / categories.length;
  const X = (c: number) => left + band * (c + 0.5);
  const widest = Math.max(...categories.map((c) => widthOf(c, size, font)));
  const every = widest <= band - 8 ? 1 : widest <= band * 1.6 || categories.length <= 8 ? 1 : Math.ceil((widest + 16) / band);
  categories.forEach((name, c) => {
    if (c % every === 0) body.push(label(X(c), h - size * 0.4, clip(name, band * every - 8), 'middle'));
  });

  if (props.kind === 'bar') {
    const groups = stacked ? 1 : series.length;
    const thick = Math.max(2, Math.min(112, (band * 0.68 - (groups - 1) * 4) / groups));
    categories.forEach((_, c) => {
      let pos = 0;
      let neg = 0;
      series.forEach((__, s) => {
        const v = at(s, c);
        if (v == null) return;
        const base = stacked ? (v < 0 ? neg : pos) : 0;
        if (stacked && v < 0) neg += v;
        else if (stacked) pos += v;
        const x = stacked ? X(c) - thick / 2 : X(c) - (groups * thick + (groups - 1) * 4) / 2 + s * (thick + 4);
        const last = !stacked || s === series.length - 1;
        body.push(barPath(x, Y(base) - (stacked && base ? 4 : 0), x + thick, Y(base + v), 'y', last ? 8 : 0, colors[s]!));
        if (valued) body.push(label(x + thick / 2, v < 0 ? Y(v) + size * 1.1 : Y(v) - size * 0.45, formatValue(v, props.format), 'middle', palette.text, 600));
      });
    });
  } else {
    const base = categories.map(() => 0);
    series.forEach((_, s) => {
      const color = colors[s]!;
      const points = categories.map((__, c) => {
        const v = at(s, c);
        if (v == null) return null;
        const from = stacked ? base[c]! : 0;
        if (stacked) base[c] = from + v;
        return { x: X(c), y: Y(from + v), from: Y(from), v };
      });
      // A missing value breaks the line rather than being drawn as zero.
      const parts: Array<Array<NonNullable<(typeof points)[number]>>> = [[]];
      for (const p of points) {
        if (p) parts[parts.length - 1]!.push(p);
        else parts.push([]);
      }
      for (const part of parts.filter((p) => p.length)) {
        const line = part.map((p, i) => `${i ? 'L' : 'M'}${n1(p.x)} ${n1(p.y)}`).join('');
        if (props.kind === 'area') body.push(`<path d="${line}${[...part].reverse().map((p) => `L${n1(p.x)} ${n1(p.from)}`).join('')}Z" fill="${color}" fill-opacity="${stacked ? 0.28 : 0.14}"/>`);
        body.push(`<path d="${line}" fill="none" stroke="${color}" stroke-width="5" stroke-linejoin="round" stroke-linecap="round"/>`);
        const shown = categories.length <= 12 || part.length === 1 ? part : part.slice(-1);
        for (const p of shown) body.push(`<circle cx="${n1(p.x)}" cy="${n1(p.y)}" r="8" fill="${color}" stroke="${surface}" stroke-width="4"/>`);
        if (valued) for (const p of part) body.push(label(p.x, p.y - size * 0.8, formatValue(p.v, props.format), 'middle', palette.text, 600));
      }
    });
  }
  body.push(`<line x1="${n1(left)}" x2="${n1(w)}" y1="${n1(Y(0))}" y2="${n1(Y(0))}" stroke="${palette.muted}" stroke-width="2"/>`);
  return done();
}

/** A bar with a rounded data end and a square foot. */
function barPath(x0: number, y0: number, x1: number, y1: number, along: 'x' | 'y', radius: number, fill: string): string {
  const n = (v: number) => String(Math.round(v * 10) / 10);
  const length = along === 'y' ? y1 - y0 : x1 - x0;
  const thick = along === 'y' ? x1 - x0 : y1 - y0;
  const r = Math.min(radius, Math.abs(length), thick / 2);
  const d = Math.sign(length) * r;
  const path =
    along === 'y'
      ? `M${n(x0)} ${n(y0)}V${n(y1 - d)}Q${n(x0)} ${n(y1)} ${n(x0 + r)} ${n(y1)}H${n(x1 - r)}Q${n(x1)} ${n(y1)} ${n(x1)} ${n(y1 - d)}V${n(y0)}Z`
      : `M${n(x0)} ${n(y0)}H${n(x1 - d)}Q${n(x1)} ${n(y0)} ${n(x1)} ${n(y0 + r)}V${n(y1 - r)}Q${n(x1)} ${n(y1)} ${n(x1 - d)} ${n(y1)}H${n(x0)}Z`;
  return `<path d="${path}" fill="${fill}"/>`;
}

