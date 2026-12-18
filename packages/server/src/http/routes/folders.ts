/**
 * A person's own folders, and filing artifacts into them.
 *
 * Every route needs a signed-in person and touches only their folders. Filing
 * needs only that they can open the artifact: a folder is a bookmark with a
 * place to live, and grants nothing.
 */

import type { Hono } from 'hono';
import type { AppContext, AppEnv } from '../app.js';
import { requireUser, currentUser, callerOf } from '../session.js';
import { readJsonObject } from '../body.js';
import { requireAccess } from '../../artifacts/access.js';
import { ApiError } from '../../errors.js';

/** Folder bodies are a handful of short fields. */
const FOLDER_BODY_CAP = 16 * 1024;

export function registerFolderRoutes(app: Hono<AppEnv>, context: AppContext): void {
  const { folders, artifacts, sharing } = context;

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
    return c.json(folders.update(currentUser(c).id, c.req.param('id'), body));
  });

  app.delete('/api/folders/:id', requireUser, (c) => {
    folders.delete(currentUser(c).id, c.req.param('id'));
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
    folders.file(user.id, artifact.id, body.folderId, body.position);
    return c.json({ folderId: folders.folderOf(user.id, artifact.id) });
  });
}
