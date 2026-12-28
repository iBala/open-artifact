/**
 * A PowerPoint file as slides. Text, shapes, pictures, tables, charts and
 * notes become the deck's own objects, placed where they were; what has no
 * equal here is listed in the notes instead of vanishing.
 *
 * The file is a stranger's: the archive is checked before it is unpacked (see
 * zip-guard.ts), the XML parser resolves no outside entities, and every object
 * is validated by the deck schema before it is kept.
 */

import type JSZip from 'jszip';
import type { DOMParser } from '@xmldom/xmldom';
import {
  Element as DeckElement,
  LIMITS,
  contrast,
  mix,
  newId,
  readableOn,
  textOf,
  type Deck,
  type Element as DeckObject,
  type FontKey,
  type Para,
  type Run,
  type ShapeName,
  type Slide,
  type Style,
} from '@open-artifact/deck';
import { ApiError } from '../errors.js';
import type { ConversionNote } from './html-to-markdown.js';
import { checkOfficeArchive } from './zip-guard.js';

type Node = NonNullable<ReturnType<DOMParser['parseFromString']>['documentElement']>;

export interface PptxDeck {
  title: string | null;
  theme: Deck['theme'];
  settings: Partial<Deck['settings']>;
  /** Image sources are "media:N" until the caller has stored `media[N]`. */
  slides: Slide[];
  media: Uint8Array[];
  notes: ConversionNote[];
}

const SHAPES: Record<string, ShapeName> = {
  rect: 'rectangle', roundRect: 'rectangle', round1Rect: 'rectangle', round2SameRect: 'rectangle', snip1Rect: 'rectangle', flowChartProcess: 'rectangle', flowChartAlternateProcess: 'rectangle',
  ellipse: 'ellipse', flowChartConnector: 'ellipse', triangle: 'triangle', rtTriangle: 'triangle', diamond: 'diamond', flowChartDecision: 'diamond',
  rightArrow: 'arrow', homePlate: 'arrow', notchedRightArrow: 'arrow', chevron: 'chevron', hexagon: 'hexagon', star5: 'star', star4: 'star', star6: 'star',
  wedgeRectCallout: 'speech', wedgeRoundRectCallout: 'speech', wedgeEllipseCallout: 'speech',
};

// --- small XML helpers --------------------------------------------------------

const kids = (node: Node | null | undefined): Node[] => {
  const out: Node[] = [];
  for (let child = node?.firstChild ?? null; child; child = child.nextSibling) if (child.nodeType === 1) out.push(child as unknown as Node);
  return out;
};
const named = (node: Node | null | undefined, name: string) => kids(node).filter((k) => k.localName === name);
/** The first element down a path of local names. */
const at = (node: Node | null | undefined, ...path: string[]): Node | null => {
  let here: Node | null = node ?? null;
  for (const name of path) here = kids(here).find((k) => k.localName === name) ?? null;
  return here;
};
const num = (node: Node | null | undefined, name: string): number | null => {
  const text = node?.getAttribute(name);
  const value = text ? Number(text) : NaN;
  return Number.isFinite(value) ? value : null;
};
const all = (node: Node | null | undefined, name: string): Node[] => kids(node).flatMap((k) => (k.localName === name ? [k] : all(k, name)));

interface Part {
  path: string;
  root: Node;
  rels: Map<string, { target: string; type: string; external: boolean }>;
}

const refuse = (message: string): never => {
  throw new Error(message);
};

class Package {
  private readonly parts = new Map<string, Part | null>();
  constructor(private readonly zip: JSZip) {}

  static async open(bytes: Uint8Array): Promise<Package> {
    if (!(bytes[0] === 0x50 && bytes[1] === 0x4b)) throw new ApiError('validation_failed', 'That file is not a PowerPoint presentation (.pptx), or it is damaged.');
    checkOfficeArchive(bytes, 'PowerPoint file');
    try {
      const { default: JSZip } = await import('jszip');
      return new Package(await JSZip.loadAsync(bytes));
    } catch {
      throw new ApiError('validation_failed', 'That PowerPoint file could not be read. It may be damaged or password-protected.');
    }
  }

  private async xml(path: string): Promise<Node | null> {
    const file = this.zip.file(path);
    if (!file) return null;
    try {
      const { DOMParser } = await import('@xmldom/xmldom');
      return new DOMParser({ errorHandler: { warning: () => undefined, error: refuse, fatalError: refuse } }).parseFromString(await file.async('string'), 'text/xml').documentElement;
    } catch {
      return null;
    }
  }

  async part(path: string): Promise<Part | null> {
    const known = this.parts.get(path);
    if (known !== undefined) return known;
    const root = await this.xml(path);
    let part: Part | null = null;
    if (root) {
      const slash = path.lastIndexOf('/');
      const folder = path.slice(0, slash + 1);
      const rels: Part['rels'] = new Map();
      for (const rel of named(await this.xml(`${folder}_rels/${path.slice(slash + 1)}.rels`), 'Relationship')) {
        const target = rel.getAttribute('Target') ?? '';
        const external = rel.getAttribute('TargetMode') === 'External';
        rels.set(rel.getAttribute('Id') ?? '', { target: external ? target : resolvePath(folder, target), type: (rel.getAttribute('Type') ?? '').split('/').pop() ?? '', external });
      }
      part = { path, root, rels };
    }
    this.parts.set(path, part);
    return part;
  }

