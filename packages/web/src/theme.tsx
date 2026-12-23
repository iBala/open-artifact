/**
 * Light or dark, and who decides.
 *
 * There are two separate things here and confusing them is what makes theme
 * switching feel broken:
 *
 * - The *preference* is what the person asked for: follow the system, always
 *   light, or always dark. It is what gets remembered.
 * - The *theme* is what is actually on screen right now: light or dark. It is
 *   derived, never stored.
 *
 * The resolved theme is written to `data-theme` on the html element and the
 * stylesheet keys off nothing else. One attribute, one source of truth. An
 * inline script in index.html writes the same attribute before the first paint,
 * so a person who chose dark never sees a white page flash first — which is the
 * whole reason that duplicated snippet exists. If you change the storage key or
 * the attribute here, change it there too.
 *
 * Following the system is the default, and it stays live: somebody on a Mac that
 * turns dark at sunset gets dark at sunset without touching this app. That only
 * works while the preference is "system"; an explicit choice stops listening,
 * because they already told us the answer.
 */

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useState,
} from 'react';

/** What the person asked for. */
export type ThemePreference = 'system' | 'light' | 'dark';

/** What is actually on screen. */
export type Theme = 'light' | 'dark';

/** Visual register across the app and its artifacts. */
export type ThemeStyle = 'linear' | 'mono' | 'cupertino' | 'classic';

/** Shared with the inline script in index.html. Keep the two in step. */
export const THEME_STORAGE_KEY = 'oa.theme';
export const STYLE_STORAGE_KEY = 'oa.style';

export const DEFAULT_THEME_STYLE: ThemeStyle = 'linear';

export interface ThemeStyleOption {
  id: ThemeStyle;
  name: string;
  description: string;
  preview: {
    canvas: string;
    sidebar: string;
    ink: string;
    line: string;
    accent: string;
  };
}

export const THEME_STYLES: readonly ThemeStyleOption[] = [
  {
    id: 'linear',
    name: 'Linear',
    description: 'Matte surfaces, crisp 1px hairlines, restrained indigo.',
    preview: {
      canvas: '#ffffff',
      sidebar: '#fafafa',
      ink: '#0f1115',
      line: '#e6e8ec',
      accent: '#5e6ad2',
    },
  },
  {
    id: 'mono',
    name: 'Pure Mono',
    description: 'Zero-color chrome; color reserved for status and @AI.',
    preview: {
      canvas: '#ffffff',
      sidebar: '#fafafa',
      ink: '#0f1115',
      line: '#e6e8ec',
      accent: '#111318',
    },
  },
  {
    id: 'cupertino',
    name: 'Cupertino',
    description: 'Pure neutral greys, softer radii, Apple-blue accent.',
    preview: {
      canvas: '#ffffff',
      sidebar: '#f5f5f7',
      ink: '#1d1d1f',
      line: '#e5e5ea',
      accent: '#0071e3',
    },
  },
  {
    id: 'classic',
    name: 'Classic',
    description: 'Original cool blue-grey sidebar and royal indigo.',
    preview: {
      canvas: '#ffffff',
      sidebar: '#eef2f6',
      ink: '#121419',
      line: '#dbe1e8',
      accent: '#3141f5',
    },
  },
];

const DARK_QUERY = '(prefers-color-scheme: dark)';

export interface ThemeApi {
  /** What the person asked for: system, light or dark. */
  preference: ThemePreference;
  /** What that works out to right now. */
  theme: Theme;
  setPreference: (preference: ThemePreference) => void;
  /** Active visual register (Linear, Pure Mono, Cupertino, Classic). */
  style: ThemeStyle;
  setStyle: (style: ThemeStyle) => void;
}

// ---------------------------------------------------------------------------
// The rules, with nothing attached
// ---------------------------------------------------------------------------

/**
 * Anything that can hold a string by key. Narrower than Storage on purpose, so
 * the rules below can be exercised without a browser.
 */
export interface PreferenceStore {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
}

export function isThemePreference(value: unknown): value is ThemePreference {
  return value === 'system' || value === 'light' || value === 'dark';
}

