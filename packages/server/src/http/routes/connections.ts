/**
 * Workspace-scoped Data Connections API & Dashboard sync run history.
 *
 *   GET    /api/connections
 *   POST   /api/connections
 *   PATCH  /api/connections/:id
 *   DELETE /api/connections/:id
 *   POST   /api/connections/:id/test
 *   GET    /api/v1/dashboards/:id/sync-runs
 */

import type { Hono } from 'hono';
import type { AppContext, AppEnv } from '../app.js';
import { ApiError } from '../../errors.js';
import { readJsonObject } from '../body.js';
import { currentCaller, requireUser } from '../session.js';
import { requireAccess } from '../../artifacts/access.js';
import { DEFAULT_WORKSPACE_ID } from '../../workspaces/service.js';

const BODY_CAP = 32 * 1024;

export function registerConnectionRoutes(app: Hono<AppEnv>, context: AppContext): void {
  const { connections, config, workspaces, artifacts, sharing } = context;

  const isInstanceAdmin = (caller: ReturnType<typeof currentCaller>) =>
    !caller.user.hostId &&
    caller.via !== 'host' &&
    config.adminEmails.includes(caller.user.email.toLowerCase());

  const workspaceIdOf = (caller: ReturnType<typeof currentCaller>) =>
    caller.workspace?.id ?? DEFAULT_WORKSPACE_ID;

  function requireConnectionAdmin(caller: ReturnType<typeof currentCaller>) {
    if (caller.via === 'host' || caller.user.hostId) {
      throw new ApiError('forbidden', 'Host-managed accounts cannot manage data connections.');
    }
    const workspaceId = workspaceIdOf(caller);
    const admin = isInstanceAdmin(caller);
    if (!admin) {
      const role = workspaces.roleOf(workspaceId, caller.user);
      if (role !== 'admin') {
        throw new ApiError('forbidden', 'Only a workspace or instance admin can manage data connections.');
      }
    }
    return { workspaceId, isInstanceAdmin: admin };
  }

  app.get('/api/connections', requireUser, (c) => {
    const { workspaceId } = requireConnectionAdmin(currentCaller(c));
    return c.json({ connections: connections.list(workspaceId) });
  });

  app.post('/api/connections', requireUser, async (c) => {
    const caller = currentCaller(c);
    const { workspaceId, isInstanceAdmin: admin } = requireConnectionAdmin(caller);
    const body = await readJsonObject(c.req.raw, BODY_CAP);
    const created = connections.create(workspaceId, caller.user.id, body, admin);
    return c.json(created, 201);
  });

  app.patch('/api/connections/:id', requireUser, async (c) => {
    const { workspaceId } = requireConnectionAdmin(currentCaller(c));
    const body = await readJsonObject(c.req.raw, BODY_CAP);
    const updated = connections.update(workspaceId, c.req.param('id'), body);
    return c.json(updated);
  });

  app.delete('/api/connections/:id', requireUser, (c) => {
    const { workspaceId } = requireConnectionAdmin(currentCaller(c));
    connections.delete(workspaceId, c.req.param('id'));
    return c.body(null, 204);
  });

  app.post('/api/connections/:id/test', requireUser, async (c) => {
    const { workspaceId } = requireConnectionAdmin(currentCaller(c));
    const result = await connections.test(workspaceId, c.req.param('id'));
    return c.json(result);
  });

  app.get('/api/v1/dashboards/:id/sync-runs', requireUser, (c) => {
    const caller = currentCaller(c);
    const artifact = artifacts.get(c.req.param('id'));
    requireAccess(caller, sharing.accessFactsFor(artifact), 'view');
    return c.json({ runs: connections.listRuns(artifact.id, 20) });
  });
}
