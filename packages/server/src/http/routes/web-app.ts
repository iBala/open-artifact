/**
 * Serving the web app.
 *
 * The built app is copied into this package and served from the same origin as
 * the API. That is what makes the whole product one container with nothing to
 * configure: no separate static host, no CORS, and a session cookie that just
 * works because there is only one origin.
 *
 * Everything the server owns is registered before this, so the catch-all only
 * ever sees addresses that belong to the app.
 *
 * ## Why this document has a Content-Security-Policy
 *
 * An artifact is a stranger's page, and the app shows it in an iframe. The frame
 * is sandboxed without `allow-same-origin`, so script inside it runs at an opaque
 * origin and cannot touch the reader's session. That is the whole security model
 * of the product, and it holds.
 *
 * What it does not do on its own is stop the artifact navigating **its own
 * frame** somewhere else. A sandboxed frame may replace itself, and the page it
 * lands on inherits the sandbox flags, the opaque origin, and — from the app's
 * point of view — the very same `contentWindow` object. So a page the publisher
 * controls, and can change after publishing, becomes indistinguishable from the
 * artifact when the app checks `event.source` on a message.
 *
 * `frame-src 'self'` closes that. It applies to every navigation of a nested
 * frame, not only the first, so the frame can hold nothing but this instance's
 * own content. Without it the identity check the comment bridge relies on leans
 * on nothing at all, which is why this lands before the bridge does.
 */

import { existsSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, resolve, extname, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { brotliCompress, gzip, constants as zlibConstants } from 'node:zlib';
import type { Hono } from 'hono';
import { selectEncoding, type AppContext, type AppEnv } from '../app.js';
import { previewFor, applyPreview } from '../link-preview.js';
import { readSessionCookie } from '../cookies.js';
import { nowIso } from '../../time.js';

const brotliAsync = promisify(brotliCompress);
const gzipAsync = promisify(gzip);

const MAX_CACHED_ASSETS = 128;
const ASSET_COMPRESS_MIN_BYTES = 1024;
const COMPRESSIBLE_ASSET_EXTS = new Set(['.js', '.css', '.svg', '.json', '.map']);

interface CachedAsset {
  raw: Buffer;
  contentType: string;
  compressible: boolean;
  br?: Buffer;
  gzip?: Buffer;
}

const PUBLIC_DIR = resolve(fileURLToPath(new URL('../../../public', import.meta.url)));

const CONTENT_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.ico': 'image/x-icon',
  '.json': 'application/json',
  '.map': 'application/json',
};

/**
 * The app document's policy.
 *
 * `frame-src 'self'` is the load-bearing one; see the note at the top of this
 * file. The rest is ordinary hardening of an origin that holds a session:
 * nothing may be loaded from another host, no plugins, no rewriting the base
 * URL, and no form posting anywhere but back here.
 *
 * `style-src` allows inline because React writes style attributes, and
 * `connect-src 'self'` is all the app needs — it talks only to its own API.
 */
function policyFor(scriptHashes: string[], frameAncestors: string[] = []): string {
  return [
    "default-src 'self'",
    // Hashes rather than 'unsafe-inline': the shell runs one small blocking
    // script to settle the theme before anything is drawn, and it is hashed from
    // the file we actually serve, so editing it can never silently break it.
    `script-src 'self' ${scriptHashes.join(' ')}`.trim(),
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    "connect-src 'self'",
    // The one that matters. An artifact may not navigate its own frame off this
    // instance and keep the frame identity the app trusts.
    "frame-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    // No other site may frame the app (clickjacking). Only the embed view
    // (/embed/:id) adds its host's registered origins.
    `frame-ancestors ${["'self'", ...frameAncestors].join(' ')}`,
  ].join('; ');
}

/**
 * SHA-256 hashes of every inline script in the shell, in CSP form.
 *
 * Read from the built file at startup rather than written down here. A hash
 * copied into source drifts the moment somebody edits the script, and the
 * failure is silent to whoever made the edit and loud only to the reader whose
 * theme stops working.
 */
export function inlineScriptHashes(html: string): string[] {
  const hashes: string[] = [];
  const pattern = /<script(?![^>]*\ssrc=)[^>]*>([\s\S]*?)<\/script>/gi;

  for (const match of html.matchAll(pattern)) {
    const body = match[1] ?? '';
    if (body.trim().length === 0) continue;
    hashes.push(`'sha256-${createHash('sha256').update(body, 'utf8').digest('base64')}'`);
  }

  return hashes;
}

