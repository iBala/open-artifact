/**
 * A slide as HTML. The editor's canvas, thumbnails, presenting, embeds, HTML
 * export and PDF all draw slides with this, at 1920 × 1080; whoever shows it
 * scales it. Every word is escaped and every link and image address checked.
 */

import { SLIDE_H, SLIDE_W, isAssetSrc, isSafeHref, type Deck, type Element, type Slide } from './schema.js';
import { slotOf } from './layouts.js';
import { FONTS, colorOf, paletteOf, resolveTheme, type Palette } from './themes.js';
import { fittedCode, fittedTable, fittedText, lookOf, type Look } from './look.js';
import { INDENT_EM, PARA_GAP_EM, fitText } from './measure.js';
import { parseText, type Para, type Run } from './text.js';
import { chartSvg } from './chart.js';
import { esc } from './escape.js';

export interface RenderOptions {
  /** Turns a stored image address into one that loads here (a base path, a data: URI). null leaves it out. */
  image?: (src: string) => string | null;
  /** Rewrites a link's address. */
  link?: (href: string) => string;
  /** Draws empty slots' prompts, for the editor. */
  placeholders?: boolean;
  /** An element drawn by somebody else for now (being typed in). */
  hide?: string | null;
  /** The slide's number, from 1, and how many there are. */
  number?: number;
}

const COVERS = new Set(['title', 'section', 'closing']);
const n = (v: number) => String(Math.round(v * 100) / 100);

export function renderSlide(deck: Pick<Deck, 'theme' | 'settings'>, slide: Slide, options: RenderOptions = {}): string {
  const palette = paletteOf(deck, slide);
  const theme = resolveTheme(deck.theme);
  const image = (src: string) => (isAssetSrc(src) ? (options.image ? options.image(src) : src) : null);
  const parts: string[] = [];
  const bg = slide.background;
  const picture = bg?.image ? image(bg.image) : null;
  if (picture) {
    parts.push(`<img src="${esc(picture)}" alt="" draggable="false" style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover">`);
    if (bg?.dim) parts.push(`<div style="position:absolute;inset:0;background:#000;opacity:${n(bg.dim)}"></div>`);
  }
  for (const el of slide.elements) {
    if (options.hide === el.id) continue;
    parts.push(renderElement(deck, slide, el, palette, options, image));
  }
  parts.push(furniture(deck, slide, palette, theme.body, options, image));
  return `<div class="oa-slide" style="position:relative;overflow:hidden;width:${SLIDE_W}px;height:${SLIDE_H}px;background:${colorOf(bg?.color, palette, palette.background)};color:${palette.text};font-family:${esc(FONTS[theme.body].css)};line-height:1.3;text-align:left;font-kerning:normal;-webkit-print-color-adjust:exact;print-color-adjust:exact">${parts.join('')}</div>`;
}

/** Footer, slide number and logo. */
function furniture(deck: Pick<Deck, 'theme' | 'settings'>, slide: Slide, palette: Palette, font: keyof typeof FONTS, options: RenderOptions, image: (src: string) => string | null): string {
  const cover = COVERS.has(slide.layout);
  const out: string[] = [];
  const logo = deck.theme.logo ? image(deck.theme.logo) : null;
  if (logo) out.push(`<img src="${esc(logo)}" alt="" draggable="false" style="position:absolute;${cover ? 'right:120px;top:112px;height:80px;max-width:360px' : 'right:120px;top:44px;height:40px;max-width:200px'};object-fit:contain;object-position:right center">`);
  if (cover) return out.join('');
  const base = `position:absolute;bottom:36px;font-size:22px;line-height:30px;color:${palette.muted};font-family:${esc(FONTS[font].css)}`;
  if (deck.settings.footer) out.push(`<div style="${base};left:120px;max-width:1400px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${esc(deck.settings.footer)}</div>`);
  if (deck.settings.slide_numbers && options.number) out.push(`<div style="${base};right:120px;font-variant-numeric:tabular-nums">${options.number}</div>`);
  return out.join('');
}

export function elementIsEmpty(el: Element): boolean {
  if (el.type === 'text') return el.props.text.trim() === '';
  if (el.type === 'image') return !el.props.src;
  if (el.type === 'code') return el.props.code.trim() === '';
  return false;
}

function renderElement(deck: Pick<Deck, 'theme' | 'settings'>, slide: Slide, el: Element, palette: Palette, options: RenderOptions, image: (src: string) => string | null): string {
  const empty = elementIsEmpty(el);
  const look = lookOf(deck, slide, el, palette);
  if (empty && !options.placeholders && !look.fill && !look.stroke) return '';
  const { x, y, w, h } = el.frame;
  const box = [
    'position:absolute',
    `left:${n(x)}px`,
    `top:${n(y)}px`,
    `width:${n(w)}px`,
    `height:${n(h)}px`,
    el.rotation ? `transform:rotate(${n(el.rotation)}deg)` : '',
    look.opacity < 1 ? `opacity:${n(look.opacity)}` : '',
  ]
    .filter(Boolean)
    .join(';');
  const inner = empty && options.placeholders ? placeholder(slide, el, look, palette) : content(el, look, palette, options, image);
  return `<div data-el="${esc(el.id)}" style="${box}">${inner}</div>`;
}

