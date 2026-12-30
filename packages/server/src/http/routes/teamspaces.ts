/**
 * Sidebar Teamspaces REST API.
 *
 *   GET    /api/teamspaces                          mine in the current workspace (with folders & artifacts)
 *   POST   /api/teamspaces                          create a Teamspace (caller becomes admin)
 *   PATCH  /api/teamspaces/:id                      update name, icon, color, defaultRole, autoJoinDomain, allowPublic
 *   DELETE /api/teamspaces/:id                      delete a Teamspace (unfiles artifacts cleanly)
 *   GET    /api/teamspaces/:id/members              list explicit members & pending invites
 *   POST   /api/teamspaces/:id/members              add / invite a member by email
 *   PUT    /api/teamspaces/:id/members/:memberId    update a member's role
 *   DELETE /api/teamspaces/:id/members/:memberId    remove a member (or leave)
 *   POST   /api/teamspaces/:id/folders              create a subfolder inside the Teamspace
 *   PATCH  /api/teamspaces/:id/folders/:folderId    rename / move / recolor a subfolder
 *   DELETE /api/teamspaces/:id/folders/:folderId    delete a subfolder (moves its artifacts to Teamspace root)
 *   PUT    /api/artifacts/:id/teamspace             move an artifact into or out of a Teamspace
 */

import type { Context, Hono } from 'hono';
import { DEFAULT_SHARE_ROLE, parseExpiry, type ShareRole } from '@open-artifact/shared';
import type { AppContext, AppEnv } from '../app.js';
import { ApiError, notFound } from '../../errors.js';
import { readJsonObject } from '../body.js';
import { currentCaller, requireUser } from '../session.js';
import { requireScope, requireTypeGrant, type Caller } from '../../auth/caller.js';
import { DEFAULT_WORKSPACE_ID } from '../../workspaces/service.js';
import { sharedFolderEmail, teamspaceInviteEmail } from '../../mail/templates.js';
import { folderAccessChange } from './folder-sharing.js';

const BODY_CAP = 32 * 1024;

function instanceNameFrom(baseUrl: string): string {
  try {
    return new URL(baseUrl).host;
  } catch {
    return baseUrl;
  }
}

