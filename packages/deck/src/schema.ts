/**
 * What a deck is made of. Positions are in slide units: every slide is
 * 1920 × 1080, whatever size it is shown at.
 */

import { z } from 'zod';
import { ID_PATTERNS } from './ids.js';

export const SLIDE_W = 1920;
export const SLIDE_H = 1080;
export const DECK_VERSION = 1;

export const LIMITS = { slides: 300, elements: 200, suggestions: 200, text: 20_000, notes: 20_000 } as const;

export const SlideId = z.string().regex(ID_PATTERNS.s, 'must be a slide id such as "s:intro"');
export const ElementId = z.string().regex(ID_PATTERNS.e, 'must be an element id such as "e:chart1"');

// --- colour ---------------------------------------------------------------

export const COLOR_TOKENS = [
  'background',
  'surface',
  'text',
  'muted',
  'accent',
  'accent2',
  'on_accent',
  'line',
  'chart1',
  'chart2',
  'chart3',
  'chart4',
  'chart5',
  'chart6',
] as const;
export type ColorToken = (typeof COLOR_TOKENS)[number];

const HEX = /^#[0-9a-fA-F]{6}$/;
export const Color = z
  .string()
  .refine((v) => HEX.test(v) || (COLOR_TOKENS as readonly string[]).includes(v), {
    message: `must be a theme colour (${COLOR_TOKENS.join(', ')}) or a hex colour such as "#1a73e8"`,
  })
  .describe(`A theme colour (${COLOR_TOKENS.join(', ')}), which follows the theme, or #rrggbb.`);
export const HexColor = z.string().regex(HEX, 'must be a hex colour such as "#1a73e8"');

// --- images ---------------------------------------------------------------

/** A file stored on this server: exactly /api/assets/<id>, nothing after it. */
const STORED_ASSET = /^\/api\/assets\/[\w-]{4,64}$/;
export function isAssetSrc(src: unknown): src is string {
  return typeof src === 'string' && STORED_ASSET.test(src);
}
export const ImageSrc = z
  .string()
  .regex(STORED_ASSET, 'must be an uploaded file ("/api/assets/…"); images at other addresses are not shown. Upload it first (add_deck_image)');