export function registerWebAppRoutes(app: Hono<AppEnv>, context: AppContext): void {
  const indexPath = join(PUBLIC_DIR, 'index.html');

  if (!existsSync(indexPath)) {
    // Running the server without building the app is normal in development,
    // where Vite serves the app on its own port and proxies here.
    context.logger.info('web app not built, serving the API only', { expectedAt: PUBLIC_DIR });
    return;
  }

  const { basePath } = context.config;
  const shell = readFileSync(indexPath, 'utf8');
  const hashes = inlineScriptHashes(shell);
  const policy = policyFor(hashes);
  // Pre-rendered shell cached in memory so HTML routes never touch disk per request.
  const document = shellUnder(shell, basePath);
  // Bounded LRU cache for content-hashed /assets/* files and their br/gzip buffers.
  const immutableAssetCache = new Map<string, CachedAsset>();

  const getCachedImmutableAsset = (requestPath: string): CachedAsset | null => {
    const hit = immutableAssetCache.get(requestPath);
    if (hit) {
      // Refresh LRU recency.
      immutableAssetCache.delete(requestPath);
      immutableAssetCache.set(requestPath, hit);
      return hit;
    }
    const loaded = readAsset(requestPath);
    if (!loaded) return null;
    const entry: CachedAsset = {
      raw: loaded.body,
      contentType: loaded.contentType,
      compressible: COMPRESSIBLE_ASSET_EXTS.has(extname(requestPath)),
    };
    if (immutableAssetCache.size >= MAX_CACHED_ASSETS) {
      const oldestKey = immutableAssetCache.keys().next().value;
      if (oldestKey !== undefined) immutableAssetCache.delete(oldestKey);
    }
    immutableAssetCache.set(requestPath, entry);
    return entry;
  };

  app.get('*', async (c, next) => {
    const requestPath = new URL(c.req.url).pathname;

    // Anything under /api belongs to the API. An unknown endpoint there is a
    // 404 with a JSON body, not a page: a client calling a misspelled endpoint
    // should be told so, not handed HTML to parse.
    if (requestPath.startsWith('/api/')) return next();

    if (requestPath.startsWith('/assets/')) {
      const entry = getCachedImmutableAsset(requestPath);
      if (entry) {
        // Built asset names contain a content hash, so a given URL never changes
        // what it returns and can be cached hard, including compressed forms.
        c.header('Cache-Control', 'public, max-age=31536000, immutable');
        c.header('X-Content-Type-Options', 'nosniff');

        if (entry.compressible && entry.raw.byteLength >= ASSET_COMPRESS_MIN_BYTES) {
          c.header('Vary', 'Accept-Encoding');
          const encoding = selectEncoding(c.req.header('Accept-Encoding'));
          if (encoding === 'br') {
            entry.br ??= await brotliAsync(entry.raw, {
              params: {
                [zlibConstants.BROTLI_PARAM_QUALITY]: 6,
                [zlibConstants.BROTLI_PARAM_SIZE_HINT]: entry.raw.byteLength,
              },
            });
            return c.body(new Uint8Array(entry.br), 200, {
              'Content-Type': entry.contentType,
              'Content-Encoding': 'br',
              'Content-Length': String(entry.br.byteLength),
            });
          }
          if (encoding === 'gzip') {
            entry.gzip ??= await gzipAsync(entry.raw, { level: 6 });
            return c.body(new Uint8Array(entry.gzip), 200, {
              'Content-Type': entry.contentType,
              'Content-Encoding': 'gzip',
              'Content-Length': String(entry.gzip.byteLength),
            });
          }
        }

        return c.body(new Uint8Array(entry.raw), 200, {
          'Content-Type': entry.contentType,
          'Content-Length': String(entry.raw.byteLength),
        });
      }
    }

    const asset = readAsset(requestPath);
    if (asset) {
      c.header('Cache-Control', 'no-cache');
      c.header('X-Content-Type-Options', 'nosniff');
      return c.body(new Uint8Array(asset.body), 200, { 'Content-Type': asset.contentType });
    }

    // Any other address is a screen inside the app, which does its own routing.
    c.header('Cache-Control', 'no-cache');
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('Content-Security-Policy', policy);

    // The embed view: the same app, framed by a host. Who may frame it, and
    // whom it may talk to over postMessage, are the registered origins of the
    // host it names, and nobody else (DASHBOARDS_PRD.md §7).
    if (embedIdIn(requestPath) !== null) {
      const hostId = c.req.query('host');
      const origins = hostId ? context.hosts.allowedOriginsOf(hostId).filter(isOrigin) : [];
      c.header('Content-Security-Policy', policyFor(hashes, origins));
      return c.html(withEmbedOrigins(document, origins));
    }

    const slug = artifactSlugIn(requestPath);
    if (slug === null) {
      // Count signed-out landing-page hits per UTC day (no cookies, IP, or UA stored).
      if (requestPath === '/' && !readSessionCookie(c)) {
        try {
          context.database.raw
            .prepare(
              'INSERT INTO landing_views (day, views) VALUES (?, 1) ON CONFLICT(day) DO UPDATE SET views = views + 1',
            )
            .run(nowIso().slice(0, 10));
        } catch {
          // Never fail serving the page if the counter cannot write.
        }
      }
      return c.html(document);
    }

    /*
     * An artifact address, so the link preview can say what this one is.
     *
     * Deliberately reads only the artifact row. What the card says must not
     * depend on who is asking: the unfurler that draws it has no session, and a
     * card that varied by cookie could be cached and served to the wrong person.
     * See link-preview.ts, which is where that rule is written down.
     */
    const artifact = context.artifacts.findBySlug(slug);
    // No such artifact, so nothing to say about it. The ordinary card also means
    // a bad link does not announce itself as a bad link.
    if (artifact === null) return c.html(document);

    const canonical = `${context.config.baseUrl.replace(/\/$/, '')}/a/${slug}`;
    const requiresVerification = context.sharing.accessFactsFor(artifact).requireVerification === true;
    return c.html(applyPreview(document, previewFor(artifact, nowIso(), { requiresVerification }), canonical));
  });
}

