/**
 * How an element looks once its slot, its type and its own style are put
 * together. The renderer, the layout checks and PowerPoint export all read
 * this, so they agree.
 */

import type { Deck, Element, FontKey, Role, Slide } from './schema.js';
import { slotOf } from './layouts.js';
import { fitText, type Fitted } from './measure.js';
import { parseText, type Para } from './text.js';
import { colorOf, contrast, resolveTheme, type Palette } from './themes.js';

export interface Look {
  size: number;
  color: string;
  font: FontKey;
  bold: boolean;
  weight: number;
  italic: boolean;
  align: 'left' | 'center' | 'right';
  valign: 'top' | 'middle' | 'bottom';
  lineHeight: number;
  shrink: boolean;
  padding: number;
  fill: string | null;
  stroke: string | null;
  strokeWidth: number;
  dash: 'solid' | 'dashed' | 'dotted';
  radius: number;
  opacity: number;
}

const HEADING_ROLES: ReadonlySet<Role> = new Set(['title', 'heading_1', 'heading_2', 'number', 'quote']);

const TYPE_SIZE: Record<Element['type'], number> = { text: 40, shape: 34, line: 24, image: 24, table: 34, chart: 28, stat: 120, code: 28 };

export function lookOf(deck: Pick<Deck, 'theme'>, slide: Pick<Slide, 'layout' | 'background'>, el: Element, palette: Palette): Look {
  const theme = resolveTheme(deck.theme);
  const style = { ...slotOf(slide.layout, el.role)?.style, ...el.style };
  const heading = el.type === 'stat' || (el.role !== undefined && HEADING_ROLES.has(el.role));
  const fontName = style.font ?? (el.type === 'code' ? 'mono' : heading ? 'heading' : 'body');
  const font: FontKey = fontName === 'mono' ? 'mono' : fontName === 'heading' ? theme.heading : theme.body;
  const fill = style.fill ? colorOf(style.fill, palette, palette.accent) : el.type === 'shape' ? palette.accent : el.type === 'code' ? palette.surface : null;
  const auto = !fill ? palette.text : [palette.text, palette.on_accent, '#ffffff', '#121419'].sort((a, b) => contrast(b, fill) - contrast(a, fill))[0]!;
  const readable = fill ? ([palette.text, palette.on_accent].find((c) => contrast(c, fill) >= 4.5) ?? auto) : palette.text;
  const weightName = style.weight ?? (el.role === 'title' || el.role === 'number' || el.role === 'heading_1' || el.role === 'heading_2' || el.type === 'stat' ? 'bold' : 'regular');
  const big = el.role === 'title' || el.role === 'number' || el.type === 'stat';
  return {
    size: style.size ?? TYPE_SIZE[el.type],
    color: colorOf(style.color, palette, el.role === 'number' || el.type === 'stat' ? palette.accent : readable),
    font,
    bold: weightName === 'bold',
    weight: weightName === 'bold' ? 700 : weightName === 'medium' ? 500 : 400,
    italic: style.italic ?? false,
    align: style.align ?? (el.type === 'shape' ? 'center' : 'left'),
    valign: style.valign ?? (el.type === 'shape' ? 'middle' : 'top'),
    lineHeight: style.line_height ?? (big ? 1.1 : el.type === 'code' ? 1.45 : 1.32),
    shrink: (style.fit ?? 'shrink') === 'shrink',
    padding: style.padding ?? (el.type === 'shape' ? 24 : el.type === 'code' ? 32 : fill ? 28 : 0),
    fill,
    stroke: style.stroke ? colorOf(style.stroke, palette, palette.line) : el.type === 'line' ? palette.muted : null,
    strokeWidth: style.stroke_width ?? (el.type === 'line' || style.stroke ? 4 : 0),
    dash: style.dash ?? 'solid',
    radius: style.radius ?? (el.type === 'code' ? 16 : 0),
    opacity: style.opacity ?? 1,
  };
}

