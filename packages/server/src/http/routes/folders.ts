/**
 * A person's own folders, and filing artifacts into them.
 *
 * Every route needs a signed-in person and touches only their folders. Filing
 * needs only that they can open the artifact. A folder grants nothing until
 * its owner shares it (routes/folder-sharing.ts); once one is shared, moving
 * or deleting it, or filing into or out of it, changes who reaches what, so
 * those changes are announced as share.changed for the artifacts they touch.
 */

import type { Hono } from 'hono';
import type { AppContext, AppEnv } from '../app.js';
import { requireUser, currentUser, callerOf } from '../session.js';
import { readJsonObject } from '../body.js';
import { requireAccess } from '../../artifacts/access.js';
import { ApiError } from '../../errors.js';
import { folderAccessChange } from './folder-sharing.js';

/** Folder bodies are a handful of short fields. */
const FOLDER_BODY_CAP = 16 * 1024;

export function registerFolderRoutes(app: Hono<AppEnv>, context: AppContext): void {
  const { folders, artifacts, sharing, folderSharing } = context;

  // Each workspace has its own folders; these are the ones in the caller's.
  app.get('/api/folders', requireUser, (c) => c.json(folders.list(currentUser(c).id, callerOf(c).workspace?.id)));

  app.post('/api/folders', requireUser, async (c) => {
    const body = await readJsonObject(c.req.raw, FOLDER_BODY_CAP);
    const workspaceId = callerOf(c).workspace?.id;
    return c.json(
      workspaceId ? folders.create(currentUser(c).id, body, workspaceId) : folders.create(currentUser(c).id, body),
      201,
    );
  });

  app.patch('/api/folders/:id', requireUser, async (c) => {
    const body = await readJsonObject(c.req.raw, FOLDER_BODY_CAP);
    const user = currentUser(c);
    const folderId = c.req.param('id');
    // A move can take a folder into or out of a shared one.
    if (body.parentId !== undefined) {
      const before = folderSharing.requireOwn(user.id, folderId);
      const newParent = typeof body.parentId === 'string' ? body.parentId : null;
      if (before.parentId !== newParent && (folderSharing.affectsAccess(folderId) || folderSharing.affectsAccess(newParent))) {
        const touched = folderSharing.coveredArtifactIds(folderId);
        return c.json(folderAccessChange(context, c, touched, 'other', () => folders.update(user.id, folderId, body)));
      }
    }
    return c.json(folders.update(user.id, folderId, body));
  });

  app.delete('/api/folders/:id', requireUser, (c) => {
    const user = currentUser(c);
    const folderId = c.req.param('id');
    const touched = folderSharing.affectsAccess(folderSharing.requireOwn(user.id, folderId).id)
      ? folderSharing.coveredArtifactIds(folderId)
      : [];
    folderAccessChange(context, c, touched, 'removed', () => folders.delete(user.id, folderId));
    return c.body(null, 204);
  });

  /** File an artifact into one of your folders, move it, or unfile it with folderId null. */
  app.put('/api/artifacts/:id/folder', requireUser, async (c) => {
    const user = currentUser(c);
    const artifact = artifacts.get(c.req.param('id'));
    requireAccess(callerOf(c), sharing.accessFactsFor(artifact), 'view');

    const body = await readJsonObject(c.req.raw, FOLDER_BODY_CAP);
    if (body.folderId !== null && typeof body.folderId !== 'string') {
      throw new ApiError('validation_failed', 'folderId must be one of your folder ids, or null to unfile.');
    }
    const folderId = body.folderId;
    // Only the owner's filing carries a folder's sharing, so only theirs can change access.
    const before = folders.folderOf(user.id, artifact.id);
    const touched =
      artifact.ownerId === user.id && before !== folderId && (folderSharing.affectsAccess(before) || folderSharing.affectsAccess(folderId))
        ? [artifact.id]
        : [];
    folderAccessChange(context, c, touched, 'other', () => folders.file(user.id, artifact.id, folderId, body.position));
    return c.json({ folderId: folders.folderOf(user.id, artifact.id) });
  });
}
