/**
 * Cross-origin requests from host apps (DASHBOARDS_PRD.md §7).
 *
 * The embed frame itself is this instance's own origin, so its requests are
 * same-origin and need none of this. What this allows is a page on a host's
 * registered origin calling the API directly with a bearer token: the launch
 * exchange, or the REST API with the session token a launch returned.
 *
 * - Only origins some enabled host registered are answered; any other origin
 *   gets no CORS headers at all, so its browser refuses to show it anything.
 * - Never `Access-Control-Allow-Credentials`: a cross-origin caller cannot ride
 *   on a cookie. It must hold a bearer token, which it can only get through a
 *   launch the host signed.
 * - Only the API and the launch endpoint; pages, the artifact bytes and /mcp
 *   keep same-origin rules.
 */

import type { MiddlewareHandler } from 'hono';
import type { AppEnv } from './app.js';

const ALLOWED_METHODS = 'GET, POST, PUT, PATCH, DELETE';
const ALLOWED_HEADERS = 'Authorization, Content-Type, X-OA-Workspace';

export function hostCors(options: { ownOrigin: string; allowedOrigins: () => string[] }): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const origin = c.req.header('origin');
    const path = c.req.path;
    const covered = path.startsWith('/api/') || path === '/auth/host/launch';
    if (!origin || origin === options.ownOrigin || !covered || !options.allowedOrigins().includes(origin)) {
      await next();
      return;
    }
    if (c.req.method === 'OPTIONS' && c.req.header('access-control-request-method')) {
      return c.body(null, 204, {
        'Access-Control-Allow-Origin': origin,
        'Access-Control-Allow-Methods': ALLOWED_METHODS,
        'Access-Control-Allow-Headers': ALLOWED_HEADERS,
        'Access-Control-Max-Age': '600',
        Vary: 'Origin',
      });
    }
    await next();
    c.res.headers.set('Access-Control-Allow-Origin', origin);
    c.res.headers.append('Vary', 'Origin');
  };
}