/**
 * The built document as served under a base path. The build is relative
 * ("./assets/…"); here it becomes absolute under the base path, which at the
 * root is byte for byte the document of a root build. Under a path, the app
 * also learns it from a meta tag (src/base-path.ts in the web app).
 */
export function shellUnder(document: string, basePath: string): string {
  const absolute = document.replace(/(\s(?:src|href))="\.\//g, `$1="${basePath}/`);
  if (!basePath) return absolute;
  return absolute.replace(/<head>/i, `<head>\n    <meta name="oa-base-path" content="${escapeAttribute(basePath)}" />`);
}

/** The embed view's id, from /embed/<id>, or null for any other screen. */
export function embedIdIn(requestPath: string): string | null {
  const match = /^\/embed\/([^/]+)\/?$/.exec(requestPath);
  return match?.[1] ? decodeURIComponent(match[1]) : null;
}

/** The origins the embed may post to and hear from, for the app to read. */
function withEmbedOrigins(document: string, origins: string[]): string {
  return document.replace(/<head>/i, `<head>\n    <meta name="oa-embed-origins" content="${escapeAttribute(origins.join(' '))}" />`);
}

/** Exactly scheme://host[:port], so nothing else can ride into the CSP. */
function isOrigin(value: string): boolean {
  try {
    const url = new URL(value);
    return (url.protocol === 'https:' || url.protocol === 'http:') && url.origin === value;
  } catch {
    return false;
  }
}

function escapeAttribute(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/**
 * The slug in an artifact address, or null for any other screen.
 *
 * Deliberately strict about the shape. Only `/a/<slug>` exactly, so a longer
 * path that merely starts the same way cannot be read as an artifact.
 */
function artifactSlugIn(requestPath: string): string | null {
  const match = /^\/a\/([^/]+)\/?$/.exec(requestPath);
  if (!match?.[1]) return null;
  return decodeURIComponent(match[1]);
}

function readAsset(requestPath: string): { body: Buffer; contentType: string } | null {
  const extension = extname(requestPath);
  if (extension === '' || extension === '.html') return null;

  // Resolve, then check the result is still inside the public directory. Without
  // this, a path with ../ in it reads any file the process can reach.
  const candidate = resolve(join(PUBLIC_DIR, normalize(requestPath)));
  if (!candidate.startsWith(`${PUBLIC_DIR}/`)) return null;
  if (!existsSync(candidate)) return null;

  return {
    body: readFileSync(candidate),
    contentType: CONTENT_TYPES[extension] ?? 'application/octet-stream',
  };
}
