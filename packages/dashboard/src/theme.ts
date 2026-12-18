/**
 * Theme tokens and how a renderer turns them into CSS. Plain TypeScript with
 * no Zod, so the engine entry (and the viewer) can use it; the Zod schema for
 * a `ThemeOverride` lives in schema.ts.
 */

import type { ThemeOverride } from './schema.js';

export const FONT_FAMILIES = ['system', 'inter', 'serif', 'mono', 'rounded'] as const;

/** #rgb, #rrggbb or #rrggbbaa. */
export const HEX_COLOR = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;

export interface ThemeTokens {
  mode: 'light' | 'dark' | 'auto';
  colors: {
    surface: string;
    text: string;
    muted: string;
    border: string;
    accent: string;
    positive: string;
    negative: string;
    warning: string;
    palette: string[];
  };
  font_family: (typeof FONT_FAMILIES)[number];
  scale: 'sm' | 'md' | 'lg';
  radius: 'none' | 'sm' | 'md' | 'lg';
  density: 'compact' | 'comfortable' | 'spacious';
  chart_style: 'flat' | 'soft' | 'outlined';
}

/** The product's own look (Outline-style: blue-grey, the app's indigo accent). */
export const DEFAULT_THEME: ThemeTokens = {
  mode: 'light',
  colors: {
    surface: '#ffffff',
    text: '#1f2937',
    muted: '#64748b',
    border: '#e2e8f0',
    accent: '#3141f5',
    positive: '#059669',
    negative: '#dc2626',
    warning: '#d97706',
    palette: ['#3141f5', '#0ea5e9', '#14b8a6', '#f59e0b', '#ec4899', '#8b5cf6', '#64748b', '#22c55e', '#ef4444', '#06b6d4', '#a855f7', '#eab308'],
  },
  font_family: 'system',
  scale: 'md',
  radius: 'md',
  density: 'comfortable',
  chart_style: 'soft',
};

/**
 * The tokens in force: the product default, then the workspace's (a host's
 * brand), then the dashboard's own overrides.
 */
export function resolveTheme(...layers: Array<ThemeOverride | null | undefined>): ThemeTokens {
  const out: ThemeTokens = { ...DEFAULT_THEME, colors: { ...DEFAULT_THEME.colors, palette: [...DEFAULT_THEME.colors.palette] } };
  for (const layer of layers) {
    if (!layer) continue;
    const { colors, ...rest } = layer;
    for (const [k, v] of Object.entries(rest)) if (v !== undefined) (out as unknown as Record<string, unknown>)[k] = v;
    if (colors) for (const [k, v] of Object.entries(colors)) if (v !== undefined) (out.colors as Record<string, unknown>)[k] = v;
  }
  return out;
}

const RADIUS_PX = { none: '0px', sm: '4px', md: '8px', lg: '14px' } as const;
const SCALE = { sm: '0.9', md: '1', lg: '1.12' } as const;
const DENSITY_PX = { compact: '8px', comfortable: '12px', spacious: '18px' } as const;
const FONT_STACKS = {
  system: 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif',
  inter: 'Inter, system-ui, sans-serif',
  serif: 'Georgia, "Times New Roman", serif',
  mono: 'ui-monospace, SFMono-Regular, Menlo, monospace',
  rounded: 'ui-rounded, "SF Pro Rounded", system-ui, sans-serif',
} as const;

/** The CSS variables a renderer puts on the dashboard's root element. */
export function themeToCssVars(theme: ThemeTokens): Record<string, string> {
  const vars: Record<string, string> = {
    '--oa-surface': theme.colors.surface,
    '--oa-text': theme.colors.text,
    '--oa-muted': theme.colors.muted,
    '--oa-border': theme.colors.border,
    '--oa-accent': theme.colors.accent,
    '--oa-positive': theme.colors.positive,
    '--oa-negative': theme.colors.negative,
    '--oa-warning': theme.colors.warning,
    '--oa-font': FONT_STACKS[theme.font_family],
    '--oa-scale': SCALE[theme.scale],
    '--oa-radius': RADIUS_PX[theme.radius],
    '--oa-gap': DENSITY_PX[theme.density],
    '--oa-chart-style': theme.chart_style,
  };
  theme.colors.palette.forEach((c, i) => {
    vars[`--oa-palette-${i + 1}`] = c;
  });
  return vars;
}

/** A widget colour as a CSS value: a hex stays, a token becomes its variable. */
export function colorToCss(color: string): string {
  if (HEX_COLOR.test(color)) return color;
  return `var(--oa-${color})`;
}
