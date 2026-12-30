/**
 * Sharing a folder, and finding the folders shared with you.
 *
 *   GET    /api/folders/:id/sharing                  who the folder is shared with
 *   POST   /api/folders/:id/sharing/people           share with a person
 *   DELETE /api/folders/:id/sharing/people/:email    stop
 *   POST   /api/folders/:id/sharing/domains          share with a domain
 *   DELETE /api/folders/:id/sharing/domains/:domain  stop
 *   PUT    /api/folders/:id/sharing/workspace        share with the whole workspace, or stop
 *   PUT    /api/folders/:id/sharing/public           anybody with an artifact's link, or stop
 *   PUT    /api/folders/:id/sharing/expiry           when the folder's grants stop counting
 *   GET    /api/shared-folders                       folders other people shared with me
 *
 * Changing sharing is the folder owner's alone; anybody else gets "no such
 * folder". Every change is announced as share.changed for each artifact the
 * folder covers, in the same transaction, so open live connections are
 * re-checked and webhooks hear about it exactly as for an artifact.
 */

import type { Context, Hono } from 'hono';
import { DEFAULT_SHARE_ROLE, isShareRole, isExpired, parseExpiry, type ShareRole } from '@open-artifact/shared';
import type { AppContext, AppEnv } from '../app.js';
import { actorOf, type EventPayloads } from '../../events/bus.js';
import { ApiError } from '../../errors.js';
import { nowIso } from '../../time.js';
import { requireUser, currentUser, callerOf } from '../session.js';
import { requireScope } from '../../auth/caller.js';
import { canAccess } from '../../artifacts/access.js';
import { sharedFolderEmail } from '../../mail/templates.js';
import { instanceNameFrom } from './auth.js';
import { readJsonObject } from '../body.js';
import { inArray } from 'drizzle-orm';
import { artifacts as artifactsTable } from '../../db/schema.js';

const BODY_CAP = 16 * 1024;

type ShareChange = EventPayloads['share.changed']['change'];

/**
 * Runs a change and records share.changed for every artifact it can touch,
 * all in one transaction, then runs the subscribers. Which artifacts are
 * worked out before the change (a deletion takes the folder with it) unless
 * given.
 */
export function folderAccessChange<R>(
  context: AppContext,
  c: Context<AppEnv>,
  artifactIds: string[],
  change: ShareChange,
  work: () => R,
): R {
  const committed = context.events.atomically((record) => {
    const result = work();
    for (const artifactId of artifactIds) record('share.changed', { artifactId, change }, actorOf(callerOf(c)));
    return result;
  });
  committed.dispatch();
  return committed.result;
}

