/**
 * Host apps (DASHBOARDS_PRD.md §4, §5).
 *
 *   GET    /.well-known/jwks.json                 OA's public signing keys
 *   POST   /auth/host/launch                      launch token → session (cookie or token)
 *   POST   /api/v1/hosts/sessions/revoke          a host ends one person's sessions
 *
 *   GET    /api/admin/hosts                       the registry (instance admins)
 *   POST   /api/admin/hosts
 *   GET    /api/admin/hosts/:hostId
 *   PATCH  /api/admin/hosts/:hostId
 *   DELETE /api/admin/hosts/:hostId
 *   GET    /api/admin/signing-keys                OA's keys: ids and dates only
 *   POST   /api/admin/signing-keys/rotate
 *
 * Client credentials live on the existing token endpoint, /oauth/token
 * (routes/oauth.ts), which hands that grant to HostService.
 */

import { pullOf } from '../../dashboards/index.js';
import { publicPath } from '../base-path.js';
import type { Context, Hono } from 'hono';
import { setCookie } from 'hono/cookie';
import type { AppContext, AppEnv } from '../app.js';
import { ApiError, notFound } from '../../errors.js';
import { readJsonObject, readTextWithin } from '../body.js';
import { requireUser, currentCaller } from '../session.js';
import { SESSION_COOKIE } from '../cookies.js';
import { HostAuthError, HOST_SESSION_SECONDS } from '../../hosts/service.js';
import { HOST_SCOPES, type Caller } from '../../auth/caller.js';

const BODY_CAP = 64 * 1024;

