/**
 * Workspaces (DASHBOARDS_PRD.md §4) and their webhooks (§7).
 *
 *   GET    /api/workspaces                         mine, and which one I'm in
 *   PUT    /api/workspaces/current                 switch (browser sessions)
 *   PATCH  /api/workspaces/:id                     rename, allow public (admins)
 *   GET    /api/workspaces/:id/members             who is in it (members)
 *   POST   /api/workspaces/:id/members             add an account by email (admins)
 *   PUT    /api/workspaces/:id/members/:userId     change a role (admins)
 *   DELETE /api/workspaces/:id/members/:userId     remove (admins)
 *   GET    /api/admin/workspaces                   every workspace (instance admins)
 *   POST   /api/admin/workspaces                   create one (instance admins)
 *
 *   PUT    /api/artifacts/:id/sharing/workspace    share with the whole workspace, or stop
 *   GET    /api/artifacts/:id/sharing/candidates   who sharing can offer: its members
 *
 *   GET    /api/workspaces/:id/webhooks                         endpoints (admins)
 *   POST   /api/workspaces/:id/webhooks                         add one; the secret is shown once
 *   PATCH  /api/workspaces/:id/webhooks/:endpointId             change url, events, active
 *   DELETE /api/workspaces/:id/webhooks/:endpointId
 *   POST   /api/workspaces/:id/webhooks/:endpointId/rotate-secret
 *   GET    /api/workspaces/:id/webhooks/deliveries              the delivery log
 *   POST   /api/workspaces/:id/webhooks/deliveries/:deliveryId/retry
 */

import type { Context, Hono } from 'hono';
import { isShareRole, type ShareRole } from '@open-artifact/shared';
import type { AppContext, AppEnv } from '../app.js';
import { ApiError, notFound } from '../../errors.js';
import { sharingChange } from './sharing.js';
import { readJsonObject } from '../body.js';
import { requireUser, currentCaller, currentUser } from '../session.js';
import { readSessionCookie } from '../cookies.js';
import { requireScope, type Caller } from '../../auth/caller.js';
import { requireAccess } from '../../artifacts/access.js';
import { isWorkspaceRole } from '../../workspaces/service.js';

const BODY_CAP = 16 * 1024;