export function registerFolderSharingRoutes(app: Hono<AppEnv>, context: AppContext): void {
  const { folderSharing, sharing, artifacts, config, mailer, rateLimiter } = context;

  const shareLimit = rateLimiter.middleware({
    by: 'user',
    bucket: 'share',
    limit: config.limits.sharesPerHour,
    windowSeconds: 3600,
  });

  const owned = (c: Context<AppEnv>) => folderSharing.requireOwn(currentUser(c).id, c.req.param('id')!);
  const change = <R>(c: Context<AppEnv>, folderId: string, kind: ShareChange, work: () => R): R =>
    folderAccessChange(context, c, folderSharing.coveredArtifactIds(folderId), kind, work);

  app.get('/api/folders/:id/sharing', requireUser, (c) => c.json(folderSharing.state(owned(c).id)));

  app.post('/api/folders/:id/sharing/people', requireUser, shareLimit, async (c) => {
    requireScope(callerOf(c), 'share:named');
    const user = currentUser(c);
    const folder = owned(c);
    const body = await readJsonObject(c.req.raw, BODY_CAP);
    if (typeof body.email !== 'string') throw new ApiError('validation_failed', 'email is required.');
    const email = body.email;

    const { share, isNew } = change(c, folder.id, 'person', () =>
      folderSharing.shareWithEmail(folder.id, email, user.id, roleFrom(body.role)),
    );

    if (isNew && share.notifiedAt === null) {
      const content = sharedFolderEmail({
        sharedBy: user.displayName ?? user.email,
        folderName: folder.name,
        url: `${config.baseUrl}/folder/${folder.id}`,
        instanceName: instanceNameFrom(config.baseUrl),
        recipientHasAccount: share.userId !== null,
      });
      await mailer.send({ to: share.email, subject: content.subject, text: content.text, html: content.html });
      folderSharing.markNotified(share.id);
    }
    // A mention held until this person could see a doc in the folder goes out now.
    if (isNew) {
      for (const artifactId of folderSharing.coveredArtifactIds(folder.id)) {
        context.notifications.releaseHeldFor(share.email, artifactId);
      }
    }

    return c.json({ ...folderSharing.state(folder.id), notified: isNew }, isNew ? 201 : 200);
  });

  app.delete('/api/folders/:id/sharing/people/:email', requireUser, (c) => {
    const folder = owned(c);
    const email = decodeURIComponent(c.req.param('email'));
    if (!change(c, folder.id, 'removed', () => folderSharing.unshareEmail(folder.id, email))) {
      throw new ApiError('not_found', 'That folder is not shared with that address.');
    }
    return c.json(folderSharing.state(folder.id));
  });

  app.post('/api/folders/:id/sharing/domains', requireUser, async (c) => {
    requireScope(callerOf(c), 'share:domain');
    const user = currentUser(c);
    const folder = owned(c);
    const body = await readJsonObject(c.req.raw, BODY_CAP);
    if (typeof body.domain !== 'string') throw new ApiError('validation_failed', 'domain is required.');
    const domain = body.domain;
    const { isNew } = change(c, folder.id, 'domain', () =>
      folderSharing.shareWithDomain(folder.id, domain, user.id, roleFrom(body.role)),
    );
    return c.json(folderSharing.state(folder.id), isNew ? 201 : 200);
  });

  app.delete('/api/folders/:id/sharing/domains/:domain', requireUser, (c) => {
    const folder = owned(c);
    const domain = decodeURIComponent(c.req.param('domain'));
    if (!change(c, folder.id, 'domain', () => folderSharing.unshareDomain(folder.id, domain))) {
      throw new ApiError('not_found', 'That folder is not shared with that domain.');
    }
    return c.json(folderSharing.state(folder.id));
  });

  app.put('/api/folders/:id/sharing/workspace', requireUser, async (c) => {
    requireScope(callerOf(c), 'share:workspace');
    const folder = owned(c);
    const body = await readJsonObject(c.req.raw, BODY_CAP);
    let role: ShareRole | null;
    if (body.role === null) role = null;
    else if (isShareRole(body.role)) role = body.role;
    else {
      throw new ApiError(
        'validation_failed',
        'role must be "viewer", "commenter", "editor", or null to stop sharing with the workspace.',
      );
    }
    change(c, folder.id, 'other', () => folderSharing.shareWithWorkspace(folder.id, role));
    return c.json(folderSharing.state(folder.id));
  });

  app.put('/api/folders/:id/sharing/public', requireUser, async (c) => {
    requireScope(callerOf(c), 'share:public');
    const folder = owned(c);
    const body = await readJsonObject(c.req.raw, BODY_CAP);
    if (typeof body.isPublic !== 'boolean') {
      throw new ApiError('validation_failed', 'isPublic is required and must be true or false.');
    }
    const isPublic = body.isPublic;
    change(c, folder.id, 'public', () => folderSharing.setPublic(folder.id, isPublic));
    return c.json(folderSharing.state(folder.id));
  });

  app.put('/api/folders/:id/sharing/expiry', requireUser, async (c) => {
    const folder = owned(c);
    const body = await readJsonObject(c.req.raw, BODY_CAP);
    if (typeof body.expiresIn !== 'string') {
      throw new ApiError('validation_failed', 'expiresIn is required: a duration like "24h" or "30d", or "forever".');
    }
    const spec = parseExpiry(body.expiresIn);
    if (!spec) {
      throw new ApiError('validation_failed', `"${body.expiresIn}" is not a duration. Give one like "12h", "30d", or "forever".`);
    }
    change(c, folder.id, 'expiry', () => folderSharing.setExpiry(folder.id, spec));
    return c.json(folderSharing.state(folder.id));
  });

  /**
   * Folders other people shared with me, with the artifacts in them that I
   * can open. Each artifact is checked the usual way, so one whose own link
   * has expired, or a sensitive dashboard, is left out.
   */
  app.get('/api/shared-folders', requireUser, (c) => {
    const user = currentUser(c);
    const caller = callerOf(c);
    const starred = artifacts.starredArtifactIdsFor(user.id);
    const listing = folderSharing.sharedWith(user, caller.workspace?.id);

    const owners = new Map<string, { name: string | null; email: string | null }>();
    const ownerOf = (id: string) => {
      if (!owners.has(id)) {
        const found = context.auth.findUserById(id);
        owners.set(id, { name: found?.displayName ?? null, email: found?.email ?? null });
      }
      return owners.get(id)!;
    };

    const items: typeof listing.items = [];
    const reachable = [];
    const rows = new Map(
      (listing.items.length === 0
        ? []
        : context.database.db
            .select()
            .from(artifactsTable)
            .where(inArray(artifactsTable.id, listing.items.map((item) => item.artifactId)))
            .all()
      ).map((row) => [row.id, row]),
    );
    for (const item of listing.items) {
      const artifact = rows.get(item.artifactId);
      if (!artifact || isExpired(artifact.expiresAt, nowIso())) continue;
      if (!canAccess(caller, sharing.accessFactsFor(artifact), 'view')) continue;
      items.push(item);
      const owner = ownerOf(artifact.ownerId);
      reachable.push({
        id: artifact.id,
        slug: artifact.slug,
        ownerId: artifact.ownerId,
        ownerName: owner.name,
        ownerEmail: owner.email,
        type: artifact.type,
        title: artifact.title,
        version: artifact.currentVersion,
        url: `${config.baseUrl}/a/${artifact.slug}`,
        starred: starred.has(artifact.id),
        createdAt: artifact.createdAt,
        updatedAt: artifact.updatedAt,
      });
    }

    return c.json({
      folders: listing.folders.map((folder) => {
        const owner = ownerOf(folder.ownerId);
        return { ...folder, ownerName: owner.name, ownerEmail: owner.email };
      }),
      items,
      artifacts: reachable,
    });
  });
}

function roleFrom(value: unknown): ShareRole {
  return value === undefined ? DEFAULT_SHARE_ROLE : (value as ShareRole);
}
