/**
 * The artifact API. This is the product's contract: the CLI, the skill, the web
 * app and any third-party client all go through these endpoints.
 *
 * Every route that names an artifact loads it and then asks artifacts/access.ts
 * whether this caller may do this thing. No handler decides that for itself.
 */

import type { Hono } from 'hono';
import type { AppContext, AppEnv } from '../app.js';
import { ApiError } from '../../errors.js';
import { requireUser, currentUser, callerOf, currentCaller } from '../session.js';
import { requireScope, requireTypeGrant } from '../../auth/caller.js';
import { contentFor, driverFor } from '../../types/registry.js';
import { actorOf } from '../../events/bus.js';
import { readJsonObject, jsonBodyCap } from '../body.js';
import { requireAccess, canAccess, accessReason } from '../../artifacts/access.js';
import { readerFacts } from '../reader-pass.js';
import type { ArtifactDetail, ArtifactSummary } from '../../artifacts/service.js';

export function registerArtifactRoutes(app: Hono<AppEnv>, context: AppContext): void {
  const { artifacts, sharing, config , rateLimiter } = context;

  // Refuse an enormous body before it is buffered, rather than after. The size
  // check on parsed content cannot protect the process it already filled.
  const bodyCap = jsonBodyCap(config.maxArtifactBytes);

  // The commonest failure this product will ever see is an agent retrying a
  // failing publish in a loop. Counted per person, per hour.
  const publishLimit = rateLimiter.middleware({
    by: 'user',
    bucket: 'publish',
    limit: config.limits.publishesPerHour,
    windowSeconds: 3600,
  });

  /** Publish a new artifact. It belongs to whoever published it. */
  app.post('/api/artifacts', requireUser, publishLimit, async (c) => {
    const body = await readJsonObject(c.req.raw, bodyCap);
    const caller = currentCaller(c);
    const type = requireString(body, 'type');
    requireScope(caller, 'artifacts:write');
    requireTypeGrant(caller, type, 'write');
    const teamspaceId = optionalString(body, 'teamspaceId') ?? null;
    const teamspaceFolderId = optionalString(body, 'teamspaceFolderId') ?? null;
    const workspaceId = caller.workspace?.id ?? null;
    if (teamspaceId) {
      const ts = context.teamspaces.get(teamspaceId);
      if (workspaceId && ts.workspaceId !== workspaceId) {
        throw new ApiError('validation_failed', 'Teamspace does not belong to the active workspace.');
      }
      if (!context.teamspaces.canEdit(context.teamspaces.roleOf(ts.id, caller.user))) {
        throw new ApiError('forbidden', 'Only Teamspace editors and admins can create artifacts here.');
      }
    }
    const created = artifacts.create({
      ownerId: currentUser(c).id,
      type,
      content: requireString(body, 'content'),
      title: optionalString(body, 'title'),
      // It lands in the workspace the caller is working in.
      workspaceId,
      teamspaceId,
      teamspaceFolderId: teamspaceId ? teamspaceFolderId : null,
      actor: actorOf(caller),
    });
    return c.json(withUrl(created, config.baseUrl), 201);
  });

  /**
   * Read one artifact by the slug in its URL.
   *
   * The viewer has a slug, not an id, and needs to know who published it to say
   * so in the title bar. Registered before /api/artifacts/:id so "by-slug" is
   * never mistaken for an artifact id.
   */
  app.get('/api/artifacts/by-slug/:slug', (c) => {
    const artifact = artifacts.getBySlug(c.req.param('slug'));
    const owner = context.auth.findUserById(artifact.ownerId);
    const facts = readerFacts(c, context, artifact);
    const caller = callerOf(c);
    const principal = caller.user;

    try {
      requireAccess(caller, facts, 'view');
    } catch (error) {
      // A link that asks readers to verify: enough to draw the gate, and none of
      // the content. The title and owner are what the link already announces.
      if (error instanceof ApiError && error.code === 'forbidden' && error.details?.verification) {
        throw new ApiError('forbidden', error.message, {
          ...error.details,
          title: artifact.title,
          ownerName: owner?.displayName ?? null,
        });
      }
      // An expired link is refused with enough to render the page that says so:
      // what it was, who shared it, when it ended. Everything here was already
      // visible to this person while the link worked — they are only ever told
      // it expired if they could have opened it before.
      if (error instanceof ApiError && error.code === 'gone') {
        throw new ApiError('gone', error.message, {
          expiredAt: artifact.expiresAt,
          title: artifact.title,
          ownerName: owner?.displayName ?? null,
          ownerEmail: owner?.email ?? null,
          // Asking for it back files a request against the owner, which needs an
          // account to file it as. A signed-out reader is told to sign in first.
          canRequestAccess: principal !== null,
        });
      }
      throw error;
    }

    // A read of a verified-only link counts toward the owner's readers log.
    const readsAsPublic = accessReason(caller, facts) === 'public';
    const isReader = readsAsPublic && facts.requireVerification === true;
    if (isReader) {
      const email = facts.verifiedReaderEmail ?? principal?.email ?? null;
      if (email) context.readers.recordOpen(artifact.id, email.toLowerCase());
    }

    const metaOnly = c.req.query('fields') === 'meta';
    const artifactPayload = metaOnly
      ? withUrl(withoutContent(artifact), config.baseUrl)
      : withUrl({ ...artifact, content: contentFor(artifact, canAccess(caller, facts, 'comment')) }, config.baseUrl);

    return c.json({
      ...artifactPayload,
      // How this reader should be shown it. Copy discouragement applies to
      // everybody but the owner and the people it is shared with.
      reading: {
        protected: facts.requireVerification === true && facts.isPublic,
        blockCopy: readsAsPublic && sharedReading(artifact.id, context),
      },
      ownerName: owner?.displayName ?? null,
      ownerEmail: owner?.email ?? null,
      // A signed-out reader of a public artifact has no account to hold a star,
      // so it is simply not starred for them.
      starred: principal ? artifacts.isStarredBy(principal.id, artifact.id) : false,
      // What this reader may do, answered here rather than left for the client
      // to work out. It cannot work it out: seeing who an artifact is shared
      // with is itself something only the owner may do.
      youMay: {
        comment: canAccess(caller, facts, 'comment'),
        edit: canAccess(caller, facts, 'edit'),
        manage: canAccess(caller, facts, 'manage'),
      },
    });
  });

  /** Read one artifact, including its content. */
  app.get('/api/artifacts/:id', (c) => {
    const artifact = artifacts.get(c.req.param('id'));
    const facts = readerFacts(c, context, artifact);
    requireAccess(callerOf(c), facts, 'view');
    return c.json(withUrl({ ...artifact, content: contentFor(artifact, canAccess(callerOf(c), facts, 'comment')) }, config.baseUrl));
  });

  /** Everything I published, newest change first. */
  app.get('/api/artifacts', requireUser, (c) => {
    const userId = currentUser(c).id;
    const starred = artifacts.starredArtifactIdsFor(userId);
    const owned = artifacts.listOwnedBy(userId, callerOf(c).workspace?.id);
    const sharedIds = sharing.sharedArtifactIds(owned.map((artifact) => artifact.id));
    return c.json({
      artifacts: owned.map((artifact) => ({
        ...withUrl(artifact, config.baseUrl),
        starred: starred.has(artifact.id),
        shared: artifact.isPublic === 1 || sharedIds.has(artifact.id),
      })),
    });
  });

  /** Replace an artifact's content. The URL stays the same. */
  app.put('/api/artifacts/:id', requireUser, publishLimit, async (c) => {
    const artifact = artifacts.get(c.req.param('id'));
    requireAccess(currentCaller(c), sharing.accessFactsFor(artifact), 'manage');
    // A locked page is read-only for everyone, owner included, on every path.
    if (driverFor(artifact.type).pages) context.pages.requireUnlocked(artifact.id);

    const body = await readJsonObject(c.req.raw, bodyCap);
    const updated = artifacts.update(artifact.id, {
      content: requireString(body, 'content'),
      type: optionalString(body, 'type'),
      title: optionalString(body, 'title'),
      baseVersion: requireInteger(body, 'baseVersion'),
      actor: actorOf(currentCaller(c)),
    });

    // Every anchored comment is re-checked against the new content. Ones whose
    // passage survived keep their place; ones whose passage is gone become
    // document-level and are marked, rather than being moved to whatever text
    // now sits where they used to point.
    const lost = context.comments.relocateAll(updated.id, updated.content, updated.type);
    if (lost > 0) {
      c.get('logger')?.info('comment anchors lost their place', { artifactId: updated.id, lost });
    }

    return c.json(withUrl(updated, config.baseUrl));
  });

  /**
   * Delete an artifact and everything attached to it. Requires an explicit
   * confirm flag: an agent should never delete someone's work by getting a URL
   * slightly wrong.
   */
  app.delete('/api/artifacts/:id', requireUser, (c) => {
    requireScope(callerOf(c), 'artifacts:delete');
    const artifact = artifacts.get(c.req.param('id'));
    requireAccess(currentCaller(c), sharing.accessFactsFor(artifact), 'manage');
    requireTypeGrant(currentCaller(c), artifact.type, 'delete');

    if (c.req.query('confirm') !== 'true') {
      throw new ApiError(
        'validation_failed',
        'Deleting is permanent. Repeat the request with ?confirm=true to go ahead.',
      );
    }
    const actor = actorOf(currentCaller(c));
    // Announces artifact.deleted; open live connections close (a subscriber).
    artifacts.delete(artifact.id, actor);
    context.notifications.notifyDeleted({
      ownerId: artifact.ownerId,
      actorUserId: actor.userId,
      title: artifact.title,
    });
    return c.body(null, 204);
  });

  /**
   * Star an artifact for yourself. Needs only that you can see it: a star is a
   * private bookmark and grants nothing, so anyone with view access may set one.
   * Idempotent — starring what is already starred is a success, not an error.
   */
  app.put('/api/artifacts/:id/star', requireUser, (c) => {
    const artifact = artifacts.get(c.req.param('id'));
    requireAccess(currentCaller(c), sharing.accessFactsFor(artifact), 'view');
    const starred = artifacts.setStar(currentUser(c).id, artifact.id, true);
    return c.json({ starred });
  });

  /** Remove your star. Idempotent — unstarring what is not starred is fine. */
  app.delete('/api/artifacts/:id/star', requireUser, (c) => {
    const artifact = artifacts.get(c.req.param('id'));
    requireAccess(currentCaller(c), sharing.accessFactsFor(artifact), 'view');
    const starred = artifacts.setStar(currentUser(c).id, artifact.id, false);
    return c.json({ starred });
  });
}

