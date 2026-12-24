/**
 * Works out who is making a request, if anyone.
 *
 * Two kinds of credential, one result. A browser sends a session cookie; the CLI
 * sends `Authorization: Bearer <token>`. Both end up as the same thing: a user on
 * the request, or nobody.
 *
 * This never rejects. Plenty of routes are readable by anyone (a public artifact,
 * the login page), so deciding what an anonymous request may do belongs to the
 * route, not here.
 */

import type { Context, MiddlewareHandler } from 'hono';
import type { AuthService } from '../auth/service.js';
import { ApiError } from '../errors.js';
import { readSessionCookie } from './cookies.js';
import type { AppEnv } from './app.js';
import type { UserRow } from '../db/schema.js';
import { ANONYMOUS_CALLER, sessionCaller, tokenCaller, type Caller } from '../auth/caller.js';
import type { WorkspaceService } from '../workspaces/service.js';
import type { HostService } from '../hosts/service.js';

/** A token caller may pick its workspace per request with this header. */
export const WORKSPACE_HEADER = 'x-oa-workspace';

/**
 * Who is calling, with the workspace they act in:
 *
 * - A browser session works in the workspace it last switched to, else the
 *   person's default. A session a host opened is pinned to its workspace and
 *   carries the host's grants.
 * - A CLI token works in the workspace named by the X-OA-Workspace header
 *   when the person belongs to it, else their default.
 * - A host access token (client credentials) is pinned to the workspace its
 *   assertion named. A host session token sent as a bearer (a frame on
 *   another origin holds it in memory) is treated like its cookie.
 */
export function attachUser(
  auth: AuthService,
  options: { workspaces?: WorkspaceService; hosts?: HostService } = {},
): MiddlewareHandler<AppEnv> {
  const { workspaces, hosts } = options;
  const workspaceOf = (user: UserRow, preferred: string | null | undefined) => {
    const found = workspaces?.resolve(user, preferred ?? null);
    return found ? { id: found.id, role: found.role } : null;
  };
  return async (c, next) => {
    // The MCP endpoint derives its own identity from the Authorization header, and
    // must never see a session cookie: a stray cookie could otherwise authenticate
    // a write to an account. Not reading it here is defence in depth on top of the
    // MCP authenticator only accepting `mcp` tokens.
    // Exactly /mcp and below — not any future route that merely starts with
    // the letters, which would silently opt it out of session auth too.
    if (c.req.path === '/mcp' || c.req.path.startsWith('/mcp/')) {
      await next();
      return;
    }

    c.set('caller', ANONYMOUS_CALLER);
    const header = c.req.header('authorization');
    if (header?.startsWith('Bearer ')) {
      const token = header.slice('Bearer '.length).trim();
      const hostCaller = hosts?.authenticateAccessToken(token) ?? null;
      const frame = hostCaller ? null : (hosts?.sessionByToken(token) ?? null);
      if (hostCaller?.user) {
        c.set('user', hostCaller.user);
        c.set('caller', hostCaller);
      } else if (frame) {
        const caller = hosts?.callerForSession(frame.session, frame.user) ?? null;
        if (caller) {
          c.set('user', frame.user);
          c.set('caller', caller);
        }
      } else {
        const user = auth.authenticateApiToken(token, {
          deviceId: c.req.header('x-oa-device-id') ?? null,
          os: c.req.header('x-oa-os') ?? null,
          hostname: c.req.header('x-oa-hostname') ?? null,
          clientName: c.req.header('x-oa-client-name') ?? null,
        });
        if (user) {
          c.set('user', user);
          c.set('caller', tokenCaller(user, workspaceOf(user, c.req.header(WORKSPACE_HEADER))));
        }
      }
    } else {
      const cookie = readSessionCookie(c);
      if (cookie) {
        const found = auth.authenticateSessionDetail(cookie);
        if (found) {
          const { user, session } = found;
          if (session.hostId) {
            // A host's session: pinned, with the host's grants, or nothing.
            const caller = hosts?.callerForSession(session, user) ?? null;
            if (caller) {
              c.set('user', user);
              c.set('caller', caller);
            }
          } else {
            c.set('user', user);
            c.set('caller', sessionCaller(user, workspaceOf(user, session.workspaceId)));
          }
        }
      }
    }
    await next();
  };
}

/** For routes that require someone signed in. */
export const requireUser: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (!c.get('user')) {
    throw new ApiError(
      'unauthenticated',
      'You need to be signed in to do this. Run `open-artifact login`, or sign in in your browser.',
    );
  }
  await next();
};

/** Reads the signed-in person off a request that has already been through requireUser. */
export function currentUser(c: { get: (key: 'user') => UserRow | undefined }): UserRow {
  const user = c.get('user');
  if (!user) throw new ApiError('unauthenticated', 'You are not signed in.');
  return user;
}

/**
 * Who is calling, with what this credential may do. Every request that went
 * through attachUser has one; an anonymous request gets the anonymous caller.
 */
export function callerOf(c: Context<AppEnv>): Caller {
  return c.get('caller') ?? ANONYMOUS_CALLER;
}

/** The caller of a request that has been through requireUser: always a person. */
export function currentCaller(c: Context<AppEnv>): Caller & { user: UserRow } {
  const caller = c.get('caller');
  if (!caller?.user) throw new ApiError('unauthenticated', 'You are not signed in.');
  return caller as Caller & { user: UserRow };
}