function fontCss(look: Look, size: number): string {
  return `font-family:${esc(FONTS[look.font].css)};font-size:${n(size)}px;line-height:${look.lineHeight};font-weight:${look.weight};${look.italic ? 'font-style:italic;' : ''}color:${look.color};text-align:${look.align}`;
}

/** Fill and outline of a plain box. */
function boxCss(look: Look): string {
  return `${look.fill ? `background:${look.fill};` : ''}${look.stroke && look.strokeWidth ? `box-shadow:inset 0 0 0 ${n(look.strokeWidth)}px ${look.stroke};` : ''}${look.radius ? `border-radius:${n(look.radius)}px;` : ''}`;
}

function placeholder(slide: Slide, el: Element, look: Look, palette: Palette): string {
  const words = slotOf(slide.layout, el.role)?.placeholder ?? (el.type === 'image' ? 'Picture' : el.type === 'code' ? 'Code' : 'Text');
  const edge = `box-shadow:inset 0 0 0 2px ${palette.line};`;
  if (el.type === 'image') {
    return `<div class="oa-slide-prompt" style="height:100%;background:${palette.surface};display:flex;align-items:center;justify-content:center;color:${palette.muted};font-size:30px">${esc(words)}</div>`;
  }
  const size = Math.min(look.size, fitText([{ kind: 'p', level: 0, runs: [{ text: words }] }], { w: el.frame.w, h: Math.max(el.frame.h, 1) }, { size: look.size, lineHeight: look.lineHeight, font: look.font, bold: look.bold, shrink: true }).size);
  return `<div class="oa-slide-prompt" style="height:100%;${edge}${column(look)}">${`<div style="${fontCss(look, size)};color:${palette.muted};opacity:.75">${esc(words)}</div>`}</div>`;
}

function column(look: Look): string {
  return `display:flex;flex-direction:column;justify-content:${look.valign === 'middle' ? 'center' : look.valign === 'bottom' ? 'flex-end' : 'flex-start'}`;
}

function content(el: Element, look: Look, palette: Palette, options: RenderOptions, image: (src: string) => string | null): string {
  switch (el.type) {
    case 'text':
    case 'shape': {
      const fitted = fittedText(el, look)!;
      const { box } = fitted;
      const words = el.props.text.trim()
        ? `<div style="position:absolute;left:${n(box.x)}px;top:${n(box.y)}px;width:${n(box.w)}px;height:${n(box.h)}px;${column(look)}"><div style="${fontCss(look, fitted.size)};overflow-wrap:anywhere">${parasHtml(fitted.paras, look, palette, options)}</div></div>`
        : '';
      if (el.type === 'text') return `<div style="position:absolute;inset:0;${boxCss(look)}"></div>${words}`;
      return shapeSvg(el.props.shape, el.frame.w, el.frame.h, look) + words;
    }
    case 'line':
      return lineSvg(el.props, el.frame.w, el.frame.h, look);
    case 'image': {
      const src = el.props.src ? image(el.props.src) : null;
      if (!src) return '';
      return `<img src="${esc(src)}" alt="${esc(el.props.alt)}" draggable="false" style="width:100%;height:100%;display:block;object-fit:${el.props.fit};${boxCss(look)}">`;
    }
    case 'table': {
      const t = fittedTable(el, look)!;
      const spare = Math.max(0, el.frame.h - t.height) / t.rows.length;
      const grow = Math.min(spare, t.size * 0.9);
      const rows = t.cells.map((cells, r) => {
        const head = el.props.header && r === 0;
        const tds = cells.map((paras, c) => {
          const align = el.props.align?.[c] ?? 'left';
          const tag = head ? 'th scope="col"' : 'td';
          return `<${tag} style="padding:0 ${n(t.padX)}px;vertical-align:middle;text-align:${align};font-weight:${head ? 700 : look.weight};border-bottom:2px solid ${head ? palette.muted : palette.line}">${parasHtml(paras, look, palette, options)}</${head ? 'th' : 'td'}>`;
        });
        return `<tr style="height:${n(t.rows[r]! + grow)}px${head && look.fill ? `;background:${look.fill}` : ''}">${tds.join('')}</tr>`;
      });
      return `<table style="border-collapse:collapse;table-layout:fixed;width:100%;font-family:${esc(FONTS[look.font].css)};font-size:${n(t.size)}px;line-height:1.3;color:${look.color}"><colgroup>${t.columns.map((c) => `<col style="width:${n(c)}px">`).join('')}</colgroup><tbody>${rows.join('')}</tbody></table>`;
    }
    case 'chart': {
      const p = look.padding;
      return `<div style="position:absolute;inset:0;padding:${n(p)}px;box-sizing:border-box;${boxCss(look)}">${chartSvg(el.props, { w: Math.max(80, el.frame.w - 2 * p), h: Math.max(60, el.frame.h - 2 * p) }, look.fill ? { ...palette, background: look.fill } : palette, { size: look.size, font: look.font })}</div>`;
    }
    case 'stat': {
      const s = statSizes(el, look);
      const delta = el.props.delta
        ? `<div style="margin-top:${n(s.small * 0.4)}px;font-size:${n(s.small)}px;font-weight:600;color:${el.props.trend === 'good' ? palette.good : el.props.trend === 'bad' ? palette.bad : palette.muted}">${el.props.trend === 'good' || el.props.trend === 'bad' ? `${/^\s*[-−]/.test(el.props.delta) ? '▼' : '▲'} ` : ''}${esc(el.props.delta)}</div>`
        : '';
      return `<div style="position:absolute;inset:0;padding:${n(look.padding)}px;box-sizing:border-box;${boxCss(look)}${column(look)};text-align:${look.align}"><div style="${fontCss(look, s.value)};white-space:nowrap">${esc(el.props.value)}</div>${el.props.label ? `<div style="margin-top:${n(s.small * 0.3)}px;font-size:${n(s.small)}px;color:${palette.text}">${esc(el.props.label)}</div>` : ''}${delta}</div>`;
    }
    case 'code': {
      const f = fittedCode(el, look)!;
      return `<pre style="position:absolute;inset:0;margin:0;padding:${n(look.padding)}px;box-sizing:border-box;overflow:hidden;${boxCss(look)}${fontCss(look, f.size)};white-space:pre;tab-size:2">${esc(el.props.code)}</pre>`;
    }
  }
}