export function registerWorkspaceRoutes(app: Hono<AppEnv>, context: AppContext): void {
  const { workspaces, workspaceWebhooks, artifacts, sharing, config } = context;

  const isInstanceAdmin = (caller: Caller) =>
    !!caller.user && !caller.user.hostId && caller.via !== 'host' && config.adminEmails.includes(caller.user.email.toLowerCase());

  /** A workspace the caller belongs to (and, for a pinned caller, its own). Else not found. */
  function memberWorkspace(c: Context<AppEnv>) {
    const caller = currentCaller(c);
    const id = c.req.param('id') ?? '';
    const workspace = workspaces.find(id);
    if (!workspace || !workspaces.isMember(id, caller.user)) throw notFound('workspace');
    if (caller.via === 'host' && caller.workspace?.id !== id) throw notFound('workspace');
    return { caller, workspace };
  }

  /** As memberWorkspace, and the caller administers it. */
  function adminWorkspace(c: Context<AppEnv>) {
    const found = memberWorkspace(c);
    if (found.caller.via === 'host' ? found.caller.workspace?.role !== 'admin' : !workspaces.isAdmin(found.workspace.id, found.caller.user)) {
      throw new ApiError('forbidden', `Only an admin of "${found.workspace.name}" can do that.`);
    }
    // Workspace settings are settings: a token that may not change settings may not change these.
    requireScope(found.caller, 'settings:write');
    return found;
  }

  // -------------------------------------------------------------------------
  // Membership and switching
  // -------------------------------------------------------------------------

  app.get('/api/workspaces', requireUser, (c) => {
    const caller = currentCaller(c);
    const mine = caller.via === 'host'
      ? workspaces.workspacesOf(caller.user).filter((workspace) => workspace.id === caller.workspace?.id)
      : workspaces.workspacesOf(caller.user);
    return c.json({
      current: caller.workspace?.id ?? null,
      // A host session is pinned to one workspace; nobody switches it.
      canSwitch: caller.via === 'session' && mine.length > 1,
      workspaces: mine,
    });
  });

  app.post('/api/workspaces', requireUser, async (c) => {
    const caller = currentCaller(c);
    if (caller.via === 'host' || caller.user.hostId) {
      throw new ApiError('forbidden', 'Host-managed accounts cannot create workspaces.');
    }
    requireScope(caller, 'settings:write');
    const body = await readJsonObject(c.req.raw, BODY_CAP);
    workspaces.assertAllowedAutoJoinDomains(body.autoJoinDomains, caller.user, isInstanceAdmin(caller));
    const created = workspaces.create({
      name: String(body.name ?? ''),
      allowPublic: body.allowPublic !== false,
      defaultShareRole: body.defaultShareRole,
      autoJoinDomains: body.autoJoinDomains,
      createdBy: caller.user.id,
    });
    const view = workspaces.workspacesOf(caller.user).find((w) => w.id === created.id);
    return c.json(
      view ?? {
        id: created.id,
        name: created.name,
        isDefault: false,
        allowPublic: created.allowPublic === 1,
        defaultShareRole: workspaces.defaultShareRoleFor(created.id),
        autoJoinDomains: [],
        role: 'admin',
      },
      201,
    );
  });

  app.put('/api/workspaces/current', requireUser, async (c) => {
    const caller = currentCaller(c);
    const cookie = readSessionCookie(c);
    if (caller.via !== 'session' || !cookie) {
      throw new ApiError('forbidden', 'Only a browser session switches workspace. A token names its workspace with the X-OA-Workspace header.');
    }
    const body = await readJsonObject(c.req.raw, BODY_CAP);
    const id = typeof body.workspaceId === 'string' ? body.workspaceId : '';
    if (!workspaces.isMember(id, caller.user)) throw notFound('workspace');
    context.auth.setSessionWorkspace(cookie, id);
    return c.json({ current: id, workspaces: workspaces.workspacesOf(caller.user) });
  });

  app.patch('/api/workspaces/:id', requireUser, async (c) => {
    const { workspace, caller } = adminWorkspace(c);
    const body = await readJsonObject(c.req.raw, BODY_CAP);
    workspaces.assertAllowedAutoJoinDomains(body.autoJoinDomains, caller.user, isInstanceAdmin(caller));
    const updated = workspaces.update(workspace.id, {
      name: body.name,
      allowPublic: body.allowPublic,
      defaultShareRole: body.defaultShareRole,
      autoJoinDomains: body.autoJoinDomains,
    });
    const view = workspaces.workspacesOf(caller.user).find((w) => w.id === updated.id);
    return c.json(
      view ?? {
        id: updated.id,
        name: updated.name,
        isDefault: updated.isDefault === 1,
        allowPublic: updated.allowPublic === 1,
        defaultShareRole: workspaces.defaultShareRoleFor(updated.id),
        autoJoinDomains: [],
        role: 'admin',
      },
    );
  });

  app.get('/api/workspaces/:id/members', requireUser, (c) => {
    const { workspace } = memberWorkspace(c);
    return c.json({ workspaceId: workspace.id, members: workspaces.members(workspace.id) });
  });

  app.post('/api/workspaces/:id/members', requireUser, async (c) => {
    const { workspace } = adminWorkspace(c);
    const body = await readJsonObject(c.req.raw, BODY_CAP);
    const role = body.role === undefined ? 'member' : body.role;
    if (!isWorkspaceRole(role)) throw new ApiError('validation_failed', 'role must be "member" or "admin".');
    const email = typeof body.email === 'string' ? body.email : '';
    const user = email ? context.auth.findUserByEmail(email) : undefined;
    if (!user || user.deletedAt) {
      throw new ApiError('validation_failed', 'There is no account with that address. They need to sign in once first.');
    }
    workspaces.setMember(workspace.id, user.id, role);
    return c.json({ workspaceId: workspace.id, members: workspaces.members(workspace.id) }, 201);
  });

  app.put('/api/workspaces/:id/members/:userId', requireUser, async (c) => {
    const { workspace } = adminWorkspace(c);
    const body = await readJsonObject(c.req.raw, BODY_CAP);
    if (!isWorkspaceRole(body.role)) throw new ApiError('validation_failed', 'role must be "member" or "admin".');
    const user = context.auth.findUserById(c.req.param('userId'));
    if (!user || !workspaces.isMember(workspace.id, user)) throw notFound('member');
    workspaces.setMember(workspace.id, user.id, body.role);
    return c.json({ workspaceId: workspace.id, members: workspaces.members(workspace.id) });
  });

  app.delete('/api/workspaces/:id/members/:userId', requireUser, (c) => {
    const { workspace } = adminWorkspace(c);
    const userId = c.req.param('userId');
    const user = context.auth.findUserById(userId);
    if (workspace.openMembership === 1 && user && !user.hostId) {
      throw new ApiError('validation_failed', 'Everybody who signs in directly belongs to this workspace; nobody can be removed from it.');
    }
    if (user && !user.hostId && workspaces.matchesAutoJoinDomain(workspace, user.email)) {
      throw new ApiError('validation_failed', 'This member belongs via an auto-join email domain. Remove the domain in workspace settings first.');
    }
    if (!workspaces.removeMember(workspace.id, userId)) throw notFound('member');
    // They lose everything in it at once, including open live connections.
    context.realtime.revalidate();
    return c.json({ workspaceId: workspace.id, members: workspaces.members(workspace.id) });
  });

  app.get('/api/admin/workspaces', requireUser, (c) => {
    if (!isInstanceAdmin(currentCaller(c))) throw notFound('page');
    return c.json({
      workspaces: workspaces.all().map((workspace) => ({
        id: workspace.id,
        name: workspace.name,
        isDefault: workspace.isDefault === 1,
        allowPublic: workspace.allowPublic === 1,
        createdAt: workspace.createdAt,
      })),
    });
  });

  app.post('/api/admin/workspaces', requireUser, async (c) => {
    const caller = currentCaller(c);
    if (!isInstanceAdmin(caller)) throw notFound('page');
    const body = await readJsonObject(c.req.raw, BODY_CAP);
    workspaces.assertAllowedAutoJoinDomains(body.autoJoinDomains, caller.user, isInstanceAdmin(caller));
    const created = workspaces.create({
      name: String(body.name ?? ''),
      allowPublic: body.allowPublic !== false,
      defaultShareRole: body.defaultShareRole,
      autoJoinDomains: body.autoJoinDomains,
      createdBy: caller.user.id,
    });
    return c.json(
      {
        id: created.id,
        name: created.name,
        isDefault: false,
        allowPublic: created.allowPublic === 1,
        defaultShareRole: workspaces.defaultShareRoleFor(created.id),
        autoJoinDomains: created.autoJoinDomains ? JSON.parse(created.autoJoinDomains) : [],
      },
      201,
    );
  });

  // -------------------------------------------------------------------------
  // Sharing with the whole workspace
  // -------------------------------------------------------------------------

  app.put('/api/artifacts/:id/sharing/workspace', requireUser, async (c) => {
    const caller = currentCaller(c);
    requireScope(caller, 'share:workspace');
    const artifact = artifacts.get(c.req.param('id'));
    requireAccess(caller, sharing.accessFactsFor(artifact), 'manage');
    const body = await readJsonObject(c.req.raw, BODY_CAP);
    let role: ShareRole | null;
    if (body.role === null) role = null;
    else if (isShareRole(body.role)) role = body.role;
    else throw new ApiError('validation_failed', 'role must be "viewer", "commenter", "editor", or null to stop sharing with the workspace.');
    sharingChange(context, c, artifact.id, 'other', () => sharing.shareWithWorkspace(artifact.id, role));
    return c.json(sharing.state(artifact.id));
  });

  app.get('/api/artifacts/:id/sharing/candidates', requireUser, (c) => {
    const artifact = artifacts.get(c.req.param('id'));
    requireAccess(currentCaller(c), sharing.accessFactsFor(artifact), 'manage');
    return c.json({ people: sharing.shareCandidates(artifact.id, c.req.query('q') ?? '') });
  });

  // -------------------------------------------------------------------------
  // Webhooks
  // -------------------------------------------------------------------------

  app.get('/api/workspaces/:id/webhooks', requireUser, (c) => {
    const { workspace } = adminWorkspace(c);
    return c.json({ endpoints: workspaceWebhooks.list(workspace.id) });
  });

  app.post('/api/workspaces/:id/webhooks', requireUser, async (c) => {
    const { workspace } = adminWorkspace(c);
    const body = await readJsonObject(c.req.raw, BODY_CAP);
    return c.json(workspaceWebhooks.create(workspace.id, body, currentUser(c).id), 201);
  });

  // Registered before /:endpointId so "deliveries" is never read as an endpoint id.
  app.get('/api/workspaces/:id/webhooks/deliveries', requireUser, (c) => {
    const { workspace } = adminWorkspace(c);
    const endpointId = c.req.query('endpointId');
    const limit = Number(c.req.query('limit') ?? 50);
    return c.json({
      deliveries: workspaceWebhooks.deliveries(workspace.id, {
        ...(endpointId ? { endpointId } : {}),
        limit: Number.isFinite(limit) ? limit : 50,
      }),
    });
  });

  app.post('/api/workspaces/:id/webhooks/deliveries/:deliveryId/retry', requireUser, (c) => {
    const { workspace } = adminWorkspace(c);
    return c.json(workspaceWebhooks.retry(workspace.id, c.req.param('deliveryId')));
  });

  app.patch('/api/workspaces/:id/webhooks/:endpointId', requireUser, async (c) => {
    const { workspace } = adminWorkspace(c);
    const body = await readJsonObject(c.req.raw, BODY_CAP);
    return c.json(workspaceWebhooks.update(workspace.id, c.req.param('endpointId'), body));
  });

  app.delete('/api/workspaces/:id/webhooks/:endpointId', requireUser, (c) => {
    const { workspace } = adminWorkspace(c);
    workspaceWebhooks.delete(workspace.id, c.req.param('endpointId'));
    return c.body(null, 204);
  });

  app.post('/api/workspaces/:id/webhooks/:endpointId/rotate-secret', requireUser, (c) => {
    const { workspace } = adminWorkspace(c);
    return c.json(workspaceWebhooks.rotateSecret(workspace.id, c.req.param('endpointId')));
  });
}
