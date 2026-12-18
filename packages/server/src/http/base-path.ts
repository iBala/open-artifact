/**
 * Serving under a sub-path (OA_BASE_PATH, DASHBOARDS_PRD.md §7).
 *
 * A host can proxy Open Artifact under its own domain, at /artifacts say, so
 * the session cookie is first-party. Rather than teach every route its prefix,
 * the app is built exactly as at the root and wrapped once: a request under
 * the base path has the prefix taken off before the app sees it, and anything
 * outside it is not ours.
 *
 * What goes back out to a browser must carry the prefix again. That is done
 * where it is made, through `publicPath` and `config.baseUrl` (which already
 * ends in the base path): redirects, cookie paths, links in pages the server
 * writes, and the web app's own document (web-app.ts).
 *
 * With no base path none of this runs: createApp returns the app itself.
 */

import { Hono } from 'hono';
import type { AppEnv } from './app.js';

/** A path inside the app, as the browser must ask for it. */
export function publicPath(basePath: string, appPath: string): string {
  if (!basePath) return appPath;
  return appPath === '/' ? `${basePath}/` : `${basePath}${appPath}`;
}

/**
 * The app path a public path names, or null when it is outside the base path.
 *
 * Also answers the discovery documents OAuth clients look for at the origin's
 * root with the issuer's path inserted (RFC 8414 §3.1, RFC 9728 §3.1):
 * `/.well-known/oauth-authorization-server/artifacts` is this instance's
 * `/.well-known/oauth-authorization-server`, and
 * `/.well-known/oauth-protected-resource/artifacts/mcp` its
 * `/.well-known/oauth-protected-resource/mcp`. A host proxies those two
 * prefixes too if its MCP clients use path insertion (docs/embedding.md).
 */
export function appPathOf(basePath: string, pathname: string): string | null {
  if (pathname === basePath) return '/';
  if (pathname.startsWith(`${basePath}/`)) return pathname.slice(basePath.length);
  const inserted = /^\/\.well-known\/([^/]+)(\/.*)$/.exec(pathname);
  if (inserted) {
    const [, name, rest = ''] = inserted;
    if (rest === basePath) return `/.well-known/${name}`;
    if (rest.startsWith(`${basePath}/`)) return `/.well-known/${name}${rest.slice(basePath.length)}`;
  }
  return null;
}

/** The app, answering under `basePath` only. */
export function mountUnderBasePath(app: Hono<AppEnv>, basePath: string): Hono<AppEnv> {
  const outer = new Hono<AppEnv>();
  outer.all('*', (c) => {
    const url = new URL(c.req.url);
    // The container's health check asks the root; so might a load balancer.
    const inner = url.pathname === '/healthz' ? '/healthz' : appPathOf(basePath, url.pathname);
    if (inner === null) {
      // Somebody opened the bare origin of an instance that lives under a path.
      if (url.pathname === '/' && (c.req.method === 'GET' || c.req.method === 'HEAD')) {
        return c.redirect(`${basePath}/`, 302);
      }
      return c.json({ error: { code: 'not_found', message: 'No such endpoint.' } }, 404);
    }
    url.pathname = inner;
    return app.fetch(new Request(url, c.req.raw), c.env);
  });
  return outer;
}

/**
 * Root-relative addresses in HTML the server wrote (a doc's links to other
 * docs, its stored images, its embeds) put under the base path. Stored content
 * keeps the canonical /api/assets/… and /a/… forms, so moving an instance
 * under a path, or off one, needs no migration.
 */
export function prefixRootRelative(html: string, basePath: string): string {
  if (!basePath) return html;
  return html.replace(/\b(href|src)="\/(?![/\\])/g, `$1="${basePath}/`);
}