/** The figure's size, and its label's. */
export function statSizes(el: Element & { type: 'stat' }, look: Look): { value: number; small: number } {
  const w = Math.max(1, el.frame.w - 2 * look.padding);
  const h = Math.max(1, el.frame.h - 2 * look.padding);
  const small = Math.max(20, Math.min(34, h * 0.13));
  const lines = (el.props.label ? 1 : 0) + (el.props.delta ? 1 : 0);
  const f = fitText([{ kind: 'p', level: 0, runs: [{ text: el.props.value.replace(/ /g, '\u00a0') }] }], { w, h: Math.max(24, h - lines * small * 1.7) }, { size: look.size, lineHeight: look.lineHeight, font: look.font, bold: look.bold, shrink: true });
  return { value: f.size, small };
}

export function parasHtml(paras: Para[], look: Pick<Look, 'align'>, palette: Palette, options: Pick<RenderOptions, 'link'> = {}): string {
  return paras
    .map((p, i) => {
      const gap = i ? `margin-top:${PARA_GAP_EM}em;` : '';
      const runs = p.runs.map((r) => runHtml(r, palette, options)).join('') || '<br>';
      if (p.kind === 'p') return `<div style="${gap}">${runs}</div>`;
      const mark = p.kind === 'number' ? `${p.number}.` : p.level % 2 ? '–' : '•';
      const justify = look.align === 'center' ? 'justify-content:center;' : look.align === 'right' ? 'justify-content:flex-end;' : '';
      return `<div style="${gap}display:flex;${justify}padding-left:${n(p.level * INDENT_EM)}em"><span style="flex:none;min-width:${INDENT_EM}em;padding-right:.25em;box-sizing:border-box;color:${palette.accent}">${mark}</span><span style="min-width:0">${runs}</span></div>`;
    })
    .join('');
}

function runHtml(run: Run, palette: Palette, options: Pick<RenderOptions, 'link'>): string {
  const css: string[] = [];
  if (run.bold) css.push('font-weight:700');
  if (run.italic) css.push('font-style:italic');
  const lines = [run.underline || run.href ? 'underline' : '', run.strike ? 'line-through' : ''].filter(Boolean).join(' ');
  if (lines) css.push(`text-decoration:${lines}`);
  if (run.code) css.push(`font-family:${esc(FONTS.mono.css)};font-size:.92em;background:${palette.surface};border-radius:.2em;padding:0 .2em`);
  if (run.color) css.push(`color:${colorOf(run.color, palette, palette.text)}`);
  else if (run.href) css.push(`color:${palette.accent}`);
  const text = esc(run.text);
  if (run.href && isSafeHref(run.href)) return `<a href="${esc(options.link ? options.link(run.href) : run.href)}" target="_blank" rel="noopener noreferrer" style="${css.join(';')}">${text}</a>`;
  return css.length ? `<span style="${css.join(';')}">${text}</span>` : text;
}

