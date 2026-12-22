/**
 * Themes, and how a colour name becomes a colour on a given slide.
 *
 * Title, section and closing slides ("cover" slides) use the theme's cover
 * colours, so the same names (text, accent…) stay readable on both.
 */

import {
  PRESET_NAMES,
  type ColorToken,
  type Deck,
  type FontKey,
  type LayoutName,
  type PresetName,
  type Slide,
  type Theme,
  type ThemeColorKey,
} from './schema.js';

export interface ResolvedTheme {
  colors: Record<ThemeColorKey, string>;
  chart: string[];
  heading: FontKey;
  body: FontKey;
}

interface Preset extends ResolvedTheme {
  label: string;
}

/** Only fonts people's machines already have: nothing is downloaded, and PowerPoint has them too. */
export const FONTS: Record<FontKey, { label: string; css: string; office: string; width: number }> = {
  sans: { label: 'Sans', css: "'Helvetica Neue', Helvetica, Arial, sans-serif", office: 'Arial', width: 1 },
  humanist: { label: 'Humanist', css: "'Gill Sans', 'Gill Sans MT', Calibri, 'Trebuchet MS', sans-serif", office: 'Calibri', width: 0.96 },
  soft: { label: 'Soft', css: "'Trebuchet MS', 'Segoe UI', sans-serif", office: 'Trebuchet MS', width: 1.03 },
  condensed: { label: 'Condensed', css: "'Avenir Next Condensed', 'Arial Narrow', 'Roboto Condensed', sans-serif", office: 'Arial Narrow', width: 0.86 },
  serif: { label: 'Serif', css: "'Iowan Old Style', Palatino, 'Palatino Linotype', Georgia, serif", office: 'Georgia', width: 1.02 },
  slab: { label: 'Slab', css: "Rockwell, 'Roboto Slab', 'Bookman Old Style', Georgia, serif", office: 'Rockwell', width: 1.08 },
  mono: { label: 'Mono', css: "ui-monospace, 'SF Mono', Menlo, Consolas, monospace", office: 'Consolas', width: 1 },
};

/** Chart colours keep their order: neighbours stay apart for colour-blind readers too. */
export const PRESETS: Record<PresetName, Preset> = {
  studio: {
    label: 'Studio',
    colors: {
      background: '#ffffff', surface: '#f1f3f8', text: '#121419', muted: '#565f6e', accent: '#3141f5', accent2: '#0a7a6f', on_accent: '#ffffff', line: '#d9dee7',
      cover_background: '#3141f5', cover_text: '#ffffff', cover_muted: '#d5d9ff', cover_accent: '#ffffff',
    },
    chart: ['#3141f5', '#f2a600', '#ee7fac', '#008a17', '#a24bc4', '#c2571a'],
    heading: 'sans', body: 'sans',
  },
  ledger: {
    label: 'Ledger',
    colors: {
      background: '#f8faf7', surface: '#e9efe8', text: '#15231c', muted: '#51635a', accent: '#0b6e4f', accent2: '#945c0d', on_accent: '#ffffff', line: '#cfdad1',
      cover_background: '#0f2f24', cover_text: '#f3f8f4', cover_muted: '#a9c4b6', cover_accent: '#7fd1ae',
    },
    chart: ['#0a7d57', '#257de0', '#f2a600', '#ee7fac', '#a24bc4', '#c2571a'],
    heading: 'serif', body: 'sans',
  },
  midnight: {
    label: 'Midnight',
    colors: {
      background: '#0d1220', surface: '#1a2236', text: '#eef1f8', muted: '#a3aec4', accent: '#7aaeff', accent2: '#5fd6c3', on_accent: '#0d1220', line: '#2c3750',
      cover_background: '#0d1220', cover_text: '#ffffff', cover_muted: '#a3aec4', cover_accent: '#7aaeff',
    },
    chart: ['#4f8df5', '#d28e05', '#1fa3b8', '#0aac23', '#b06ad8', '#eb6263'],
    heading: 'sans', body: 'sans',
  },
  signal: {
    label: 'Signal',
    colors: {
      background: '#ffffff', surface: '#f3f3f3', text: '#111111', muted: '#5b5b5b', accent: '#d3221b', accent2: '#111111', on_accent: '#ffffff', line: '#d8d8d8',
      cover_background: '#d3221b', cover_text: '#ffffff', cover_muted: '#ffeceb', cover_accent: '#ffffff',
    },
    chart: ['#d3221b', '#f2a600', '#ee7fac', '#a24bc4', '#008a17', '#0a7fb0'],
    heading: 'condensed', body: 'sans',
  },
  harbor: {
    label: 'Harbor',
    colors: {
      background: '#ffffff', surface: '#eaf2f6', text: '#0c2340', muted: '#4d6178', accent: '#00718f', accent2: '#b8431a', on_accent: '#ffffff', line: '#cddae3',
      cover_background: '#0c2340', cover_text: '#ffffff', cover_muted: '#a8bfd4', cover_accent: '#5cc6de',
    },
    chart: ['#0083a8', '#f2a600', '#ee7fac', '#008a17', '#a24bc4', '#c2571a'],
    heading: 'humanist', body: 'humanist',
  },
  plum: {
    label: 'Plum',
    colors: {
      background: '#ffffff', surface: '#f6eff7', text: '#26142e', muted: '#6a5672', accent: '#8a2a8c', accent2: '#b04c14', on_accent: '#ffffff', line: '#e2d5e5',
      cover_background: '#31153a', cover_text: '#ffffff', cover_muted: '#cdb4d4', cover_accent: '#f0a6e4',
    },
    chart: ['#96309a', '#f2a600', '#257de0', '#008a17', '#ee7fac', '#c2571a'],
    heading: 'soft', body: 'sans',
  },
  graphite: {
    label: 'Graphite',
    colors: {
      background: '#1b1d21', surface: '#292c32', text: '#f4f4f2', muted: '#b0b3b8', accent: '#f5b83d', accent2: '#79c7b0', on_accent: '#1b1d21', line: '#3c4048',
      cover_background: '#f5b83d', cover_text: '#1b1d21', cover_muted: '#4d3d14', cover_accent: '#1b1d21',
    },
    chart: ['#c98a10', '#338ced', '#eb6263', '#b06ad8', '#0aac23', '#1fa3b8'],
    heading: 'slab', body: 'sans',
  },
  mono: {
    label: 'Mono',
    colors: {
      background: '#ffffff', surface: '#f2f2f2', text: '#141414', muted: '#5f5f5f', accent: '#141414', accent2: '#0057d9', on_accent: '#ffffff', line: '#d4d4d4',
      cover_background: '#141414', cover_text: '#ffffff', cover_muted: '#b8b8b8', cover_accent: '#ffffff',
    },
    chart: ['#0057d9', '#f2a600', '#ee7fac', '#008a17', '#a24bc4', '#c2571a'],
    heading: 'mono', body: 'sans',
  },
};
export { PRESET_NAMES };