export function registerTeamspaceRoutes(app: Hono<AppEnv>, context: AppContext): void {
  const { teamspaces, config, mailer, rateLimiter } = context;

  const shareLimit = rateLimiter.middleware({
    by: 'user',
    bucket: 'share',
    limit: config.limits.sharesPerHour,
    windowSeconds: 3600,
  });

  async function sendInviteEmail(
    inviter: { displayName: string | null; email: string },
    teamspaceName: string,
    recipient: { email: string; userId: string | null },
  ): Promise<boolean> {
    if (recipient.email.toLowerCase() === inviter.email.toLowerCase()) return false;
    const content = teamspaceInviteEmail({
      invitedBy: inviter.displayName ?? inviter.email,
      teamspaceName,
      url: `${config.baseUrl}/`,
      instanceName: instanceNameFrom(config.baseUrl),
      recipientHasAccount: recipient.userId !== null,
    });
    await mailer.send({
      to: recipient.email,
      subject: content.subject,
      text: content.text,
      html: content.html,
    });
    return true;
  }

  const isInstanceAdmin = (caller: Caller) =>
    !!caller.user && !caller.user.hostId && caller.via !== 'host' && config.adminEmails.includes(caller.user.email.toLowerCase());

  const workspaceIdOf = (caller: Caller) => caller.workspace?.id ?? DEFAULT_WORKSPACE_ID;

  function memberTeamspace(c: Context<AppEnv>) {
    const caller = currentCaller(c);
    const id = c.req.param('id') ?? '';
    const ts = teamspaces.find(id);
    if (!ts || ts.workspaceId !== workspaceIdOf(caller)) throw notFound('teamspace');
    const role = teamspaces.roleOf(id, caller.user);
    if (!role && !isInstanceAdmin(caller)) throw notFound('teamspace');
    return { caller, ts, role };
  }

  function adminTeamspace(c: Context<AppEnv>) {
    const found = memberTeamspace(c);
    if (found.role !== 'admin' && !isInstanceAdmin(found.caller)) {
      throw new ApiError('forbidden', `Only an admin of "${found.ts.name}" can do that.`);
    }
    requireScope(found.caller, 'settings:write');
    return found;
  }

  function editorOrAdminTeamspace(c: Context<AppEnv>) {
    const found = memberTeamspace(c);
    if (found.role !== 'admin' && found.role !== 'editor' && !isInstanceAdmin(found.caller)) {
      throw new ApiError('forbidden', `Only editors or admins of "${found.ts.name}" can share folders.`);
    }
    return found;
  }

  // -------------------------------------------------------------------------
  // Teamspace CRUD & Listing
  // -------------------------------------------------------------------------

  app.get('/api/teamspaces', requireUser, (c) => {
    const caller = currentCaller(c);
    teamspaces.claimPendingInvites(caller.user);
    return c.json(teamspaces.listForUser(caller.user, workspaceIdOf(caller)));
  });

  app.post('/api/teamspaces', requireUser, async (c) => {
    const caller = currentCaller(c);
    if (caller.via === 'host' || caller.user.hostId) {
      throw new ApiError('forbidden', 'Host-managed accounts cannot create Teamspaces.');
    }
    requireScope(caller, 'settings:write');
    const body = await readJsonObject(c.req.raw, BODY_CAP);
    const created = teamspaces.create(caller.user, body, workspaceIdOf(caller), isInstanceAdmin(caller));
    for (const member of teamspaces.members(created.id)) {
      await sendInviteEmail(caller.user, created.name, member);
    }
    return c.json(created, 201);
  });

  app.patch('/api/teamspaces/:id', requireUser, async (c) => {
    const { caller, ts } = adminTeamspace(c);
    const body = await readJsonObject(c.req.raw, BODY_CAP);
    const updated = teamspaces.update(ts.id, caller.user, body, isInstanceAdmin(caller));
    context.realtime.revalidate();
    return c.json(updated);
  });

  app.delete('/api/teamspaces/:id', requireUser, (c) => {
    const { caller, ts } = adminTeamspace(c);
    teamspaces.delete(ts.id, caller.user, isInstanceAdmin(caller));
    context.realtime.revalidate();
    return c.body(null, 204);
  });

  // -------------------------------------------------------------------------
  // Members
  // -------------------------------------------------------------------------

  app.get('/api/teamspaces/:id/members', requireUser, (c) => {
    const { ts } = memberTeamspace(c);
    return c.json({ teamspaceId: ts.id, members: teamspaces.members(ts.id) });
  });

  app.post('/api/teamspaces/:id/members', requireUser, shareLimit, async (c) => {
    const { caller, ts } = adminTeamspace(c);
    const body = await readJsonObject(c.req.raw, BODY_CAP);
    const result = teamspaces.addMember(ts.id, body.email, body.role);
    const notified = result.isNew ? await sendInviteEmail(caller.user, ts.name, result.member) : false;
    return c.json({ teamspaceId: ts.id, member: result.member, members: result.members, notified }, result.isNew ? 201 : 200);
  });

  app.put('/api/teamspaces/:id/members/:memberId', requireUser, async (c) => {
    const { ts } = adminTeamspace(c);
    const body = await readJsonObject(c.req.raw, BODY_CAP);
    const members = teamspaces.updateMemberRole(ts.id, c.req.param('memberId'), body.role);
    context.realtime.revalidate();
    return c.json({ teamspaceId: ts.id, members });
  });

  app.delete('/api/teamspaces/:id/members/:memberId', requireUser, (c) => {
    const { caller, ts, role } = memberTeamspace(c);
    const memberId = c.req.param('memberId');
    const currentMembers = teamspaces.members(ts.id);
    const target = currentMembers.find((m) => m.id === memberId);
    if (!target) throw notFound('member');
    const isSelf = target.userId === caller.user.id;
    if (!isSelf && role !== 'admin' && !isInstanceAdmin(caller)) {
      throw new ApiError('forbidden', `Only an admin of "${ts.name}" can remove members.`);
    }
    if (!isSelf) requireScope(caller, 'settings:write');
    const result = teamspaces.removeMember(ts.id, memberId);
    context.realtime.revalidate();
    return c.json({ teamspaceId: ts.id, members: result.members });
  });

  // -------------------------------------------------------------------------
  // Subfolders
  // -------------------------------------------------------------------------

  app.post('/api/teamspaces/:id/folders', requireUser, async (c) => {
    const { caller, ts } = memberTeamspace(c);
    requireScope(caller, 'artifacts:write');
    const body = await readJsonObject(c.req.raw, BODY_CAP);
    const folder = teamspaces.createFolder(ts.id, caller.user, body);
    return c.json(folder, 201);
  });

  app.patch('/api/teamspaces/:id/folders/:folderId', requireUser, async (c) => {
    const { caller, ts } = memberTeamspace(c);
    requireScope(caller, 'artifacts:write');
    const body = await readJsonObject(c.req.raw, BODY_CAP);
    const folder = teamspaces.updateFolder(ts.id, c.req.param('folderId'), caller.user, body);
    return c.json(folder);
  });

  app.delete('/api/teamspaces/:id/folders/:folderId', requireUser, (c) => {
    const { caller, ts } = memberTeamspace(c);
    requireScope(caller, 'artifacts:write');
    teamspaces.deleteFolder(ts.id, c.req.param('folderId'), caller.user);
    return c.body(null, 204);
  });

  app.post('/api/teamspaces/:id/folders/:folderId/move', requireUser, async (c) => {
    const { caller, ts } = memberTeamspace(c);
    requireScope(caller, 'artifacts:write');
    const body = await readJsonObject(c.req.raw, BODY_CAP);
    const targetTeamspaceId =
      body.targetTeamspaceId === null || body.targetTeamspaceId === ''
        ? null
        : typeof body.targetTeamspaceId === 'string'
          ? body.targetTeamspaceId
          : undefined;
    if (targetTeamspaceId === undefined) {
      throw new ApiError('validation_failed', 'targetTeamspaceId must be a Teamspace id or null.');
    }
    const targetParentId =
      body.targetParentId === undefined || body.targetParentId === null || body.targetParentId === ''
        ? null
        : typeof body.targetParentId === 'string'
          ? body.targetParentId
          : null;
    const moved = teamspaces.moveTeamspaceFolder(ts.id, c.req.param('folderId'), caller.user, {
      targetTeamspaceId,
      targetParentId,
    });
    context.realtime.revalidate();
    return c.json(moved);
  });

  app.post('/api/folders/:id/move-to-teamspace', requireUser, async (c) => {
    const caller = currentCaller(c);
    requireScope(caller, 'artifacts:write');
    const body = await readJsonObject(c.req.raw, BODY_CAP);
    if (typeof body.teamspaceId !== 'string' || !body.teamspaceId.trim()) {
      throw new ApiError('validation_failed', 'teamspaceId is required.');
    }
    const parentFolderId =
      body.parentFolderId === undefined || body.parentFolderId === null || body.parentFolderId === ''
        ? null
        : typeof body.parentFolderId === 'string'
          ? body.parentFolderId
          : null;
    const destTs = teamspaces.find(body.teamspaceId.trim());
    if (!destTs || destTs.workspaceId !== workspaceIdOf(caller)) {
      throw notFound('teamspace');
    }
    const moved = teamspaces.movePersonalFolderToTeamspace(c.req.param('id'), caller.user, {
      teamspaceId: destTs.id,
      parentFolderId,
    });
    context.realtime.revalidate();
    return c.json(moved);
  });

  // -------------------------------------------------------------------------
  // Moving Artifacts Into / Out of a Teamspace
  // -------------------------------------------------------------------------

  app.put('/api/artifacts/:id/teamspace', requireUser, async (c) => {
    const caller = currentCaller(c);
    requireScope(caller, 'artifacts:write');
    const body = await readJsonObject(c.req.raw, BODY_CAP);
    const teamspaceId =
      body.teamspaceId === null || body.teamspaceId === ''
        ? null
        : typeof body.teamspaceId === 'string'
          ? body.teamspaceId
          : null;
    if (body.teamspaceId !== null && body.teamspaceId !== '' && typeof body.teamspaceId !== 'string') {
      throw new ApiError('validation_failed', 'teamspaceId must be a Teamspace id or null.');
    }
    const folderId =
      body.folderId === undefined || body.folderId === null || body.folderId === ''
        ? null
        : typeof body.folderId === 'string'
          ? body.folderId
          : null;
    const artifact = context.artifacts.get(c.req.param('id'));
    if (caller.workspace && context.artifacts.workspaceOf(artifact.id) !== caller.workspace.id) {
      throw notFound('artifact');
    }
    requireTypeGrant(caller, artifact.type, 'write');
    if (teamspaceId !== null) {
      const destTs = teamspaces.find(teamspaceId);
      if (!destTs || destTs.workspaceId !== workspaceIdOf(caller)) {
        throw notFound('teamspace');
      }
    }
    const moved = teamspaces.moveArtifact(artifact.id, caller.user, { teamspaceId, folderId });
    context.realtime.revalidate();
    return c.json(moved);
  });

  // -------------------------------------------------------------------------
  // Teamspace Folder Sharing
  // -------------------------------------------------------------------------

  const { folderSharing } = context;

  app.get('/api/teamspaces/:id/folders/:folderId/sharing', requireUser, (c) => {
    const { ts } = editorOrAdminTeamspace(c);
    const folderId = c.req.param('folderId')!;
    return c.json(folderSharing.teamspaceFolderState(ts.id, folderId));
  });

  app.post('/api/teamspaces/:id/folders/:folderId/sharing/people', requireUser, shareLimit, async (c) => {
    const { caller, ts } = editorOrAdminTeamspace(c);
    requireScope(caller, 'share:named');
    const folderId = c.req.param('folderId')!;
    const folder = folderSharing.requireTeamspaceFolder(ts.id, folderId);
    const body = await readJsonObject(c.req.raw, BODY_CAP);
    if (typeof body.email !== 'string') throw new ApiError('validation_failed', 'email is required.');
    const role = (body.role === undefined ? DEFAULT_SHARE_ROLE : body.role) as ShareRole;

    const covered = folderSharing.teamspaceFolderCoveredArtifactIds(ts.id, folder.id);
    const { share, isNew } = folderAccessChange(context, c, covered, 'person', () =>
      folderSharing.shareTeamspaceFolderWithEmail(ts.id, folder.id, body.email as string, caller.user.id, role),
    );
    context.realtime.revalidate();

    if (isNew && share.notifiedAt === null) {
      const content = sharedFolderEmail({
        sharedBy: caller.user.displayName ?? caller.user.email,
        folderName: folder.name,
        url: `${config.baseUrl}/folder/${folder.id}`,
        instanceName: instanceNameFrom(config.baseUrl),
        recipientHasAccount: share.userId !== null,
      });
      await mailer.send({ to: share.email, subject: content.subject, text: content.text, html: content.html });
      folderSharing.markTeamspaceFolderNotified(share.id);
    }
    if (isNew) {
      for (const artifactId of covered) {
        context.notifications.releaseHeldFor(share.email, artifactId);
      }
    }

    return c.json({ ...folderSharing.teamspaceFolderState(ts.id, folder.id), notified: isNew }, isNew ? 201 : 200);
  });

  app.delete('/api/teamspaces/:id/folders/:folderId/sharing/people/:email', requireUser, (c) => {
    const { ts } = editorOrAdminTeamspace(c);
    const folderId = c.req.param('folderId')!;
    const email = decodeURIComponent(c.req.param('email')!);
    const covered = folderSharing.teamspaceFolderCoveredArtifactIds(ts.id, folderId);
    const removed = folderAccessChange(context, c, covered, 'person', () =>
      folderSharing.unshareTeamspaceFolderEmail(ts.id, folderId, email),
    );
    if (!removed) throw new ApiError('not_found', 'That folder is not shared with that address.');
    context.realtime.revalidate();
    return c.json(folderSharing.teamspaceFolderState(ts.id, folderId));
  });

  app.post('/api/teamspaces/:id/folders/:folderId/sharing/domains', requireUser, shareLimit, async (c) => {
    const { caller, ts } = editorOrAdminTeamspace(c);
    requireScope(caller, 'share:domain');
    const folderId = c.req.param('folderId')!;
    const body = await readJsonObject(c.req.raw, BODY_CAP);
    if (typeof body.domain !== 'string') throw new ApiError('validation_failed', 'domain is required.');
    const role = (body.role === undefined ? DEFAULT_SHARE_ROLE : body.role) as ShareRole;
    const covered = folderSharing.teamspaceFolderCoveredArtifactIds(ts.id, folderId);
    const { isNew } = folderAccessChange(context, c, covered, 'domain', () =>
      folderSharing.shareTeamspaceFolderWithDomain(ts.id, folderId, body.domain as string, caller.user.id, role),
    );
    context.realtime.revalidate();
    return c.json(folderSharing.teamspaceFolderState(ts.id, folderId), isNew ? 201 : 200);
  });

  app.delete('/api/teamspaces/:id/folders/:folderId/sharing/domains/:domain', requireUser, (c) => {
    const { ts } = editorOrAdminTeamspace(c);
    const folderId = c.req.param('folderId')!;
    const domain = decodeURIComponent(c.req.param('domain')!);
    const covered = folderSharing.teamspaceFolderCoveredArtifactIds(ts.id, folderId);
    const removed = folderAccessChange(context, c, covered, 'domain', () =>
      folderSharing.unshareTeamspaceFolderDomain(ts.id, folderId, domain),
    );
    if (!removed) throw new ApiError('not_found', 'That folder is not shared with that domain.');
    context.realtime.revalidate();
    return c.json(folderSharing.teamspaceFolderState(ts.id, folderId));
  });

  app.put('/api/teamspaces/:id/folders/:folderId/sharing/public', requireUser, async (c) => {
    const { caller, ts } = editorOrAdminTeamspace(c);
    requireScope(caller, 'share:public');
    const folderId = c.req.param('folderId')!;
    const body = await readJsonObject(c.req.raw, BODY_CAP);
    if (typeof body.isPublic !== 'boolean') {
      throw new ApiError('validation_failed', 'isPublic is required and must be true or false.');
    }
    const covered = folderSharing.teamspaceFolderCoveredArtifactIds(ts.id, folderId);
    folderAccessChange(context, c, covered, 'public', () =>
      folderSharing.setTeamspaceFolderPublic(ts.id, folderId, body.isPublic as boolean),
    );
    context.realtime.revalidate();
    return c.json(folderSharing.teamspaceFolderState(ts.id, folderId));
  });

  app.put('/api/teamspaces/:id/folders/:folderId/sharing/expiry', requireUser, async (c) => {
    const { ts } = editorOrAdminTeamspace(c);
    const folderId = c.req.param('folderId')!;
    const body = await readJsonObject(c.req.raw, BODY_CAP);
    if (typeof body.expiresIn !== 'string') {
      throw new ApiError('validation_failed', 'expiresIn is required: a duration like "24h" or "30d", or "forever".');
    }
    const spec = parseExpiry(body.expiresIn);
    if (!spec) {
      throw new ApiError('validation_failed', `"${body.expiresIn}" is not a duration. Give one like "12h", "30d", or "forever".`);
    }
    const covered = folderSharing.teamspaceFolderCoveredArtifactIds(ts.id, folderId);
    folderAccessChange(context, c, covered, 'expiry', () =>
      folderSharing.setTeamspaceFolderExpiry(ts.id, folderId, spec),
    );
    context.realtime.revalidate();
    return c.json(folderSharing.teamspaceFolderState(ts.id, folderId));
  });
}
