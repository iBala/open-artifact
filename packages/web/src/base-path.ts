/**
 * Where the app lives: at the root, or under OA_BASE_PATH (such as
 * /artifacts) when a host proxies Open Artifact under its own domain.
 *
 * The same build serves either. The server says which in a meta tag it adds
 * to the document (packages/server/src/http/routes/web-app.ts); at the root
 * there is no tag and the base is empty.
 *
 * The app works in app paths (/a/slug, /api/...). Whatever goes to the
 * browser as an address (a fetch, a link's href, a frame's src, a history
 * entry) goes through withBase; whatever is read back from the address bar
 * goes through stripBase.
 */

function readBasePath(): string {
  if (typeof document === 'undefined') return '';
  const value = document.querySelector('meta[name="oa-base-path"]')?.getAttribute('content') ?? '';
  return /^(\/[A-Za-z0-9._~-]+)+$/.test(value) ? value : '';
}

export const BASE_PATH = readBasePath();

/** An app path as the browser must ask for it. Anything not root-relative is left alone. */
export function withBase(path: string, base: string = BASE_PATH): string {
  if (!base || !path.startsWith('/') || path.startsWith('//')) return path;
  return `${base}${path}`;
}

/** The app path of an address-bar pathname. */
export function stripBase(pathname: string, base: string = BASE_PATH): string {
  if (!base) return pathname;
  if (pathname === base) return '/';
  return pathname.startsWith(`${base}/`) ? pathname.slice(base.length) : pathname;
}

/** A full address for something in the app, for copying and for agents (the MCP endpoint, a link). */
export function appUrl(path: string): string {
  const origin = typeof window === 'undefined' ? '' : window.location.origin;
  return `${origin}${withBase(path)}`;
}

/** This instance's own address: the origin plus the base path. */
export function instanceUrl(): string {
  const origin = typeof window === 'undefined' ? '' : window.location.origin;
  return `${origin}${BASE_PATH}`;
}
