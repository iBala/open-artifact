/**
 * How big text comes out, without a browser. Widths are Helvetica's; other
 * fonts scale from them. The estimate errs wide, so fitted text ends up a
 * little small rather than cut off, and every surface (editor, present, PDF,
 * PowerPoint) uses the same size.
 */

import type { FontKey } from './schema.js';
import { FONTS } from './themes.js';
import type { Para, Run } from './text.js';

// Codes 32–126, thousandths of an em.
const WIDTHS = [
  278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556,
  1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556,
  333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584,
];
const SAFETY = 1.03;

export function widthOf(text: string, size: number, font: FontKey, bold = false): number {
  if (font === 'mono') {
    let cells = 0;
    for (const ch of text) cells += isWide(ch.codePointAt(0)!) ? 1.66 : 1;
    return cells * 0.605 * size;
  }
  let sum = 0;
  for (const ch of text) {
    const code = ch.codePointAt(0)!;
    sum += code < 127 ? (WIDTHS[code - 32] ?? 0) : isWide(code) ? 1000 : 600;
  }
  return (sum / 1000) * size * FONTS[font].width * (bold ? 1.07 : 1) * SAFETY;
}

function isWide(code: number): boolean {
  return (code >= 0x1100 && code <= 0x115f) || (code >= 0x2e80 && code <= 0xd7ff) || (code >= 0xf900 && code <= 0xfaff) || (code >= 0xff00 && code <= 0xff60) || code >= 0x1f000;
}

/** Space a list level takes, in em. */
export const INDENT_EM = 1.15;
/** Space between paragraphs, in em. */
export const PARA_GAP_EM = 0.4;

function linesIn(runs: Run[], width: number, size: number, font: FontKey, bold: boolean): number {
  let lines = 1;
  let x = 0;
  for (const run of runs) {
    const f = run.code ? 'mono' : font;
    const b = bold || !!run.bold;
    for (const word of run.text.split(/(?<=\s)|(?=[\u2e80-\ud7ff\uff00-\uff60])/)) {
      const full = widthOf(word, size, f, b);
      const visible = widthOf(word.trimEnd(), size, f, b);
      if (x > 0 && x + visible > width) {
        lines += 1;
        x = 0;
      }
      if (visible > width) {
        // A word longer than the line breaks inside.
        lines += Math.ceil(visible / width) - 1;
        x = visible % width;
      } else x += full;
    }
  }
  return lines;
}

export function heightOf(paras: Para[], width: number, size: number, lineHeight: number, font: FontKey, bold = false): number {
  let height = 0;
  paras.forEach((p, i) => {
    const indent = p.kind === 'p' ? 0 : (p.level + 1) * INDENT_EM * size;
    height += linesIn(p.runs, Math.max(size, width - indent), size, font, bold) * size * lineHeight;
    if (i) height += PARA_GAP_EM * size;
  });
  return height;
}

export interface Fitted {
  size: number;
  /** Height the text takes at that size. */
  height: number;
  /** Still taller or wider than its box at the smallest size allowed. */
  overflow: boolean;
}

/** The smallest text gets by shrinking, as a share of its size, and in units. */
const MIN_SCALE = 0.45;
export const MIN_SIZE = 18;

export function fitText(
  paras: Para[],
  box: { w: number; h: number },
  options: { size: number; lineHeight: number; font: FontKey; bold?: boolean; shrink: boolean },
): Fitted {
  const { lineHeight, font, bold = false } = options;
  const floor = Math.min(options.size, Math.max(MIN_SIZE, options.size * MIN_SCALE));
  const longest = (size: number) =>
    Math.max(
      0,
      ...paras.flatMap((p) =>
        p.runs.flatMap((r) => r.text.split(/\s+/).map((word) => (/[\u2e80-\ud7ff]/.test(word) ? 0 : widthOf(word, size, r.code ? 'mono' : font, bold || !!r.bold) + (p.kind === 'p' ? 0 : (p.level + 1) * INDENT_EM * size)))),
      ),
    );
  let size = options.size;
  for (;;) {
    const height = heightOf(paras, box.w, size, lineHeight, font, bold);
    const fits = height <= box.h + 1 && longest(size) <= box.w + 1;
    if (fits || !options.shrink || size <= floor) return { size: Math.round(size * 10) / 10, height, overflow: !fits };
    size = Math.max(floor, size * 0.96);
  }
}