/** Links in text: web, mail and phone only. */
export function isSafeHref(href: string): boolean {
  return /^(https?:\/\/|mailto:|tel:)[^\s"'<>]+$/i.test(href.trim());
}

// --- theme ----------------------------------------------------------------

export const FONT_KEYS = ['sans', 'humanist', 'soft', 'condensed', 'serif', 'slab', 'mono'] as const;
export type FontKey = (typeof FONT_KEYS)[number];

export const THEME_COLOR_KEYS = [
  'background',
  'surface',
  'text',
  'muted',
  'accent',
  'accent2',
  'on_accent',
  'line',
  'cover_background',
  'cover_text',
  'cover_muted',
  'cover_accent',
] as const;
export type ThemeColorKey = (typeof THEME_COLOR_KEYS)[number];

export const PRESET_NAMES = ['studio', 'ledger', 'midnight', 'signal', 'harbor', 'plum', 'graphite', 'mono'] as const;
export type PresetName = (typeof PRESET_NAMES)[number];

export const Theme = z.strictObject({
  preset: z.enum(PRESET_NAMES).default('studio'),
  /** Colours that differ from the preset. */
  colors: z.partialRecord(z.enum(THEME_COLOR_KEYS), HexColor).optional(),
  chart: z.array(HexColor).min(1).max(6).optional(),
  heading_font: z.enum(FONT_KEYS).optional(),
  body_font: z.enum(FONT_KEYS).optional(),
  logo: ImageSrc.optional(),
});
export type Theme = z.infer<typeof Theme>;

// --- elements ---------------------------------------------------------------

export const Frame = z.strictObject({
  x: z.number().min(-3840).max(3840),
  y: z.number().min(-2160).max(2160),
  w: z.number().min(0).max(3840),
  h: z.number().min(0).max(2160),
});
export type Frame = z.infer<typeof Frame>;

export const Style = z.strictObject({
  size: z.number().min(8).max(500).optional().describe('Text size in slide units; 2 units are 1 point in PowerPoint.'),
  color: Color.optional(),
  font: z.enum(['heading', 'body', 'mono']).optional(),
  weight: z.enum(['regular', 'medium', 'bold']).optional(),
  italic: z.boolean().optional(),
  align: z.enum(['left', 'center', 'right']).optional(),
  valign: z.enum(['top', 'middle', 'bottom']).optional(),
  line_height: z.number().min(0.8).max(3).optional(),
  fit: z.enum(['shrink', 'none']).optional().describe('"shrink" (default) makes text smaller until it fits its box.'),
  padding: z.number().min(0).max(400).optional(),
  fill: Color.optional(),
  stroke: Color.optional(),
  stroke_width: z.number().min(0).max(80).optional(),
  dash: z.enum(['solid', 'dashed', 'dotted']).optional(),
  radius: z.number().min(0).max(960).optional(),
  opacity: z.number().min(0).max(1).optional(),
});
export type Style = z.infer<typeof Style>;

export const SHAPES = ['rectangle', 'ellipse', 'triangle', 'diamond', 'arrow', 'chevron', 'hexagon', 'star', 'speech'] as const;
export type ShapeName = (typeof SHAPES)[number];

const Text = z.string().max(LIMITS.text);
const Cell = z.string().max(2_000);

export const ValueFormat = z.strictObject({
  prefix: z.string().max(8).optional(),
  suffix: z.string().max(12).optional(),
  decimals: z.number().int().min(0).max(6).optional(),
  compact: z.boolean().optional().describe('1200 as 1.2K.'),
});
export type ValueFormat = z.infer<typeof ValueFormat>;

export const PROPS = {
  text: z.strictObject({
    text: Text.default('').describe('Slide Markdown: **bold**, *italic*, ~~strike~~, `code`, <u>underline</u>, [link](https://…), [words]{accent}, "- " bullets (indent by 2 spaces), "1. " numbers. Each line is a paragraph.'),
  }),
  shape: z.strictObject({ shape: z.enum(SHAPES).default('rectangle'), text: Text.default('') }),
  line: z.strictObject({
    flip: z.boolean().default(false).describe('Runs bottom-left to top-right instead of top-left to bottom-right.'),
    start: z.enum(['none', 'arrow', 'dot']).default('none'),
    end: z.enum(['none', 'arrow', 'dot']).default('none'),
  }),
  image: z.strictObject({
    src: ImageSrc.nullable().default(null).describe('From add_deck_image. null shows an empty picture box in the editor only.'),
    alt: z.string().max(1_000).default(''),
    fit: z.enum(['cover', 'contain']).default('cover'),
  }),
  table: z.strictObject({
    rows: z.array(z.array(Cell).min(1).max(20)).min(1).max(60).describe('Cells as slide Markdown, row by row.'),
    header: z.boolean().default(true).describe('The first row is a header.'),
    column_widths: z.array(z.number().min(0.1).max(100)).max(20).optional().describe('Relative widths.'),
    align: z.array(z.enum(['left', 'center', 'right'])).max(20).optional().describe('Per column.'),
  }),
  chart: z.strictObject({
    kind: z.enum(['bar', 'line', 'area', 'donut']),
    categories: z.array(z.string().max(120)).min(1).max(60),
    series: z
      .array(z.strictObject({ name: z.string().max(120), values: z.array(z.number().nullable()).min(1).max(60) }))
      .min(1)
      .max(6)
      .describe('One value per category. A donut uses the first series.'),
    stacked: z.boolean().default(false),
    horizontal: z.boolean().default(false).describe('Bars only. Use it for long category names.'),
    legend: z.boolean().optional().describe('Default: shown when there is more than one series, or for a donut.'),
    show_values: z.boolean().default(false),
    format: ValueFormat.optional(),
  }),
  stat: z.strictObject({
    value: z.string().min(1).max(60),
    label: z.string().max(200).default(''),
    delta: z.string().max(60).optional().describe('Such as "+12% on last quarter".'),
    trend: z.enum(['good', 'bad', 'flat']).optional().describe('Colours the delta.'),
  }),
  code: z.strictObject({ code: Text, language: z.string().max(40).optional() }),
} as const;

export type ElementType = keyof typeof PROPS;
export const ELEMENT_TYPES = Object.keys(PROPS) as ElementType[];
export type PropsOf<T extends ElementType> = z.output<(typeof PROPS)[T]>;

export const ROLES = [
  'kicker',
  'title',
  'subtitle',
  'heading_1',
  'heading_2',
  'body',
  'body_2',
  'body_3',
  'number',
  'quote',
  'attribution',
  'image',
  'visual',
  'caption',
] as const;
export type Role = (typeof ROLES)[number];

const common = {
  id: ElementId,
  role: z.enum(ROLES).optional(),
  frame: Frame,
  rotation: z.number().min(-360).max(360).optional(),
  style: Style.optional(),
};

export const Element = z.discriminatedUnion(
  'type',
  ELEMENT_TYPES.map((type) => z.strictObject({ ...common, type: z.literal(type), props: PROPS[type] })) as never,
) as unknown as z.ZodType<Element>;

export type ElementOf<T extends ElementType> = {
  id: string;
  type: T;
  role?: Role | undefined;
  frame: Frame;
  rotation?: number | undefined;
  props: PropsOf<T>;
  style?: Style | undefined;
};
export type Element = { [T in ElementType]: ElementOf<T> }[ElementType];

// --- slides and the deck -----------------------------------------------------

export const LAYOUT_NAMES = [
  'title',
  'section',
  'title_content',
  'two_column',
  'three_column',
  'comparison',
  'big_number',
  'image_right',
  'visual',
  'quote',
  'closing',
  'blank',
] as const;
export type LayoutName = (typeof LAYOUT_NAMES)[number];

export const Background = z.strictObject({
  color: Color.optional(),
  image: ImageSrc.optional(),
  /** Darkens (above 0) the image so text over it can be read. */
  dim: z.number().min(0).max(1).optional(),
});
export type Background = z.infer<typeof Background>;

const slideFields = {
  id: SlideId,
  layout: z.enum(LAYOUT_NAMES).default('blank'),
  background: Background.optional(),
  notes: z.string().max(LIMITS.notes).default(''),
  hidden: z.boolean().optional(),
};
/** A slide's own fields, as its Y.Map holds them; its elements are stored beside it. */
export const SlideFields = z.strictObject(slideFields);
export const Slide = z.strictObject({ ...slideFields, elements: z.array(Element).max(LIMITS.elements).default([]) });
export interface Slide extends z.infer<typeof SlideFields> {
  /** Back to front. */
  elements: Element[];
}

export const Meta = z.strictObject({
  description: z.string().max(5_000).default(''),
  tags: z.array(z.string().min(1).max(60)).max(30).default([]),
});
export type Meta = z.infer<typeof Meta>;

export const Settings = z.strictObject({
  slide_numbers: z.boolean().default(false),
  footer: z.string().max(200).default(''),
  transition: z.enum(['none', 'fade', 'slide']).default('none'),
});
export type Settings = z.infer<typeof Settings>;

export const OpAuthor = z.strictObject({
  id: z.string().min(1).max(200),
  kind: z.enum(['user', 'ai', 'agent']),
  name: z.string().max(200),
});
export type OpAuthor = z.infer<typeof OpAuthor>;

/**
 * A batch sent in suggest mode: checked, then held for a person to accept or
 * reject whole. Every id it creates is fixed in advance, so accepting makes
 * exactly what was previewed.
 */
export const Suggestion = z.strictObject({
  id: z.string().regex(ID_PATTERNS.sg),
  author: OpAuthor,
  created_at: z.string(),
  thread_id: z.string().max(200).optional(),
  ops: z.array(z.unknown()),
  summary: z.array(z.string()),
  /** Slides it changes, so the editor can mark them. */
  slides: z.array(z.string()),
});
export type Suggestion = z.infer<typeof Suggestion>;

const DeckSchema = z.strictObject({
  schema_version: z.literal(DECK_VERSION).default(DECK_VERSION),
  title: z.string().min(1).max(300),
  meta: Meta.default({ description: '', tags: [] }),
  theme: Theme.default({ preset: 'studio' }),
  settings: Settings.default({ slide_numbers: false, footer: '', transition: 'none' }),
  slides: z.array(Slide).max(LIMITS.slides).default([]),
  suggestions: z.array(Suggestion).max(LIMITS.suggestions).default([]),
});

export interface Deck {
  schema_version: 1;
  title: string;
  meta: Meta;
  theme: Theme;
  settings: Settings;
  slides: Slide[];
  suggestions: Suggestion[];
}

/** Parses a deck and fills defaults; throws a ZodError when it is not one. */
export function parseDeck(input: unknown): Deck {
  return DeckSchema.parse(input) as Deck;
}
export function safeParseDeck(input: unknown) {
  return DeckSchema.safeParse(input);
}
export function emptyDeck(title: string): Deck {
  return parseDeck({ title });
}

/** The prop that holds an element's words, for set_text and in-place editing. */
export const TEXT_PROP: Partial<Record<ElementType, string>> = { text: 'text', shape: 'text', code: 'code', stat: 'value' };

/** An element's own words, as slide Markdown; empty for types without any. */
export function textOfElement(el: Element): string {
  const prop = TEXT_PROP[el.type];
  return prop ? String((el.props as Record<string, unknown>)[prop] ?? '') : '';
}

/** The slide's title: its title element's words, else its first words. */
export function slideTitle(slide: Slide): string {
  const wordsOf = (el: Element): string => plainWords(textOfElement(el));
  const titled = slide.elements.find((el) => el.role === 'title' && wordsOf(el)) ?? slide.elements.find((el) => el.role && wordsOf(el));
  return titled ? wordsOf(titled).slice(0, 200) : (slide.elements.map(wordsOf).find(Boolean)?.slice(0, 200) ?? '');
}

/** Slide Markdown as one line of plain words. */
export function plainWords(text: string): string {
  return text
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]*)\]\{[^}]*\}/g, '$1')
    .replace(/<\/?u>/g, '')
    .replace(/(^|\n)\s*(?:[-+*]|\d+\.)\s+/g, '$1')
    .replace(/\\([\\*_`[\]~<.+-])|\*+|~~|`/g, (_m, kept: string | undefined) => kept ?? '')
    .replace(/\s+/g, ' ')
    .trim();
}