export function registerHostRoutes(app: Hono<AppEnv>, context: AppContext): void {
  const { hosts, signingKeys, config, workspaces } = context;

  const isInstanceAdmin = (caller: Caller) =>
    !!caller.user && !caller.user.hostId && caller.via !== 'host' && config.adminEmails.includes(caller.user.email.toLowerCase());

  function requireInstanceAdmin(c: Context<AppEnv>): void {
    if (!isInstanceAdmin(currentCaller(c))) throw notFound('page');
  }

  // -------------------------------------------------------------------------
  // OA's own keys
  // -------------------------------------------------------------------------

  app.get('/.well-known/jwks.json', (c) => {
    c.header('Cache-Control', 'public, max-age=300');
    return c.json(signingKeys.jwks());
  });

  app.get('/api/admin/signing-keys', requireUser, (c) => {
    requireInstanceAdmin(c);
    return c.json({ keys: signingKeys.list() });
  });

  app.post('/api/admin/signing-keys/rotate', requireUser, (c) => {
    requireInstanceAdmin(c);
    const rotated = signingKeys.rotate();
    return c.json({ ...rotated, keys: signingKeys.list() });
  });

  // -------------------------------------------------------------------------
  // The registry
  // -------------------------------------------------------------------------

  app.get('/api/admin/hosts', requireUser, (c) => {
    requireInstanceAdmin(c);
    return c.json({
      hosts: hosts.list(),
      scopes: HOST_SCOPES,
      workspaces: workspaces.all().map((workspace) => ({ id: workspace.id, name: workspace.name })),
      allowHs256: config.hosts.allowHs256,
      audiences: {
        clientAssertion: hosts.audienceFor('client_assertion')[0],
        launch: hosts.audienceFor('launch')[0],
        hostApi: hosts.audienceFor('host_api')[0],
      },
    });
  });

  app.post('/api/admin/hosts', requireUser, async (c) => {
    requireInstanceAdmin(c);
    const body = await readJsonObject(c.req.raw, BODY_CAP);
    return c.json(hosts.create(body), 201);
  });

  app.get('/api/admin/hosts/:hostId', requireUser, (c) => {
    requireInstanceAdmin(c);
    return c.json(hosts.get(c.req.param('hostId')));
  });

  app.patch('/api/admin/hosts/:hostId', requireUser, async (c) => {
    requireInstanceAdmin(c);
    const body = await readJsonObject(c.req.raw, BODY_CAP);
    const updated = hosts.update(c.req.param('hostId'), body);
    // Narrowed scopes or a disabled host apply to open connections now.
    context.realtime.revalidate();
    return c.json(updated);
  });

  app.delete('/api/admin/hosts/:hostId', requireUser, (c) => {
    requireInstanceAdmin(c);
    hosts.delete(c.req.param('hostId'));
    context.realtime.revalidate();
    return c.body(null, 204);
  });

  // -------------------------------------------------------------------------
  // Launch: a person arrives from the host
  // -------------------------------------------------------------------------

  /**
   * Exchanges a launch token for a session.
   *
   * - A form post (`launch_token`, optional `delivery`): the session goes in
   *   the cookie and the browser is sent on to return_to (303).
   * - JSON `{launch_token, delivery}`: `delivery: "cookie"` (the default) sets
   *   the cookie and answers with where to go; `delivery: "token"` sets no
   *   cookie and answers with the session token, for a frame on another
   *   origin to keep in memory and send as a bearer.
   */
  app.post('/auth/host/launch', async (c) => {
    const contentType = c.req.header('content-type') ?? '';
    const isForm = contentType.includes('application/x-www-form-urlencoded') || contentType.includes('multipart/form-data');
    let launchToken = '';
    let delivery = 'cookie';
    if (isForm) {
      const form = new URLSearchParams(await readTextWithin(c.req.raw, BODY_CAP));
      launchToken = form.get('launch_token') ?? '';
      delivery = form.get('delivery') ?? 'cookie';
    } else {
      const body = await readJsonObject(c.req.raw, BODY_CAP);
      launchToken = typeof body.launch_token === 'string' ? body.launch_token : '';
      delivery = typeof body.delivery === 'string' ? body.delivery : 'cookie';
    }
    if (!launchToken) throw new ApiError('validation_failed', 'launch_token is required.');
    if (delivery !== 'cookie' && delivery !== 'token') throw new ApiError('validation_failed', 'delivery must be "cookie" or "token".');

    let launched;
    try {
      launched = await hosts.launch(launchToken);
    } catch (error) {
      if (error instanceof HostAuthError) throw error.toApiError();
      throw error;
    }
    c.header('Cache-Control', 'no-store');
    const redirectTo = launched.returnTo ?? publicPath(config.basePath, '/');
    const answer = {
      user: { id: launched.user.id, name: launched.user.displayName, hostId: launched.host.id },
      workspaceId: launched.workspaceId,
      role: launched.role,
      expiresAt: launched.expiresAt,
      expiresIn: HOST_SESSION_SECONDS,
      redirectTo,
    };

    if (delivery === 'token') {
      // Never a cookie, never a URL: the frame keeps this in memory.
      return c.json({ ...answer, sessionToken: launched.sessionToken, tokenType: 'Bearer' });
    }

    setCookie(c, SESSION_COOKIE, launched.sessionToken, {
      httpOnly: true,
      secure: config.baseUrl.startsWith('https://'),
      sameSite: 'Lax',
      path: config.hosts.cookiePath,
      expires: new Date(launched.expiresAt),
    });
    if (isForm) return c.redirect(redirectTo, 303);
    return c.json(answer);
  });

  // -------------------------------------------------------------------------
  // Host API: authenticated with a host-signed JWT as the bearer
  // -------------------------------------------------------------------------

  /** Verifies the host's bearer JWT (aud `<base>/api/v1/hosts`, single use). */
  async function requireHost(c: Context<AppEnv>) {
    const header = c.req.header('authorization') ?? '';
    if (!header.startsWith('Bearer ')) {
      throw new ApiError('unauthenticated', 'Send a JWT signed by your host key as the bearer token.', { reason: 'malformed' });
    }
    try {
      return (await hosts.verify(header.slice('Bearer '.length).trim(), 'host_api')).host;
    } catch (error) {
      if (error instanceof HostAuthError) throw error.toApiError();
      throw error;
    }
  }

  /** Ends one person's sessions and tokens from this host, and closes their live connections. */
  app.post('/api/v1/hosts/sessions/revoke', async (c) => {
    const host = await requireHost(c);
    const body = await readJsonObject(c.req.raw, BODY_CAP);
    if (typeof body.sub !== 'string' || !body.sub) throw new ApiError('validation_failed', 'sub is required.');
    const revoked = hosts.revoke(host.id, body.sub);
    if (revoked.userId) {
      context.realtime.disconnectUser(revoked.userId);
      // Rows a host sent for this person alone go too, not only their sessions.
      pullOf(context).cache.forgetUser(revoked.userId);
    }
    return c.json({ sub: body.sub, revoked: { sessions: revoked.sessions, tokens: revoked.tokens } });
  });
}
