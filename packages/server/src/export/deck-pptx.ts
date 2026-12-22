/**
 * A deck as PowerPoint, made of native objects: text stays text, tables and
 * charts stay editable. Sizes and places come from the same functions the
 * renderer uses, so the file looks like the deck.
 */

import { createRequire } from 'node:module';
import JSZip from 'jszip';
import type pptxgen from 'pptxgenjs';
import {
  FONTS,
  INDENT_EM,
  PARA_GAP_EM,
  SLIDE_H,
  colorOf,
  donutSlices,
  describeChart,
  elementIsEmpty,
  fittedCode,
  fittedTable,
  fittedText,
  isSafeHref,
  lookOf,
  paletteOf,
  resolveTheme,
  showsLegend,
  statSizes,
  type Deck,
  type Element,
  type ElementOf,
  type Look,
  type Palette,
  type Para,
  type Slide,
  type ValueFormat,
} from '@open-artifact/deck';
import { imageSize } from './docx.js';

// Its ES build carries a .js name without "type": "module", which not every loader accepts; the CommonJS one always loads.
const Pptx = createRequire(import.meta.url)('pptxgenjs') as typeof pptxgen;

/** 1920 slide units across 13.333 inches. */
const inch = (units: number) => units / 144;
/** Slide units to points. */
const pt = (units: number) => Math.round((units / 2) * 10) / 10;
const hex = (color: string) => color.replace('#', '').toUpperCase();

const COVERS = new Set(['title', 'section', 'closing']);
const SHAPE: Record<ElementOf<'shape'>['props']['shape'], string> = {
  rectangle: 'rect',
  ellipse: 'ellipse',
  triangle: 'triangle',
  diamond: 'diamond',
  arrow: 'rightArrow',
  chevron: 'chevron',
  hexagon: 'hexagon',
  star: 'star5',
  speech: 'wedgeRectCallout',
};

export type LoadPicture = (src: string) => Promise<{ bytes: Uint8Array; contentType: string } | null>;
type PptxSlide = ReturnType<InstanceType<typeof pptxgen>['addSlide']>;
type TextRun = { text: string; options: Record<string, unknown> };

export async function deckToPptx(deck: Deck, load: LoadPicture): Promise<Uint8Array> {
  const pptx = new Pptx();
  pptx.defineLayout({ name: 'DECK', width: inch(1920), height: inch(SLIDE_H) });
  pptx.layout = 'DECK';
  pptx.title = deck.title;
  pptx.author = 'Open Artifact';
  pptx.company = '';
  const theme = resolveTheme(deck.theme);
  pptx.theme = { headFontFace: FONTS[theme.heading].office, bodyFontFace: FONTS[theme.body].office };

  const pictures = new Map<string, Picture | null>();
  const picture = async (src: string): Promise<Picture | null> => {
    if (!pictures.has(src)) {
      const file = await load(src);
      pictures.set(src, file ? { data: `${file.contentType};base64,${Buffer.from(file.bytes).toString('base64')}`, size: imageSize(file.bytes) } : null);
    }
    return pictures.get(src)!;
  };

  for (const slide of deck.slides) {
    const out = pptx.addSlide();
    if (slide.hidden) out.hidden = true;
    const palette = paletteOf(deck, slide);
    out.background = { color: hex(colorOf(slide.background?.color, palette, palette.background)) };
    if (slide.background?.image) {
      const file = await picture(slide.background.image);
      if (file) {
        placePicture(out, file, { x: 0, y: 0, w: 1920, h: SLIDE_H }, 'cover', {});
        if (slide.background.dim) out.addShape('rect' as never, { x: 0, y: 0, w: '100%', h: '100%', fill: { color: '000000', transparency: Math.round((1 - slide.background.dim) * 100) } });
      }
    }
    for (const el of slide.elements) await place(out, deck, slide, el, palette, picture);
    await furniture(out, deck, slide, palette, picture);
    if (slide.notes.trim()) out.addNotes(slide.notes);
  }
  if (deck.slides.length === 0) pptx.addSlide();
  return withoutEmptyPoints((await pptx.write({ outputType: 'nodebuffer' })) as Buffer, deck);
}

