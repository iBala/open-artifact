/**
 * Theme tokens to the CSS variables on a dashboard's root (§1 Theme).
 *
 * Layers, lowest first: the app's own register (light or dark), the
 * workspace's defaults (a host's brand), then the dashboard's overrides.
 * Nobody writes CSS: every value here comes from a token.
 */

import type { ThemeOverride, ThemeTokens } from '@open-artifact/dashboard';
import { resolveTheme, themeToCssVars } from '@open-artifact/dashboard/engine';

/** The app's light register: blue-grey neutrals and the indigo accent. */
export const APP_LIGHT: ThemeOverride = {
  colors: {
    surface: '#ffffff',
    text: '#121419',
    muted: '#515c6c',
    border: '#dbe1e8',
    accent: '#3141f5',
    positive: '#1f9d55',
    negative: '#d92d20',
    warning: '#c27803',
    palette: ['#3141f5', '#0ea5e9', '#14b8a6', '#f59e0b', '#ec4899', '#8b5cf6', '#64748b', '#22c55e', '#ef4444', '#06b6d4', '#a855f7', '#eab308'],
  },
};

/** Dark is its own register, as in the app: blue-black, lowered contrast, a lighter accent. */
export const APP_DARK: ThemeOverride = {
  colors: {
    surface: '#171a21',
    text: '#e6e9ee',
    muted: '#a3abb8',
    border: '#272c36',
    accent: '#7c88ff',
    positive: '#3fbf7f',
    negative: '#f0645a',
    warning: '#e3a03a',
    palette: ['#7c88ff', '#38bdf8', '#2dd4bf', '#fbbf24', '#f472b6', '#a78bfa', '#94a3b8', '#4ade80', '#f87171', '#22d3ee', '#c084fc', '#facc15'],
  },
};

export interface ResolvedDashboardTheme {
  tokens: ThemeTokens;
  mode: 'light' | 'dark';
  vars: Record<string, string>;
}

/**
 * The tokens in force. `appTheme` is what the app shows right now; it decides
 * when neither the workspace nor the dashboard fixes a mode ("auto").
 */
export function dashboardTheme(dashboard: ThemeOverride | undefined, workspace: ThemeOverride | undefined, appTheme: 'light' | 'dark'): ResolvedDashboardTheme {
  const asked = dashboard?.mode ?? workspace?.mode ?? 'auto';
  const mode = asked === 'auto' ? appTheme : asked;
  const tokens = resolveTheme(mode === 'dark' ? APP_DARK : APP_LIGHT, workspace, dashboard);
  tokens.mode = mode;
  return { tokens, mode, vars: themeToCssVars(tokens) };
}

/** What the app shows now, read from the one attribute its stylesheet keys off. */
export function currentAppTheme(): 'light' | 'dark' {
  if (typeof document === 'undefined') return 'light';
  return document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
}