/** Outlines on a 100 × 100 box. */
const POLYGONS: Record<string, Array<[number, number]>> = {
  triangle: [[50, 0], [100, 100], [0, 100]],
  diamond: [[50, 0], [100, 50], [50, 100], [0, 50]],
  arrow: [[0, 22], [66, 22], [66, 0], [100, 50], [66, 100], [66, 78], [0, 78]],
  chevron: [[0, 0], [78, 0], [100, 50], [78, 100], [0, 100], [22, 50]],
  hexagon: [[14, 0], [86, 0], [100, 50], [86, 100], [14, 100], [0, 50]],
  star: [[50, 0], [61.8, 35.3], [97.6, 34.5], [69, 56.2], [79.4, 90.5], [50, 70], [20.6, 90.5], [31, 56.2], [2.4, 34.5], [38.2, 35.3]],
  speech: [[0, 0], [100, 0], [100, 80], [38, 80], [18, 100], [18, 80], [0, 80]],
};

function dashOf(look: Look): string {
  const s = look.strokeWidth;
  return look.dash === 'dashed' ? ` stroke-dasharray="${n(s * 3.5)} ${n(s * 2.5)}"` : look.dash === 'dotted' ? ` stroke-dasharray="0.1 ${n(s * 2)}" stroke-linecap="round"` : '';
}

function shapeSvg(shape: string, w: number, h: number, look: Look): string {
  const s = look.stroke ? look.strokeWidth : 0;
  const paint = `fill="${look.fill ?? 'none'}"${s ? ` stroke="${look.stroke}" stroke-width="${n(s)}"${dashOf(look)}` : ''}`;
  const i = s / 2;
  const iw = Math.max(0, w - s);
  const ih = Math.max(0, h - s);
  const body =
    shape === 'rectangle'
      ? `<rect x="${n(i)}" y="${n(i)}" width="${n(iw)}" height="${n(ih)}" rx="${n(Math.min(look.radius, iw / 2, ih / 2))}" ${paint}/>`
      : shape === 'ellipse'
        ? `<ellipse cx="${n(w / 2)}" cy="${n(h / 2)}" rx="${n(iw / 2)}" ry="${n(ih / 2)}" ${paint}/>`
        : `<polygon points="${POLYGONS[shape]!.map(([px, py]) => `${n(i + (px / 100) * iw)},${n(i + (py / 100) * ih)}`).join(' ')}" stroke-linejoin="round" ${paint}/>`;
  return `<svg width="${n(w)}" height="${n(h)}" aria-hidden="true" style="position:absolute;inset:0;overflow:visible">${body}</svg>`;
}

function lineSvg(props: { flip: boolean; start: string; end: string }, w: number, h: number, look: Look): string {
  const s = look.strokeWidth || 4;
  const color = look.stroke ?? look.color;
  let a: [number, number] = [0, props.flip ? h : 0];
  let b: [number, number] = [w, props.flip ? 0 : h];
  const length = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
  const u: [number, number] = [(b[0] - a[0]) / length, (b[1] - a[1]) / length];
  const size = Math.max(16, s * 4);
  const caps: string[] = [];
  const cap = (kind: string, at: [number, number], dir: 1 | -1): [number, number] => {
    if (kind === 'dot') {
      caps.push(`<circle cx="${n(at[0])}" cy="${n(at[1])}" r="${n(size / 2)}" fill="${color}"/>`);
      return at;
    }
    if (kind !== 'arrow') return at;
    const back: [number, number] = [at[0] - u[0] * dir * size, at[1] - u[1] * dir * size];
    const side: [number, number] = [-u[1] * size * 0.5, u[0] * size * 0.5];
    caps.push(`<polygon points="${n(at[0])},${n(at[1])} ${n(back[0] + side[0])},${n(back[1] + side[1])} ${n(back[0] - side[0])},${n(back[1] - side[1])}" fill="${color}"/>`);
    return [at[0] - u[0] * dir * size * 0.8, at[1] - u[1] * dir * size * 0.8];
  };
  a = cap(props.start, a, -1);
  b = cap(props.end, b, 1);
  return `<svg width="${n(Math.max(w, 1))}" height="${n(Math.max(h, 1))}" aria-hidden="true" style="position:absolute;left:0;top:0;overflow:visible"><line x1="${n(a[0])}" y1="${n(a[1])}" x2="${n(b[0])}" y2="${n(b[1])}" stroke="${color}" stroke-width="${n(s)}"${dashOf(look)}/>${caps.join('')}</svg>`;
}

/** Inline text only (a table cell in a preview, a title), as HTML. */
export function inlineHtml(text: string, palette: Palette): string {
  return parasHtml(parseText(text), { align: 'left' }, palette);
}
