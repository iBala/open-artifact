/**
 * Link and source checks with no dependencies, so the renderer and the query
 * worker can use them without loading the Markdown parser.
 */

/** Artifact ids as the server makes them (the same pattern as the doc package's). */
export const ARTIFACT_ID_PATTERN = /^art_[A-Za-z0-9_-]{4,40}$/;

/** The only protocols a link column or a link in a widget may use. */
export const SAFE_LINK_PROTOCOLS = ['http:', 'https:', 'mailto:', 'tel:'] as const;

const SCHEME = /^([a-zA-Z][a-zA-Z0-9+.-]*):/;
// Control characters and whitespace inside a URL are how "java\tscript:" tricks work.
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f\s]/;

function protocolOf(value: string): string | null {
  const m = value.match(SCHEME);
  return m ? `${m[1]!.toLowerCase()}:` : null;
}

/**
 * True when a value may be shown as a link: http, https, mailto or tel, and
 * nothing else (no relative links, no javascript:, no data:).
 */
export function isSafeLink(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const v = value.trim();
  if (v === '' || v.length > 4_000 || CONTROL.test(v)) return false;
  const protocol = protocolOf(v);
  if (!protocol || !(SAFE_LINK_PROTOCOLS as readonly string[]).includes(protocol)) return false;
  if (protocol === 'http:' || protocol === 'https:') return /^https?:\/\/[^/?#\s]+/i.test(v);
  return v.length > protocol.length;
}

/** The link to render for a value, or null to show it as plain text. */
export function safeLink(value: unknown): string | null {
  return isSafeLink(value) ? value.trim() : null;
}

/** A file stored on this server: exactly /api/assets/<id>. */
const STORED_ASSET = /^\/api\/assets\/[\w-]{4,64}$/;

/** Images may be stored assets or http(s) URLs. */
export function isSafeImageSrc(src: unknown): src is string {
  if (typeof src !== 'string') return false;
  if (src.startsWith('/')) return STORED_ASSET.test(src);
  if (CONTROL.test(src)) return false;
  const protocol = protocolOf(src);
  return (protocol === 'http:' || protocol === 'https:') && /^https?:\/\/[^/?#\s]+/i.test(src);
}