/** The library writes a missing chart value as an empty number, which strict readers refuse; a gap is simply not listed. */
async function withoutEmptyPoints(file: Buffer, deck: Deck): Promise<Uint8Array> {
  const gaps = deck.slides.some((slide) => slide.elements.some((el) => el.type === 'chart' && el.props.series.some((s) => el.props.categories.some((_, i) => s.values[i] == null))));
  if (!gaps) return new Uint8Array(file);
  const zip = await JSZip.loadAsync(file);
  for (const entry of zip.file(/^ppt\/charts\/chart\d+\.xml$/)) {
    zip.file(entry.name, (await entry.async('string')).replace(/<c:pt idx="\d+"><c:v><\/c:v><\/c:pt>/g, ''));
  }
  return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
}

interface Picture {
  data: string;
  size: { width: number; height: number } | null;
}

function placePicture(out: PptxSlide, file: Picture, frame: Element['frame'], fit: 'cover' | 'contain', extra: Record<string, unknown>): void {
  const { x, y, w, h } = frame;
  const at = { data: file.data, ...extra };
  if (!file.size) {
    out.addImage({ ...at, x: inch(x), y: inch(y), w: inch(w), h: inch(h) });
    return;
  }
  const ratios = [w / file.size.width, h / file.size.height] as const;
  const scale = fit === 'cover' ? Math.max(...ratios) : Math.min(...ratios);
  const iw = file.size.width * scale;
  const ih = file.size.height * scale;
  if (fit === 'contain') {
    out.addImage({ ...at, x: inch(x + (w - iw) / 2), y: inch(y + (h - ih) / 2), w: inch(iw), h: inch(ih) });
    return;
  }
  // The whole picture's size, and the part of it that shows.
  out.addImage({ ...at, x: inch(x), y: inch(y), w: inch(iw), h: inch(ih), sizing: { type: 'crop', x: inch((iw - w) / 2), y: inch((ih - h) / 2), w: inch(w), h: inch(h) } });
}

async function furniture(out: PptxSlide, deck: Deck, slide: Slide, palette: Palette, picture: (src: string) => Promise<Picture | null>): Promise<void> {
  const cover = COVERS.has(slide.layout);
  const logo = deck.theme.logo ? await picture(deck.theme.logo) : null;
  if (logo) {
    const box = cover ? { w: 360, h: 80, y: 112 } : { w: 200, h: 40, y: 44 };
    const ratio = logo.size ? logo.size.width / logo.size.height : box.w / box.h;
    const w = Math.min(box.w, box.h * ratio);
    out.addImage({ data: logo.data, x: inch(1800 - w), y: inch(box.y + (box.h - w / ratio) / 2), w: inch(w), h: inch(w / ratio), altText: 'Logo' });
  }
  if (cover) return;
  const base = { fontFace: FONTS[resolveTheme(deck.theme).body].office, fontSize: 11, color: hex(palette.muted) };
  if (deck.settings.footer) out.addText(deck.settings.footer, { ...base, x: inch(120), y: inch(1010), w: inch(1400), h: inch(40), margin: 0, valign: 'middle' });
  if (deck.settings.slide_numbers) out.slideNumber = { ...base, x: inch(1600), y: inch(1010), w: inch(200), h: inch(40), align: 'right' };
}