/** Adds the viewing URL, so no client has to know how to build one. */
function withUrl<T extends ArtifactSummary | ArtifactDetail>(
  artifact: T,
  baseUrl: string,
): T & { url: string } {
  return { ...artifact, url: `${baseUrl}/a/${artifact.slug}` };
}

function withoutContent(artifact: ArtifactDetail): ArtifactSummary {
  const copy: Partial<ArtifactDetail> = { ...artifact };
  delete copy.content;
  return copy as ArtifactSummary;
}

function requireString(body: Record<string, unknown>, field: string): string {
  const value = body[field];
  if (typeof value !== 'string') {
    throw new ApiError('validation_failed', `${field} is required and must be text.`);
  }
  return value;
}

function optionalString(body: Record<string, unknown>, field: string): string | undefined {
  const value = body[field];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') {
    throw new ApiError('validation_failed', `${field} must be text.`);
  }
  return value;
}

function requireInteger(body: Record<string, unknown>, field: string): number {
  const value = body[field];
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    throw new ApiError('validation_failed', `${field} is required and must be a whole number.`);
  }
  return value;
}

/** Whether readers are discouraged from copying this artifact. */
function sharedReading(artifactId: string, context: AppContext): boolean {
  return context.sharing.state(artifactId).verification.blockCopy;
}