/** The part of a shape words can sit in, as shares of its box. */
const SHAPE_INSET: Record<string, [x: number, top: number, bottom: number]> = {
  ellipse: [0.14, 0.14, 0.14],
  triangle: [0.24, 0.46, 0],
  diamond: [0.24, 0.24, 0.24],
  arrow: [0.08, 0.22, 0.22],
  chevron: [0.2, 0, 0],
  hexagon: [0.14, 0, 0],
  star: [0.28, 0.32, 0.26],
  speech: [0, 0, 0.2],
};

export interface TextBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

export function textBoxOf(el: Element, look: Look): TextBox {
  const p = look.padding;
  const inset = el.type === 'shape' ? SHAPE_INSET[el.props.shape] : undefined;
  const [ix, it, ib] = inset ?? [0, 0, 0];
  const { w, h } = el.frame;
  return { x: w * ix + p, y: h * it + p, w: Math.max(1, w * (1 - 2 * ix) - 2 * p), h: Math.max(1, h * (1 - it - ib) - 2 * p) };
}

export interface FittedText extends Fitted {
  paras: Para[];
  box: TextBox;
}

/** The words of a text or shape element, sized to its box. */
export function fittedText(el: Element, look: Look): FittedText | null {
  if (el.type !== 'text' && el.type !== 'shape') return null;
  const paras = parseText(el.props.text);
  const box = textBoxOf(el, look);
  return { paras, box, ...fitText(paras, box, { size: look.size, lineHeight: look.lineHeight, font: look.font, bold: look.bold, shrink: look.shrink }) };
}

export function fittedCode(el: Element, look: Look): Fitted | null {
  if (el.type !== 'code') return null;
  const box = textBoxOf(el, look);
  const lines = el.props.code.split('\n');
  const cols = Math.max(1, ...lines.map((l) => l.length));
  const wanted = Math.min(look.size, box.w / (cols * 0.605), box.h / (lines.length * look.lineHeight));
  const size = look.shrink ? Math.max(Math.min(14, look.size), wanted) : look.size;
  return { size: Math.round(size * 10) / 10, height: lines.length * look.lineHeight * size, overflow: wanted < size - 0.5 };
}

export interface FittedTable extends Fitted {
  columns: number[];
  rows: number[];
  cells: Para[][][];
  padX: number;
  padY: number;
}

export function fittedTable(el: Element, look: Look): FittedTable | null {
  if (el.type !== 'table') return null;
  const { rows, header, column_widths } = el.props;
  const count = Math.max(...rows.map((r) => r.length));
  const cells = rows.map((r) => Array.from({ length: count }, (_, c) => parseText(r[c] ?? '')));
  const weights = Array.from({ length: count }, (_, c) => column_widths?.[c] ?? Math.min(6, Math.max(1.2, ...cells.map((r) => Math.sqrt(r[c]!.reduce((m, p) => Math.max(m, p.runs.reduce((n, run) => n + run.text.length, 0)), 0)) / 2))));
  const sum = weights.reduce((a, b) => a + b, 0);
  const columns = weights.map((v) => (v / sum) * el.frame.w);
  let size = look.size;
  const floor = Math.min(look.size, 18);
  for (;;) {
    const padX = size * 0.6;
    const padY = size * 0.42;
    const natural = cells.map((r, i) => {
      const heights = r.map((paras, c) => fitText(paras, { w: columns[c]! - 2 * padX, h: Infinity }, { size, lineHeight: 1.3, font: look.font, bold: header && i === 0, shrink: false }).height);
      return Math.max(...heights) + 2 * padY;
    });
    const height = natural.reduce((a, b) => a + b, 0);
    if (height <= el.frame.h + 1 || !look.shrink || size <= floor) {
      return { size: Math.round(size * 10) / 10, height, overflow: height > el.frame.h + 1, columns, rows: natural, cells, padX, padY };
    }
    size = Math.max(floor, size * 0.95);
  }
}