function runsOf(paras: Para[], palette: Palette, sizePt: number, base: Record<string, unknown> = {}): TextRun[] {
  const out: TextRun[] = [];
  paras.forEach((para, i) => {
    const runs = para.runs.length ? para.runs : [{ text: '' }];
    runs.forEach((run, r) => {
      const options: Record<string, unknown> = {
        ...base,
        ...(run.bold ? { bold: true } : {}),
        ...(run.italic ? { italic: true } : {}),
        ...(run.underline ? { underline: { style: 'sng' } } : {}),
        ...(run.strike ? { strike: 'sngStrike' } : {}),
        ...(run.code ? { fontFace: FONTS.mono.office } : {}),
        ...(run.color ? { color: hex(colorOf(run.color, palette, palette.text)) } : {}),
        ...(run.href && isSafeHref(run.href) ? { hyperlink: { url: run.href } } : {}),
        // Paragraph settings belong on its first run.
        ...(r === 0
          ? {
              ...(para.kind === 'p' ? {} : { bullet: { ...(para.kind === 'number' ? { type: 'number', numberStartAt: para.number ?? 1 } : {}), indent: Math.round(sizePt * INDENT_EM) }, indentLevel: para.level }),
              ...(i < paras.length - 1 ? { paraSpaceAfter: Math.round(sizePt * PARA_GAP_EM) } : {}),
            }
          : {}),
        ...(r === runs.length - 1 && i < paras.length - 1 ? { breakLine: true } : {}),
      };
      out.push({ text: run.text, options });
    });
  });
  return out;
}

function boxOf(el: Element, look: Look) {
  const seeThrough = Math.round((1 - look.opacity) * 100);
  return {
    x: inch(el.frame.x),
    y: inch(el.frame.y),
    w: inch(el.frame.w),
    h: inch(el.frame.h),
    ...(el.rotation ? { rotate: ((el.rotation % 360) + 360) % 360 } : {}),
    ...(look.fill ? { fill: { color: hex(look.fill), ...(seeThrough ? { transparency: seeThrough } : {}) } } : {}),
    ...(look.stroke && look.strokeWidth ? { line: { color: hex(look.stroke), width: pt(look.strokeWidth), dashType: look.dash === 'dashed' ? 'dash' : look.dash === 'dotted' ? 'sysDot' : 'solid' } } : {}),
  };
}

function rounded(look: Look, el: Element) {
  return look.radius ? { shape: 'roundRect', rectRadius: inch(Math.min(look.radius, el.frame.w / 2, el.frame.h / 2)) } : {};
}