  async related(part: Part, type: string): Promise<Part | null> {
    const rel = [...part.rels.values()].find((r) => r.type === type && !r.external);
    return rel ? this.part(rel.target) : null;
  }

  async bytes(path: string): Promise<Uint8Array | null> {
    return (await this.zip.file(path)?.async('uint8array')) ?? null;
  }
}

function resolvePath(folder: string, target: string): string {
  const parts = target.startsWith('/') ? [] : folder.split('/').filter(Boolean);
  for (const step of target.split('/')) {
    if (step === '..') parts.pop();
    else if (step && step !== '.') parts.push(step);
  }
  return parts.join('/');
}

// --- colours --------------------------------------------------------------------

type Scheme = Map<string, string>;
const PRESET_COLORS: Record<string, string> = { black: '#000000', white: '#ffffff', red: '#ff0000', green: '#008000', blue: '#0000ff', yellow: '#ffff00', gray: '#808080', orange: '#ffa500' };

function hsl(hex: string): [number, number, number] {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255) as [number, number, number];
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  const d = max - min;
  if (d === 0) return [0, 0, l];
  const s = d / (1 - Math.abs(2 * l - 1));
  const h = max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h * 60, s, l];
}
function fromHsl(h: number, s: number, l: number): string {
  const f = (n: number) => {
    const k = (n + h / 30) % 12;
    return Math.round(255 * (l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1)))).toString(16).padStart(2, '0');
  };
  return `#${f(0)}${f(8)}${f(4)}`;
}

