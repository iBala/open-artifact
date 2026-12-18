/** The embed view's address parameters (see EmbedScreen.tsx). */

export interface EmbedParams {
  theme: 'light' | 'dark' | null;
  filters: Record<string, unknown>;
  chrome: boolean;
}

export function readEmbedParams(search: string): EmbedParams {
  const params = new URLSearchParams(search);
  const theme = params.get('theme');
  let filters: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(params.get('filters') ?? '{}');
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) filters = parsed as Record<string, unknown>;
  } catch {
    // A filters parameter that isn't JSON is ignored, like an unknown filter.
  }
  return { theme: theme === 'light' || theme === 'dark' ? theme : null, filters, chrome: params.get('chrome') !== 'none' };
}
