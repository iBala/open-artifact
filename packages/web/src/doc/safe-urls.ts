/**
 * Checks on addresses a doc's blocks put into the page.
 *
 * The server cleans what it stores, but a live doc reaches other people
 * straight from a collaborator's browser. So the browser checks again before
 * any address becomes a link, a frame or an image.
 */

import { withBase } from '../base-path';

const ASSET_PATH = /^\/api\/assets\/[\w-]{4,64}$/;
const SLUG = /^[A-Za-z0-9_-]{8,64}$/;

/** An http(s) address to link out to, or null for anything else (javascript:, data:, junk). */
export function webUrl(url: unknown): string | null {
  if (typeof url !== 'string') return null;
  const value = url.trim();
  try {
    const { protocol } = new URL(value);
    return protocol === 'http:' || protocol === 'https:' ? value : null;
  } catch {
    return null;
  }
}

/** One of this instance's stored files. */
export function isAssetPath(src: unknown): src is string {
  return typeof src === 'string' && ASSET_PATH.test(src);
}

/** An image address to show: a stored file (under the base path) or an http(s) address. */
export function imageSrc(src: unknown): string | null {
  if (isAssetPath(src)) return withBase(src);
  return webUrl(src);
}

/** The path of an artifact's own content, or null when the slug isn't one. */
export function artifactContentPath(slug: unknown): string | null {
  return typeof slug === 'string' && SLUG.test(slug) ? withBase(`/a/${encodeURIComponent(slug)}/content`) : null;
}

/** The path of an artifact's page, or null when the slug isn't one. */
export function artifactPath(slug: unknown): string | null {
  return typeof slug === 'string' && SLUG.test(slug) ? `/a/${encodeURIComponent(slug)}` : null;
}

/** decodeURIComponent that gives the input back instead of throwing on a stray %. */
export function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}