export function resolveTheme(theme: Theme): ResolvedTheme {
  const preset = PRESETS[theme.preset];
  return {
    colors: { ...preset.colors, ...theme.colors } as Record<ThemeColorKey, string>,
    chart: theme.chart ?? (theme.colors?.accent ? [theme.colors.accent, ...preset.chart.slice(1)] : preset.chart),
    heading: theme.heading_font ?? preset.heading,
    body: theme.body_font ?? preset.body,
  };
}

const COVER_LAYOUTS: ReadonlySet<LayoutName> = new Set(['title', 'section', 'closing']);

/** The colours of one slide: every name, resolved. */
export interface Palette extends Record<ColorToken, string> {
  good: string;
  bad: string;
  dark: boolean;
}

export function paletteOf(deck: Pick<Deck, 'theme'>, slide: Pick<Slide, 'layout' | 'background'>): Palette {
  const theme = resolveTheme(deck.theme);
  const c = theme.colors;
  const cover = COVER_LAYOUTS.has(slide.layout);
  const base: Record<ColorToken, string> = {
    background: cover ? c.cover_background : c.background,
    surface: cover ? mix(c.cover_background, c.cover_text, 0.12) : c.surface,
    text: cover ? c.cover_text : c.text,
    muted: cover ? c.cover_muted : c.muted,
    accent: cover ? c.cover_accent : c.accent,
    accent2: c.accent2,
    on_accent: cover ? c.cover_background : c.on_accent,
    line: cover ? mix(c.cover_background, c.cover_text, 0.3) : c.line,
    chart1: '', chart2: '', chart3: '', chart4: '', chart5: '', chart6: '',
  };
  for (let i = 0; i < 6; i += 1) base[`chart${i + 1}` as ColorToken] = theme.chart[i % theme.chart.length]!;
  const own = slide.background?.color;
  const backdrop = own ? (own.startsWith('#') ? own : base[own as ColorToken]) : base.background;
  const dark = luminance(backdrop) < 0.25;
  return { ...base, good: dark ? '#6fdc9c' : '#177a43', bad: dark ? '#ff9a90' : '#c02a1f', dark };
}

export function colorOf(value: string | undefined, palette: Palette, fallback: string): string {
  if (!value) return fallback;
  return value.startsWith('#') ? value : (palette[value as ColorToken] ?? fallback);
}

// --- colour maths ---------------------------------------------------------------

function rgb(hex: string): [number, number, number] {
  return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as [number, number, number];
}

/** WCAG relative luminance, 0 to 1. */
export function luminance(hex: string): number {
  const [r, g, b] = rgb(hex).map((v) => {
    const s = v / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG contrast ratio, 1 to 21. */
export function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

export function mix(a: string, b: string, amount: number): string {
  const x = rgb(a);
  const y = rgb(b);
  return `#${x.map((v, i) => Math.round(v + (y[i]! - v) * amount).toString(16).padStart(2, '0')).join('')}`;
}

/** The colour, moved toward black or white only as far as it takes to read on the backdrop. */
export function readableOn(color: string, backdrop: string, ratio = 4.5): string {
  const toward = luminance(backdrop) > 0.18 ? '#000000' : '#ffffff';
  for (let amount = 0; amount < 1; amount += 0.05) {
    const candidate = mix(color, toward, amount);
    if (contrast(candidate, backdrop) >= ratio) return candidate;
  }
  return toward;
}

/** A theme change that puts one brand colour (and a font) on a deck, keeping every pairing readable. */
export function brandTheme(color: string, font: FontKey, theme: Theme): Pick<Theme, 'colors' | 'heading_font' | 'body_font'> {
  const { background } = PRESETS[theme.preset].colors;
  const accent = readableOn(color, background);
  const ink = contrast('#ffffff', color) >= 4.5 ? '#ffffff' : '#111111';
  return {
    colors: {
      accent,
      on_accent: contrast('#ffffff', accent) >= 4.5 ? '#ffffff' : '#111111',
      cover_background: color,
      cover_text: ink,
      cover_muted: readableOn(mix(color, ink, 0.75), color),
      cover_accent: ink,
    },
    heading_font: font,
    body_font: font === 'mono' ? 'sans' : font,
  };
}
