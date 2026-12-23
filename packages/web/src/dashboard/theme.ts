/**
 * Theme tokens to the CSS variables on a dashboard's root (§1 Theme).
 *
 * Layers, lowest first: the app's active register (style + light/dark), the
 * workspace's defaults (a host's brand), then the dashboard's overrides.
 * Nobody writes CSS: every value here comes from a token.
 */

import type { ThemeOverride, ThemeTokens } from '@open-artifact/dashboard';
import { resolveTheme, themeToCssVars } from '@open-artifact/dashboard/engine';
import type { ThemeStyle } from '../theme.jsx';

/** Linear Engineered (default): matte surfaces, crisp hairlines, restrained indigo. */
export const APP_LIGHT: ThemeOverride = {
  colors: {
    surface: '#ffffff',
    text: '#0f1115',
    muted: '#525866',
    border: '#e6e8ec',
    accent: '#5e6ad2',
    positive: '#0d7a5f',
    negative: '#c22548',
    warning: '#b45309',
    palette: [
      '#5e6ad2',
      '#0d7a5f',
      '#0f1115',
      '#64748b',
      '#b45309',
      '#be185d',
      '#4f46e5',
      '#0284c7',
      '#059669',
      '#7c3aed',
      '#dc2626',
      '#475569',
    ],
  },
};

export const APP_DARK: ThemeOverride = {
  colors: {
    surface: '#12141a',
    text: '#f2f4f8',
    muted: '#9ba2b0',
    border: '#232732',
    accent: '#7380ec',
    positive: '#34d399',
    negative: '#f0647a',
    warning: '#e3a03a',
    palette: [
      '#7380ec',
      '#34d399',
      '#e2e8f0',
      '#94a3b8',
      '#f59e0b',
      '#f472b6',
      '#818cf8',
      '#38bdf8',
      '#2dd4bf',
      '#a78bfa',
      '#fb7185',
      '#64748b',
    ],
  },
};

const STYLE_OVERRIDES: Record<ThemeStyle, { light: ThemeOverride; dark: ThemeOverride }> = {
  linear: { light: APP_LIGHT, dark: APP_DARK },
  mono: {
    light: {
      colors: {
        ...APP_LIGHT.colors,
        accent: '#111318',
        palette: [
          '#0f1115',
          '#4b5563',
          '#868c98',
          '#0d7a5f',
          '#5e6ad2',
          '#b45309',
          '#c22548',
          '#64748b',
          '#1f2937',
          '#9ca3af',
          '#374151',
          '#d1d5db',
        ],
      },
    },
    dark: {
      colors: {
        ...APP_DARK.colors,
        accent: '#f2f4f8',
        palette: [
          '#f2f4f8',
          '#9ba2b0',
          '#646b7a',
          '#34d399',
          '#7380ec',
          '#f59e0b',
          '#f0647a',
          '#94a3b8',
          '#cbd5e1',
          '#475569',
          '#e2e8f0',
          '#334155',
        ],
      },
    },
  },
  cupertino: {
    light: {
      colors: {
        surface: '#ffffff',
        text: '#1d1d1f',
        muted: '#6e6e73',
        border: '#e5e5ea',
        accent: '#0071e3',
        positive: '#15803d',
        negative: '#c81e1e',
        warning: '#b45309',
        palette: [
          '#0071e3',
          '#1d1d1f',
          '#6e6e73',
          '#15803d',
          '#5856d6',
          '#ff9500',
          '#af52de',
          '#32ade6',
          '#ff2d55',
          '#34c759',
          '#a2845e',
          '#8e8e93',
        ],
      },
      radius: 'lg',
    },
    dark: {
      colors: {
        surface: '#141416',
        text: '#f5f5f7',
        muted: '#a1a1a6',
        border: '#2c2c2e',
        accent: '#2997ff',
        positive: '#30d158',
        negative: '#ff453a',
        warning: '#ff9f0a',
        palette: [
          '#2997ff',
          '#f5f5f7',
          '#a1a1a6',
          '#30d158',
          '#5e5ce6',
          '#ff9f0a',
          '#bf5af2',
          '#64d2ff',
          '#ff375f',
          '#32d74b',
          '#ac8e68',
          '#8e8e93',
        ],
      },
      radius: 'lg',
    },
  },
  classic: {
    light: {
      colors: {
        surface: '#ffffff',
        text: '#121419',
        muted: '#515c6c',
        border: '#dbe1e8',
        accent: '#3141f5',
        positive: '#1f9d55',
        negative: '#d92d20',
        warning: '#c27803',
        palette: [
          '#3141f5',
          '#0ea5e9',
          '#14b8a6',
          '#f59e0b',
          '#ec4899',
          '#8b5cf6',
          '#64748b',
          '#22c55e',
          '#ef4444',
          '#06b6d4',
          '#a855f7',
          '#eab308',
        ],
      },
    },
    dark: {
      colors: {
        surface: '#171a21',
        text: '#e6e9ee',
        muted: '#a3abb8',
        border: '#272c36',
        accent: '#7c88ff',
        positive: '#3fbf7f',
        negative: '#f0645a',
        warning: '#e3a03a',
        palette: [
          '#7c88ff',
          '#38bdf8',
          '#2dd4bf',
          '#fbbf24',
          '#f472b6',
          '#a78bfa',
          '#94a3b8',
          '#4ade80',
          '#f87171',
          '#22d3ee',
          '#c084fc',
          '#facc15',
        ],
      },
    },
  },
};

export interface ResolvedDashboardTheme {
  tokens: ThemeTokens;
  mode: 'light' | 'dark';
  vars: Record<string, string>;
}

/**
 * The tokens in force. `appTheme` and `appStyle` reflect what the app shows now.
 */
export function dashboardTheme(
  dashboard: ThemeOverride | undefined,
  workspace: ThemeOverride | undefined,
  appTheme: 'light' | 'dark',
  appStyle: ThemeStyle = currentAppStyle(),
): ResolvedDashboardTheme {
  const asked = dashboard?.mode ?? workspace?.mode ?? 'auto';
  const mode = asked === 'auto' ? appTheme : asked;
  const base = STYLE_OVERRIDES[appStyle]?.[mode] ?? (mode === 'dark' ? APP_DARK : APP_LIGHT);
  const tokens = resolveTheme(base, workspace, dashboard);
  tokens.mode = mode;
  return { tokens, mode, vars: themeToCssVars(tokens) };
}

/** What the app shows now, read from the one attribute its stylesheet keys off. */
export function currentAppTheme(): 'light' | 'dark' {
  if (typeof document === 'undefined') return 'light';
  return document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
}

export function currentAppStyle(): ThemeStyle {
  if (typeof document === 'undefined') return 'linear';
  const raw = document.documentElement.dataset.style;
  if (raw === 'linear' || raw === 'mono' || raw === 'cupertino' || raw === 'classic') return raw;
  return 'linear';
}