async function place(out: PptxSlide, deck: Deck, slide: Slide, el: Element, palette: Palette, picture: (src: string) => Promise<Picture | null>): Promise<void> {
  const look = lookOf(deck, slide, el, palette);
  if (elementIsEmpty(el) && !look.fill && !look.stroke) return;
  const box = boxOf(el, look);
  const font = { fontFace: FONTS[look.font].office, color: hex(look.color), bold: look.bold, italic: look.italic, align: look.align, valign: look.valign };
  const name = { objectName: el.role === 'title' ? 'Title' : `${el.type} ${el.id}` };
  switch (el.type) {
    case 'text':
    case 'shape': {
      const fitted = fittedText(el, look)!;
      const inner = fitted.box;
      // PowerPoint keeps words inside a shape's own outline; only the padding is ours to add.
      const margins = el.type === 'shape' ? pt(look.padding) : [inner.x, el.frame.w - inner.x - inner.w, el.frame.h - inner.y - inner.h, inner.y].map((v) => Math.max(0, pt(v)));
      // Its speech bubble hangs the tail below the box; ours is inside.
      const tail = el.type === 'shape' && el.props.shape === 'speech' ? { h: inch(el.frame.h * 0.8) } : {};
      const shape = el.type === 'shape' ? (el.props.shape === 'rectangle' && look.radius ? rounded(look, el) : { shape: SHAPE[el.props.shape] }) : rounded(look, el);
      const size = pt(fitted.size);
      out.addText(
        (el.props.text.trim() ? runsOf(fitted.paras, palette, size) : [{ text: '', options: {} }]) as never,
        { ...box, ...tail, ...name, ...font, ...shape, fontSize: size, lineSpacingMultiple: Math.round((look.lineHeight / 1.2) * 100) / 100, margin: margins as never, fit: 'none', wrap: true } as never,
      );
      return;
    }
    case 'line': {
      const end = (kind: string) => (kind === 'arrow' ? 'triangle' : kind === 'dot' ? 'oval' : 'none');
      out.addShape('line' as never, { ...box, ...name, ...(el.props.flip ? { flipV: true } : {}), line: { ...(box.line as object), beginArrowType: end(el.props.start), endArrowType: end(el.props.end) } } as never);
      return;
    }
    case 'image': {
      const file = await picture(el.props.src!);
      if (file) placePicture(out, file, el.frame, el.props.fit, { altText: el.props.alt || 'Picture', ...name, ...(box.rotate ? { rotate: box.rotate } : {}), ...(look.opacity < 1 ? { transparency: Math.round((1 - look.opacity) * 100) } : {}) });
      return;
    }
    case 'table': {
      const t = fittedTable(el, look)!;
      const rows = t.cells.map((cells, r) => {
        const head = el.props.header && r === 0;
        const rule = { type: 'solid', pt: 1, color: hex(head ? palette.muted : palette.line) };
        const none = { type: 'none' };
        return cells.map((paras, c) => ({
          text: runsOf(paras, palette, pt(t.size), { fontSize: pt(t.size), fontFace: font.fontFace, color: font.color, ...(head ? { bold: true } : {}) }),
          options: { align: el.props.align?.[c] ?? 'left', valign: 'middle', border: [none, none, rule, none], ...(head && look.fill ? { fill: { color: hex(look.fill) } } : {}) },
        }));
      });
      out.addTable(rows as never, {
        x: box.x, y: box.y, w: box.w,
        colW: t.columns.map(inch), rowH: t.rows.map(inch),
        fontFace: font.fontFace, fontSize: pt(t.size), color: font.color,
        // Inches here, unlike everywhere else in this library.
        margin: [inch(t.padY), inch(t.padX), inch(t.padY), inch(t.padX)] as never,
        ...name,
      } as never);
      return;
    }
    case 'chart':
      placeChart(out, el, look, palette, box, name);
      return;
    case 'stat': {
      const s = statSizes(el, look);
      const { props } = el;
      const small = pt(s.small);
      const mark = props.trend === 'good' || props.trend === 'bad' ? `${/^\s*[-−]/.test(props.delta ?? '') ? '▼' : '▲'} ` : '';
      const runs: TextRun[] = [{ text: props.value, options: { fontSize: pt(s.value), bold: look.bold, breakLine: !!(props.label || props.delta) } }];
      const body = { fontSize: small, fontFace: FONTS[resolveTheme(deck.theme).body].office };
      if (props.label) runs.push({ text: props.label, options: { ...body, color: hex(palette.text), breakLine: !!props.delta } });
      if (props.delta) runs.push({ text: mark + props.delta, options: { ...body, bold: true, color: hex(props.trend === 'good' ? palette.good : props.trend === 'bad' ? palette.bad : palette.muted) } });
      out.addText(runs as never, { ...box, ...name, ...font, bold: false, ...rounded(look, el), margin: pt(look.padding), fit: 'none' } as never);
      return;
    }
    case 'code': {
      const lines = el.props.code.split('\n');
      out.addText(
        lines.map((text, i) => ({ text: text.replace(/\t/g, '  '), options: i < lines.length - 1 ? { breakLine: true } : {} })) as never,
        { ...box, ...name, ...font, ...rounded(look, el), fontSize: pt(fittedCode(el, look)!.size), lineSpacingMultiple: Math.round((look.lineHeight / 1.2) * 100) / 100, margin: pt(look.padding), fit: 'none' } as never,
      );
      return;
    }
  }
}