/** The colour inside a fill or font element, with its brightness changes applied. */
function colorIn(holder: Node | null | undefined, scheme: Scheme): string | null {
  const node = kids(holder).find((k) => /Clr$/.test(k.localName ?? ''));
  if (!node) return null;
  const value = node.getAttribute('val') ?? '';
  let color =
    node.localName === 'srgbClr' ? `#${value.toLowerCase()}`
    : node.localName === 'schemeClr' ? scheme.get(value)
    : node.localName === 'sysClr' ? `#${(node.getAttribute('lastClr') || (value === 'window' ? 'ffffff' : '000000')).toLowerCase()}`
    : PRESET_COLORS[value];
  if (!color || !/^#[0-9a-f]{6}$/.test(color)) return null;
  for (const change of kids(node)) {
    const amount = (num(change, 'val') ?? 100_000) / 100_000;
    if (change.localName === 'lumMod' || change.localName === 'lumOff') {
      const [h, s, l] = hsl(color);
      color = fromHsl(h, s, Math.min(1, Math.max(0, change.localName === 'lumMod' ? l * amount : l + amount)));
    } else if (change.localName === 'tint') color = mix('#ffffff', color, Math.min(1, amount));
    else if (change.localName === 'shade') color = mix('#000000', color, Math.min(1, amount));
  }
  return color;
}

const alphaOf = (holder: Node | null): number | null => {
  const alpha = num(at(kids(holder).find((k) => /Clr$/.test(k.localName ?? '')), 'alpha'), 'val');
  return alpha === null ? null : alpha / 100_000;
};

// --- the reader --------------------------------------------------------------------

interface Place { sx: number; sy: number; ox: number; oy: number }
interface Context { part: Part; layout: Part | null; master: Part | null; scheme: Scheme; fonts: { heading: string; body: string } }

export async function readPptx(bytes: Uint8Array): Promise<PptxDeck> {
  const pkg = await Package.open(bytes);
  const main = named((await pkg.part('_rels/.rels'))?.root, 'Relationship').find((r) => /\/officeDocument$/.test(r.getAttribute('Type') ?? ''));
  const presentation = await pkg.part(resolvePath('', main?.getAttribute('Target') ?? 'ppt/presentation.xml'));
  if (!presentation || presentation.root.localName !== 'presentation') throw new ApiError('validation_failed', 'That file is not a PowerPoint presentation (.pptx), or it is damaged.');
  return new Reader(pkg, presentation).read();
}

class Reader {
  private readonly notes = new Map<string, ConversionNote>();
  private readonly media: Uint8Array[] = [];
  private readonly mediaAt = new Map<string, number | null>();
  private readonly footers = new Map<string, number>();
  private numbered = 0;

  constructor(private readonly pkg: Package, private readonly presentation: Part) {}

  private note(what: string, became: string): void {
    const known = this.notes.get(what);
    if (known) known.count += 1;
    else this.notes.set(what, { what, became, count: 1 });
  }

  async read(): Promise<PptxDeck> {
    const size = at(this.presentation.root, 'sldSz');
    const cx = num(size, 'cx') || 12_192_000;
    const cy = num(size, 'cy') || 6_858_000;
    const scale = Math.min(1920 / cx, 1080 / cy);
    const place: Place = { sx: scale, sy: scale, ox: (1920 - cx * scale) / 2, oy: (1080 - cy * scale) / 2 };
    if (Math.abs(cx / cy - 16 / 9) > 0.02) this.note('Slides that are not 16:9', 'Centred on a 16:9 slide');

    const slides: Slide[] = [];
    let theme: Deck['theme'] = { preset: 'studio' };
    const ids = named(at(this.presentation.root, 'sldIdLst'), 'sldId');
    for (const entry of ids) {
      if (slides.length >= LIMITS.slides) {
        this.note(`Slides after the first ${LIMITS.slides}`, 'Left out');
        continue;
      }
      const rel = this.presentation.rels.get(relId(entry, 'id') ?? '');
      const part = rel ? await this.pkg.part(rel.target) : null;
      if (!part) {
        this.note('Slide that could not be read', 'Left out');
        continue;
      }
      const context = await this.contextFor(part);
      if (slides.length === 0) theme = themeFrom(context);
      slides.push(await this.slide(context, place, themeFrom(context)));
    }
    const core = await this.pkg.part('docProps/core.xml');
    const title = at(core?.root, 'title')?.textContent?.trim() || null;
    const [footer] = [...this.footers].sort((a, b) => b[1] - a[1])[0] ?? [];
    return {
      // PowerPoint's own default says nothing about the deck.
      title: title && !/^(powerpoint presentation|pptxgenjs presentation|presentation)$/i.test(title) ? title.slice(0, 300) : null,
      theme,
      settings: { ...(this.numbered > slides.length / 2 ? { slide_numbers: true } : {}), ...(footer ? { footer: footer.slice(0, 200) } : {}) },
      slides,
      media: this.media,
      notes: [...this.notes.values()],
    };
  }

  private async contextFor(part: Part): Promise<Context> {
    const layout = await this.pkg.related(part, 'slideLayout');
    const master = layout ? await this.pkg.related(layout, 'slideMaster') : null;
    const theme = master ? await this.pkg.related(master, 'theme') : null;
    const scheme: Scheme = new Map();
    for (const entry of kids(at(theme?.root, 'themeElements', 'clrScheme'))) {
      const color = colorIn(entry, scheme);
      if (color) scheme.set(entry.localName!, color);
    }
    const map = at(master?.root, 'clrMap');
    const override = at(part.root, 'clrMapOvr', 'overrideClrMapping') ?? at(layout?.root, 'clrMapOvr', 'overrideClrMapping');
    for (const [alias, usual] of Object.entries({ bg1: 'lt1', tx1: 'dk1', bg2: 'lt2', tx2: 'dk2' })) {
      const color = scheme.get(override?.getAttribute(alias) || map?.getAttribute(alias) || usual);
      if (color) scheme.set(alias, color);
    }
    const font = (name: string) => at(theme?.root, 'themeElements', 'fontScheme', name, 'latin')?.getAttribute('typeface') ?? '';
    return { part, layout, master, scheme, fonts: { heading: font('majorFont'), body: font('minorFont') } };
  }

  private async slide(context: Context, place: Place, theme: Deck['theme']): Promise<Slide> {
    const { part, layout, master } = context;
    const elements: DeckObject[] = [];
    await this.tree(context, at(part.root, 'cSld', 'spTree'), place, elements);
    for (const source of [layout, master]) {
      if (kids(at(source?.root, 'cSld', 'spTree')).some((k) => (k.localName === 'pic' || k.localName === 'sp' || k.localName === 'grpSp') && !placeholderOf(k))) this.note('Artwork on the slide master', 'Left out. Add a logo in Theme');
    }
    if (at(part.root, 'timing')) this.note('Animations', 'Left out');

    const slide: Slide = { id: newId('s'), layout: 'blank', notes: '', elements };
    const background = await this.background(context);
    if (background && (background.image || background.color !== theme.colors?.background)) slide.background = background;
    if (part.root.getAttribute('show') === '0') slide.hidden = true;
    const notes = await this.pkg.related(part, 'notesSlide');
    if (notes) {
      const body = named(at(notes.root, 'cSld', 'spTree'), 'sp').find((sp) => placeholderOf(sp)?.getAttribute('type') === 'body');
      slide.notes = named(at(body, 'txBody'), 'p').map((p) => all(p, 't').map((t) => t.textContent ?? '').join('')).join('\n').trim().slice(0, LIMITS.notes);
    }
    return slide;
  }

  private async background(context: Context): Promise<{ color?: string; image?: string } | null> {
    for (const source of [context.part, context.layout, context.master]) {
      const bg = at(source?.root, 'cSld', 'bg');
      if (!source || !bg) continue;
      const props = at(bg, 'bgPr');
      const picture = at(props, 'blipFill', 'blip');
      if (picture) {
        const image = await this.picture(source, relId(picture, 'embed'));
        if (image) return { image };
      }
      const color = props ? this.fill(props, context.scheme)?.color : colorIn(at(bg, 'bgRef'), context.scheme);
      if (color) return { color };
    }
    return null;
  }

  /** A stored picture's placeholder address, or null for formats browsers do not show. */
  private async picture(part: Part, id: string | null): Promise<string | null> {
    const rel = id ? part.rels.get(id) : undefined;
    if (!rel || rel.external) {
      this.note('Picture linked from elsewhere', 'Left out');
      return null;
    }
    let index = this.mediaAt.get(rel.target);
    if (index === undefined) {
      const bytes = await this.pkg.bytes(rel.target);
      const shown = bytes && ((bytes[0] === 0x89 && bytes[1] === 0x50) || (bytes[0] === 0xff && bytes[1] === 0xd8) || (bytes[0] === 0x47 && bytes[1] === 0x49) || (bytes[0] === 0x52 && bytes[8] === 0x57));
      index = shown ? this.media.push(bytes) - 1 : null;
      this.mediaAt.set(rel.target, index);
    }
    if (index === null) {
      this.note(`Picture in a format browsers do not show (.${rel.target.split('.').pop()})`, 'Left out');
      return null;
    }
    return `media:${index}`;
  }

  private add(into: DeckObject[], element: Record<string, unknown>): void {
    if (into.length >= LIMITS.elements) {
      this.note(`Objects after the first ${LIMITS.elements} on a slide`, 'Left out');
      return;
    }
    // Checked with a stand-in address; the real one comes once the picture is stored.
    const props = element.props as { src?: string };
    const parsed = DeckElement.safeParse({ ...element, props: props.src ? { ...props, src: '/api/assets/pending' } : props });
    if (!parsed.success) {
      this.note('Object that could not be read', 'Left out');
      return;
    }
    into.push(props.src ? ({ ...parsed.data, props: { ...parsed.data.props, src: props.src } } as DeckObject) : parsed.data);
  }

  private async tree(context: Context, tree: Node | null, place: Place, into: DeckObject[]): Promise<void> {
    for (const node of kids(tree)) {
      switch (node.localName) {
        case 'sp':
          this.shape(context, node, place, into);
          break;
        case 'cxnSp':
          this.line(context, node, place, into);
          break;
        case 'pic':
          await this.pic(context, node, place, into);
          break;
        case 'graphicFrame':
          await this.graphic(context, node, place, into);
          break;
        case 'grpSp': {
          const xfrm = at(node, 'grpSpPr', 'xfrm');
          const [off, ext, chOff, chExt] = ['off', 'ext', 'chOff', 'chExt'].map((name) => at(xfrm, name));
          const ratioX = (num(ext, 'cx') ?? 1) / (num(chExt, 'cx') || num(ext, 'cx') || 1);
          const ratioY = (num(ext, 'cy') ?? 1) / (num(chExt, 'cy') || num(ext, 'cy') || 1);
          if (num(xfrm, 'rot')) this.note('Turned group', 'Kept, without the turn');
          await this.tree(context, node, {
            sx: place.sx * ratioX,
            sy: place.sy * ratioY,
            ox: place.ox + ((num(off, 'x') ?? 0) - (num(chOff, 'x') ?? 0) * ratioX) * place.sx,
            oy: place.oy + ((num(off, 'y') ?? 0) - (num(chOff, 'y') ?? 0) * ratioY) * place.sy,
          }, into);
          break;
        }
        case 'AlternateContent':
          await this.tree(context, at(node, 'Fallback') ?? at(node, 'Choice'), place, into);
          break;
      }
    }
  }

  private frame(xfrm: Node | null, place: Place) {
    const off = at(xfrm, 'off');
    const ext = at(xfrm, 'ext');
    if (!off || !ext) return null;
    const round = (v: number) => Math.round(v * 10) / 10;
    const rot = (num(xfrm, 'rot') ?? 0) / 60_000;
    let w = (num(ext, 'cx') ?? 0) * place.sx;
    let h = (num(ext, 'cy') ?? 0) * place.sy;
    w = Math.max(1, w);
    h = Math.max(1, h);
    return {
      frame: { x: round((num(off, 'x') ?? 0) * place.sx + place.ox), y: round((num(off, 'y') ?? 0) * place.sy + place.oy), w: round(w), h: round(h) },
      ...(rot ? { rotation: Math.round((rot % 360) * 10) / 10 } : {}),
    };
  }

  private fill(props: Node | null, scheme: Scheme): { color: string | null; alpha: number | null } | null {
    for (const node of kids(props)) {
      if (node.localName === 'solidFill') return { color: colorIn(node, scheme), alpha: alphaOf(node) };
      if (node.localName === 'noFill') return { color: null, alpha: null };
      if (node.localName === 'gradFill') {
        this.note('Colour gradient', 'One colour');
        return { color: colorIn(at(node, 'gsLst', 'gs'), scheme), alpha: null };
      }
      if (node.localName === 'pattFill') return { color: colorIn(at(node, 'fgClr'), scheme), alpha: null };
      if (node.localName === 'blipFill') {
        this.note('Shape filled with a picture', 'Left without the picture');
        return { color: null, alpha: null };
      }
    }
    return null;
  }

  private boxStyle(context: Context, node: Node, place: Place): Style {
    const props = at(node, 'spPr');
    const style = at(node, 'style');
    const refFill = at(style, 'fillRef');
    const fill = this.fill(props, context.scheme) ?? (num(refFill, 'idx') ? { color: colorIn(refFill, context.scheme), alpha: null } : null);
    const ln = at(props, 'ln');
    const refLine = at(style, 'lnRef');
    const stroke = this.fill(ln, context.scheme) ?? (num(refLine, 'idx') ? { color: colorIn(refLine, context.scheme), alpha: null } : null);
    const dash = at(ln, 'prstDash')?.getAttribute('val') || 'solid';
    return {
      ...(fill?.color ? { fill: fill.color } : {}),
      ...(fill?.color && fill.alpha !== null && fill.alpha < 1 ? { opacity: fill.alpha } : {}),
      ...(stroke?.color ? { stroke: stroke.color, stroke_width: Math.min(80, Math.max(1, Math.round((num(ln, 'w') ?? 9525) * place.sx * 10) / 10)) } : {}),
      ...(stroke?.color && dash !== 'solid' ? { dash: /dot/i.test(dash) && !/dash/i.test(dash) ? 'dotted' : 'dashed' } : {}),
    };
  }

  private shape(context: Context, node: Node, place: Place, into: DeckObject[]): void {
    const ph = placeholderOf(node);
    const type = ph?.getAttribute('type') || (ph ? 'body' : null);
    if (type === 'sldNum') {
      this.numbered += 1;
      return;
    }
    if (type === 'ftr') {
      const words = all(at(node, 'txBody'), 't').map((t) => t.textContent ?? '').join('').trim();
      if (words) this.footers.set(words, (this.footers.get(words) ?? 0) + 1);
      return;
    }
    if (type === 'dt') return;
    const parents = ph ? [inherited(context.layout, ph), inherited(context.master, ph)].filter((n): n is Node => n !== null) : [];
    const box = [node, ...parents].map((n) => this.frame(at(n, 'spPr', 'xfrm'), place)).find(Boolean);
    const text = this.text(context, at(node, 'txBody'), { node, parents, type, place });
    if (!box) return;
    const geometry = at(node, 'spPr', 'prstGeom')?.getAttribute('prst') || null;
    if (geometry === 'line') return this.line(context, node, place, into);
    const own = this.boxStyle(context, node, place);
    const words = text?.text ?? '';
    if (!words && ph) return; // An empty placeholder is a prompt, not content.
    const custom = at(node, 'spPr', 'custGeom');
    if (custom) this.note('Freeform drawing', 'A rectangle in its place');
    else if (geometry && !SHAPES[geometry]) this.note('Shape with no equal here', 'A rectangle in its place');
    const shape = SHAPES[geometry ?? 'rect'] ?? 'rectangle';
    const drawn = own.fill || own.stroke;
    if (!words && !drawn) return;
    const corner = geometry === 'roundRect' ? Math.round((guide(node) ?? 0.16667) * Math.min(box.frame.w, box.frame.h)) : 0;
    const style = { ...own, ...(corner ? { radius: Math.min(960, corner) } : {}), ...text?.style };
    const role = type === 'title' || type === 'ctrTitle' ? 'title' : undefined;
    const base = { id: newId('e'), ...box, ...(role ? { role } : {}) };
    // A text box can have a fill and an outline; a shape is always filled.
    if (shape === 'rectangle' && (words || !own.fill)) this.add(into, { ...base, type: 'text', props: { text: words }, style });
    else this.add(into, { ...base, role: undefined, type: 'shape', props: { shape, text: words }, style: { ...style, ...(own.fill ? {} : { fill: context.scheme.get('bg1') ?? '#ffffff' }) } });
  }

  private line(context: Context, node: Node, place: Place, into: DeckObject[]): void {
    const xfrm = at(node, 'spPr', 'xfrm');
    const box = this.frame(xfrm, place);
    if (!box) return;
    const { stroke, stroke_width, dash } = this.boxStyle(context, node, place);
    const ln = at(node, 'spPr', 'ln');
    const flipH = xfrm?.getAttribute('flipH') === '1';
    const flipV = xfrm?.getAttribute('flipV') === '1';
    const kind = (name: string) => {
      const type = at(ln, name)?.getAttribute('type') || 'none';
      return type === 'none' ? 'none' : type === 'oval' || type === 'diamond' ? 'dot' : 'arrow';
    };
    // Ours always runs left to right: a line drawn the other way swaps its ends.
    const [start, end] = flipH ? [kind('tailEnd'), kind('headEnd')] : [kind('headEnd'), kind('tailEnd')];
    if (/^(bent|curved)/.test(at(node, 'spPr', 'prstGeom')?.getAttribute('prst') ?? '')) this.note('Bent or curved connector', 'A straight line');
    this.add(into, { id: newId('e'), type: 'line', ...box, props: { flip: flipH !== flipV, start, end }, style: { ...(stroke ? { stroke } : {}), ...(stroke_width ? { stroke_width } : {}), ...(dash ? { dash } : {}) } });
  }

  private async pic(context: Context, node: Node, place: Place, into: DeckObject[]): Promise<void> {
    const media = at(node, 'nvPicPr', 'nvPr');
    if (at(media, 'videoFile') || at(media, 'audioFile') || at(media, 'audioCd')) this.note('Video or sound', 'Its still picture');
    const ph = placeholderOf(node);
    const box = [node, ...(ph ? [inherited(context.layout, ph), inherited(context.master, ph)] : [])].map((n) => this.frame(at(n, 'spPr', 'xfrm'), place)).find(Boolean);
    if (!box) return;
    const src = await this.picture(context.part, relId(at(node, 'blipFill', 'blip'), 'embed'));
    if (!src) return;
    const crop = at(node, 'blipFill', 'srcRect');
    if (crop && ['l', 't', 'r', 'b'].some((side) => Math.abs(num(crop, side) ?? 0) > 1000)) this.note('Cropped picture', 'Whole picture, centred in the same box');
    const alt = at(node, 'nvPicPr', 'cNvPr')?.getAttribute('descr') ?? '';
    this.add(into, { id: newId('e'), type: 'image', ...box, props: { src, alt: alt.slice(0, 1000), fit: 'cover' } });
  }

  private async graphic(context: Context, node: Node, place: Place, into: DeckObject[]): Promise<void> {
    const box = this.frame(at(node, 'xfrm'), place);
    const data = at(node, 'graphic', 'graphicData');
    if (!box || !data) return;
    const table = at(data, 'tbl');
    if (table) {
      const cellStyles: Style[] = [];
      const rows = named(table, 'tr').slice(0, 60).map((tr) =>
        named(tr, 'tc').slice(0, 20).map((tc) => {
          if (num(tc, 'gridSpan') || num(tc, 'rowSpan')) this.note('Merged table cells', 'Separate cells');
          const cell = this.text(context, at(tc, 'txBody'), { node: tc, parents: [], type: null, place });
          if (cell?.text) cellStyles.push(cell.style);
          return (cell?.text ?? '').slice(0, 2000);
        }),
      );
      if (!rows.length || !rows[0]!.length) return;
      const widths = named(at(table, 'tblGrid'), 'gridCol').slice(0, 20).map((col) => num(col, 'w') ?? 1);
      const total = widths.reduce((a, b) => a + b, 0) || 1;
      const size = cellStyles[Math.floor(cellStyles.length / 2)]?.size;
      this.add(into, { id: newId('e'), type: 'table', ...box, props: { rows, header: at(table, 'tblPr')?.getAttribute('firstRow') === '1' || rows.length > 1, column_widths: widths.map((w) => Math.min(100, Math.max(0.1, Math.round((w / total) * 1000) / 10))) }, ...(size ? { style: { size } } : {}) });
      return;
    }
    const chart = at(data, 'chart');
    const rel = chart ? context.part.rels.get(relId(chart, 'id') ?? '') : undefined;
    if (rel) {
      const props = chartProps((await this.pkg.part(rel.target))?.root ?? null);
      if (props) {
        if (props.mixed) this.note('Chart of several kinds at once', 'One kind of chart');
        this.add(into, { id: newId('e'), type: 'chart', ...box, props: props.chart });
        return;
      }
      this.note('Chart of a kind not made here', 'Left out');
      return;
    }
    const uri = data.getAttribute('uri') ?? '';
    this.note(/diagram/.test(uri) ? 'SmartArt' : /ole/.test(uri) ? 'Embedded file' : 'Embedded object', 'Left out');
  }

  /** The words of a text body as slide text, and the look most of them share. */
  private text(context: Context, body: Node | null, from: { node: Node; parents: Node[]; type: string | null; place: Place }): { text: string; style: Style } | null {
    if (!body) return null;
    const { parents, type, place } = from;
    const isTitle = type === 'title' || type === 'ctrTitle';
    const bodies = [body, ...parents.map((n) => at(n, 'txBody'))];
    const styles = [
      ...bodies.map((b) => at(b, 'lstStyle')),
      at(context.master?.root, 'txStyles', isTitle ? 'titleStyle' : type ? 'bodyStyle' : 'otherStyle'),
      at(this.presentation.root, 'defaultTextStyle'),
    ];
    const levels = (level: number) => styles.map((s) => at(s, `lvl${level + 1}pPr`)).filter((n): n is Node => n !== null);
    const refColor = colorIn(at(from.node, 'style', 'fontRef'), context.scheme);
    const autofit = (num(at(body, 'bodyPr', 'normAutofit'), 'fontScale') ?? 100_000) / 100_000;

    interface Look { size: number; bold: boolean; italic: boolean; color: string; mono: boolean }
    const looks = new Map<string, { look: Look; chars: number }>();
    const paras: Array<{ para: Para; looks: Look[]; align: string }> = [];
    for (const p of named(body, 'p')) {
      const pPr = at(p, 'pPr');
      const level = Math.min(8, num(pPr, 'lvl') ?? 0);
      const inheritedProps = levels(level);
      const bulletFrom = [pPr, ...inheritedProps].find((n) => kids(n).some((k) => /^bu(None|Char|AutoNum|Blip)$/.test(k.localName ?? '')));
      const bullet = kids(bulletFrom).find((k) => /^bu(None|Char|AutoNum|Blip)$/.test(k.localName ?? ''))?.localName;
      const align = [pPr, ...inheritedProps].map((n) => n?.getAttribute('algn')).find(Boolean) ?? 'l';
      const runs: Run[] = [];
      const own: Look[] = [];
      let line = { runs, own };
      const lines = [line];
      for (const r of kids(p)) {
        if (r.localName === 'br') {
          line = { runs: [], own: [] };
          lines.push(line);
          continue;
        }
        if (r.localName !== 'r' && r.localName !== 'fld') continue;
        const words = (at(r, 't')?.textContent ?? '').replace(/[\v\n\r]+/g, ' ');
        if (!words) continue;
        const rPr = at(r, 'rPr');
        const chain = [rPr, ...inheritedProps.map((n) => at(n, 'defRPr'))];
        const pick = (name: string) => chain.map((n) => n?.getAttribute(name)).find((v) => v !== undefined && v !== null && v !== '');
        const color = chain.map((n) => colorIn(at(n, 'solidFill'), context.scheme)).slice(0, 1).find(Boolean) ?? refColor ?? chain.map((n) => colorIn(at(n, 'solidFill'), context.scheme)).find(Boolean) ?? context.scheme.get('tx1') ?? '#000000';
        const face = chain.map((n) => at(n, 'latin')?.getAttribute('typeface')).find(Boolean) ?? '';
        const look: Look = {
          size: Math.round((Number(pick('sz') ?? 1800) / 100) * 12_700 * place.sy * autofit),
          bold: pick('b') === '1' || pick('b') === 'true',
          italic: pick('i') === '1' || pick('i') === 'true',
          color,
          mono: /mono|courier|consolas|menlo/i.test(face),
        };
        const key = JSON.stringify(look);
        const seen = looks.get(key) ?? { look, chars: 0 };
        seen.chars += words.length;
        looks.set(key, seen);
        const link = at(rPr, 'hlinkClick');
        const target = link ? context.part.rels.get(relId(link, 'id') ?? '') : undefined;
        line.runs.push({
          text: words,
          ...(rPr?.getAttribute('u') && rPr.getAttribute('u') !== 'none' && !target ? { underline: true } : {}),
          ...(rPr?.getAttribute('strike') && rPr.getAttribute('strike') !== 'noStrike' ? { strike: true } : {}),
          ...(target?.external ? { href: target.target } : {}),
        });
        line.own.push(look);
      }
      if (all(p, 'oMath').length) this.note('Equation', 'Left out');
      lines.forEach((one, i) => {
        const listed = bullet && bullet !== 'buNone' && one.runs.length > 0 && i === 0;
        paras.push({ para: { kind: listed ? (bullet === 'buAutoNum' ? 'number' : 'bullet') : 'p', level: listed ? Math.min(level, 4) : 0, ...(listed && bullet === 'buAutoNum' ? { number: 1 } : {}), runs: one.runs }, looks: one.own, align });
      });
    }
    let counter = 0;
    for (const { para } of paras) {
      counter = para.kind === 'number' ? counter + 1 : 0;
      if (para.kind === 'number') para.number = counter;
    }
    const main = [...looks.values()].sort((a, b) => b.chars - a.chars)[0]?.look;
    if (!main) return { text: '', style: {} };
    if ([...looks.values()].some(({ look }) => Math.abs(look.size - main.size) > 2)) this.note('Text box with several sizes', 'One size, the most used');
    for (const { para, looks: each } of paras) {
      para.runs.forEach((run, i) => {
        const look = each[i]!;
        if (look.bold && !main.bold) run.bold = true;
        if (look.italic && !main.italic) run.italic = true;
        if (look.mono && !main.mono) run.code = true;
        if (look.color !== main.color && !run.href) run.color = look.color;
      });
    }
    const bodyPr = bodies.map((b) => at(b, 'bodyPr'));
    const anchor = bodyPr.map((b) => b?.getAttribute('anchor')).find(Boolean) ?? 't';
    const inset = bodyPr.map((b) => num(b, 'lIns')).find((v) => v !== null) ?? 91_440;
    const aligned = paras.find(({ para }) => para.runs.length)?.align ?? 'l';
    return {
      text: textOf(paras.map(({ para }) => para)).replace(/^\n+|\n+$/g, '').slice(0, LIMITS.text),
      style: {
        size: Math.min(500, Math.max(8, main.size)),
        color: main.color,
        weight: main.bold ? 'bold' : 'regular',
        ...(main.italic ? { italic: true } : {}),
        ...(main.mono ? { font: 'mono' as const } : isTitle ? { font: 'heading' as const } : {}),
        align: aligned === 'ctr' ? 'center' : aligned === 'r' ? 'right' : 'left',
        valign: anchor === 'ctr' ? 'middle' : anchor === 'b' ? 'bottom' : 'top',
        padding: Math.min(400, Math.round(inset * place.sx)),
        line_height: 1.2,
      },
    };
  }
}

function relId(node: Node | null, name: string): string | null {
  return node?.getAttribute(`r:${name}`) || node?.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', name) || null;
}

function placeholderOf(node: Node): Node | null {
  const holder = kids(node).find((k) => /^nv.*Pr$/.test(k.localName ?? ''));
  return at(holder, 'nvPr', 'ph');
}

/** The placeholder a slide's own one takes its place and look from. */
function inherited(part: Part | null, ph: Node): Node | null {
  const kind = (node: Node) => {
    const type = node.getAttribute('type') || 'body';
    return type === 'ctrTitle' ? 'title' : type === 'subTitle' || type === 'obj' ? 'body' : type;
  };
  const shapes = kids(at(part?.root, 'cSld', 'spTree')).filter((k) => placeholderOf(k));
  const idx = ph.getAttribute('idx');
  return (idx ? shapes.find((s) => placeholderOf(s)!.getAttribute('idx') === idx) : undefined) ?? shapes.find((s) => kind(placeholderOf(s)!) === kind(ph)) ?? null;
}

/** A rounded rectangle's corner, as a share of its shorter side. */
function guide(node: Node): number | null {
  const formula = at(node, 'spPr', 'prstGeom', 'avLst', 'gd')?.getAttribute('fmla') ?? '';
  const value = /^val (\d+)$/.exec(formula)?.[1];
  return value ? Math.min(0.5, Number(value) / 100_000) : null;
}

function chartProps(root: Node | null): { chart: Record<string, unknown>; mixed: boolean } | null {
  const area = at(root, 'chart', 'plotArea');
  const plots = kids(area).filter((k) => /Chart$/.test(k.localName ?? ''));
  const kinds: Record<string, string> = { barChart: 'bar', bar3DChart: 'bar', lineChart: 'line', line3DChart: 'line', areaChart: 'area', area3DChart: 'area', pieChart: 'donut', pie3DChart: 'donut', doughnutChart: 'donut' };
  const first = plots.find((p) => kinds[p.localName!]);
  if (!first) return null;
  const points = (holder: Node | null): Map<number, string> => new Map(all(holder, 'pt').map((p) => [num(p, 'idx') ?? 0, at(p, 'v')?.textContent ?? '']));
  const usable = plots.filter((p) => kinds[p.localName!]).flatMap((p) => named(p, 'ser')).slice(0, 6);
  let categories: string[] = [];
  const read = usable.map((ser, i) => {
    const names = points(at(ser, 'cat'));
    const values = points(at(ser, 'val'));
    const length = Math.min(60, Math.max(0, ...[...names.keys(), ...values.keys()].map((k) => k + 1)));
    if (length > categories.length) categories = Array.from({ length }, (_, k) => (names.get(k) ?? String(k + 1)).slice(0, 120));
    return { name: ([...points(at(ser, 'tx')).values()][0] ?? `Series ${i + 1}`).slice(0, 120), values };
  });
  if (!categories.length) return null;
  const grouping = at(first, 'grouping')?.getAttribute('val') ?? '';
  const kind = kinds[first.localName!]!;
  return {
    mixed: new Set(plots.map((p) => p.localName)).size > 1,
    chart: {
      kind,
      categories,
      series: read.map((s) => ({ name: s.name, values: categories.map((_, k) => { const v = s.values.get(k); const n = v === undefined || v === '' ? NaN : Number(v); return Number.isFinite(n) ? n : null; }) })),
      stacked: /stacked/i.test(grouping),
      horizontal: kind === 'bar' && at(first, 'barDir')?.getAttribute('val') === 'bar',
      show_values: all(first, 'showVal').some((n) => n.getAttribute('val') === '1'),
    },
  };
}

function fontKey(name: string): FontKey {
  if (/mono|courier|consolas/i.test(name)) return 'mono';
  if (/rockwell|slab/i.test(name)) return 'slab';
  if (/narrow|condensed|impact/i.test(name)) return 'condensed';
  if (/trebuchet|verdana|segoe|rounded/i.test(name)) return 'soft';
  if (/calibri|gill|carlito|aptos|lato|open sans/i.test(name)) return 'humanist';
  if (/georgia|times|garamond|cambria|palatino|serif|merriweather|playfair|book/i.test(name) && !/sans/i.test(name)) return 'serif';
  return 'sans';
}

function themeFrom({ scheme, fonts }: Context): Deck['theme'] {
  const background = scheme.get('bg1') ?? '#ffffff';
  const text = scheme.get('tx1') ?? '#121419';
  const accent = readableOn(scheme.get('accent1') ?? '#3141f5', background);
  const chart = [1, 2, 3, 4, 5, 6].flatMap((i) => scheme.get(`accent${i}`) ?? []);
  const muted = readableOn(mix(text, background, 0.4), background);
  return {
    preset: 'studio',
    colors: {
      background, text, muted, accent,
      accent2: readableOn(scheme.get('accent2') ?? accent, background),
      on_accent: contrast('#ffffff', accent) >= 4.5 ? '#ffffff' : '#111111',
      surface: mix(background, text, 0.06),
      line: mix(background, text, 0.18),
      cover_background: background, cover_text: text, cover_muted: muted, cover_accent: accent,
    },
    ...(chart.length ? { chart } : {}),
    heading_font: fontKey(fonts.heading),
    body_font: fontKey(fonts.body),
  };
}