export function isThemeStyle(value: unknown): value is ThemeStyle {
  return value === 'linear' || value === 'mono' || value === 'cupertino' || value === 'classic';
}

/**
 * What is on screen, given what was asked for and what the system says.
 * "system" is the only case that consults the machine.
 */
export function resolveTheme(preference: ThemePreference, systemPrefersDark: boolean): Theme {
  if (preference === 'light') return 'light';
  if (preference === 'dark') return 'dark';
  return systemPrefersDark ? 'dark' : 'light';
}

/**
 * The stored preference, or "system" when there is nothing usable there.
 * A value written by an older or newer version is treated as absent rather than
 * trusted, so a stray string can never leave somebody stuck on a theme.
 */
export function readPreference(store: PreferenceStore | null): ThemePreference {
  if (!store) return 'system';
  try {
    const stored = store.getItem(THEME_STORAGE_KEY);
    return isThemePreference(stored) ? stored : 'system';
  } catch {
    // Private browsing can refuse this. Following the system is a fine answer.
    return 'system';
  }
}

export function writePreference(store: PreferenceStore | null, preference: ThemePreference): void {
  if (!store) return;
  try {
    store.setItem(THEME_STORAGE_KEY, preference);
  } catch {
    // Not remembering is a small loss; the choice still holds for this session.
  }
}

export function readStyle(store: PreferenceStore | null): ThemeStyle {
  if (!store) return DEFAULT_THEME_STYLE;
  try {
    const stored = store.getItem(STYLE_STORAGE_KEY);
    return isThemeStyle(stored) ? stored : DEFAULT_THEME_STYLE;
  } catch {
    return DEFAULT_THEME_STYLE;
  }
}

export function writeStyle(store: PreferenceStore | null, style: ThemeStyle): void {
  if (!store) return;
  try {
    store.setItem(STYLE_STORAGE_KEY, style);
  } catch {
    // Not remembering is a small loss; the choice still holds for this session.
  }
}

// ---------------------------------------------------------------------------
// The same rules, wired to the page
// ---------------------------------------------------------------------------

const ThemeContext = createContext<ThemeApi | null>(null);

export function useTheme(): ThemeApi {
  const theme = useContext(ThemeContext);
  if (!theme) throw new Error('useTheme was called outside a ThemeProvider');
  return theme;
}

function systemPrefersDark(): boolean {
  return typeof window !== 'undefined' && window.matchMedia(DARK_QUERY).matches;
}

function storage(): PreferenceStore | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
}

export function ThemeProvider({ children }: { children: React.ReactNode }) {
  const [preference, setPreferenceState] = useState<ThemePreference>(() =>
    readPreference(storage()),
  );
  const [style, setStyleState] = useState<ThemeStyle>(() => readStyle(storage()));
  const [systemDark, setSystemDark] = useState<boolean>(systemPrefersDark);

  // Only worth listening while the answer depends on it.
  useEffect(() => {
    if (preference !== 'system' || typeof window === 'undefined') return;

    const query = window.matchMedia(DARK_QUERY);
    const onChange = (event: MediaQueryListEvent) => setSystemDark(event.matches);

    // Read once on the way in: the system may have flipped while an explicit
    // preference was in force and nothing was listening.
    setSystemDark(query.matches);
    query.addEventListener('change', onChange);
    return () => query.removeEventListener('change', onChange);
  }, [preference]);

  const theme = resolveTheme(preference, systemDark);

  // The attributes the stylesheet reads. Set on the html element rather than a
  // wrapper so they also reach things outside the React tree — the page
  // background, native scrollbars, form controls, and dashboard observers.
  useLayoutEffect(() => {
    document.documentElement.dataset.theme = theme;
    document.documentElement.dataset.style = style;
  }, [theme, style]);

  const setPreference = useCallback((next: ThemePreference) => {
    setPreferenceState(next);
    writePreference(storage(), next);
  }, []);

  const setStyle = useCallback((next: ThemeStyle) => {
    setStyleState(next);
    writeStyle(storage(), next);
  }, []);

  return (
    <ThemeContext.Provider value={{ preference, theme, setPreference, style, setStyle }}>
      {children}
    </ThemeContext.Provider>
  );
}