/** A number format as Excel writes it. */
function formatCode(format: ValueFormat = {}): string {
  const quote = (text: string) => (text ? `"${text.replace(/"/g, '')}"` : '');
  const digits = format.decimals === undefined ? '#,##0.##' : `#,##0${format.decimals ? `.${'0'.repeat(format.decimals)}` : ''}`;
  const plain = (n: string, unit = '') => `${quote(format.prefix ?? '')}${n}${quote(unit + (format.suffix ?? ''))}`;
  if (!format.compact) return plain(format.decimals === undefined ? '#,##0.##' : digits).replace('#,##0.##', '#,##0');
  return `[>=1000000]${plain('0.0,,', 'M')};[>=1000]${plain('0.0,', 'K')};${plain('0')}`;
}

function placeChart(out: PptxSlide, el: ElementOf<'chart'>, look: Look, palette: Palette, box: Record<string, unknown>, name: Record<string, unknown>): void {
  const { props } = el;
  const donut = props.kind === 'donut';
  const slices = donutSlices(props);
  const data = donut
    ? [{ name: props.series[0]!.name || 'Share', labels: slices.map((s) => s.name), values: slices.map((s) => s.value) }]
    : props.series.map((s) => ({ name: s.name, labels: props.categories, values: props.categories.map((_, i) => s.values[i] ?? null) as number[] }));
  const count = donut ? slices.length : props.series.length;
  const text = { color: hex(palette.muted), size: Math.max(8, pt(look.size)), face: FONTS[look.font].office };
  const whole = data.flatMap((d) => d.values).every((v) => v === null || Number.isInteger(v));
  const code = props.format ? formatCode(whole || props.format.decimals !== undefined ? props.format : { ...props.format, decimals: 1 }) : whole ? '#,##0' : '#,##0.0';
  if (look.fill) out.addShape('rect' as never, { x: box.x, y: box.y, w: box.w, h: box.h, fill: box.fill } as never);
  out.addChart((donut ? 'doughnut' : props.kind) as never, data, {
    x: box.x, y: box.y, w: box.w, h: box.h, ...name,
    altText: describeChart(props).slice(0, 1000),
    chartColors: Array.from({ length: count }, (_, i) => hex(palette[`chart${(i % 6) + 1}` as 'chart1'])),
    showLegend: showsLegend(props), legendPos: donut ? 'r' : 't', legendColor: hex(palette.text), legendFontSize: text.size, legendFontFace: text.face,
    showTitle: false, chartArea: { roundedCorners: false },
    ...(donut
      ? { holeSize: 60, showPercent: false, showValue: props.show_values, showLeaderLines: false, dataBorder: { pt: 1.5, color: hex(look.fill ?? palette.background) } }
      : {
          showValue: props.show_values,
          catAxisLabelColor: text.color, catAxisLabelFontSize: text.size, catAxisLabelFontFace: text.face, catAxisLineShow: true, catGridLine: { style: 'none' },
          valAxisLabelColor: text.color, valAxisLabelFontSize: text.size, valAxisLabelFontFace: text.face, valAxisLineShow: false,
          valGridLine: { color: hex(palette.line), size: 0.75 }, valAxisLabelFormatCode: code,
        }),
    dataLabelColor: hex(palette.text), dataLabelFontSize: text.size, dataLabelFontFace: text.face, dataLabelFormatCode: code,
    ...(props.kind === 'bar' ? { barDir: props.horizontal ? 'bar' : 'col', barGrouping: props.stacked ? 'stacked' : 'clustered', barGapWidthPct: 60, ...(props.horizontal ? { catAxisOrientation: 'maxMin' } : {}) } : {}),
    ...(props.kind === 'line' ? { lineSize: 2.5, lineDataSymbolSize: 7 } : {}),
    ...(props.kind === 'area' ? { barGrouping: props.stacked ? 'stacked' : 'standard', chartColorsOpacity: props.stacked ? 90 : 45 } : {}),
  } as never);
}
