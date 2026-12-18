/**
 * Changing who can see an artifact.
 *
 * Only the owner, always. The refusal for anybody else is "no such artifact",
 * the same as everywhere: being told an artifact exists but you cannot manage it
 * confirms it exists.
 */

import { actorOf, type EventPayloads } from '../../events/bus.js';
import { DEFAULT_SHARE_ROLE, type ShareRole } from '@open-artifact/shared';
import type { Context, Hono } from 'hono';
import type { AppContext, AppEnv } from '../app.js';
import { ApiError } from '../../errors.js';
import { parseExpiry, isExpired } from '@open-artifact/shared';
import { nowIso } from '../../time.js';
import { requireUser, currentUser, callerOf } from '../session.js';
import { requireScope } from '../../auth/caller.js';
import { requireAccess } from '../../artifacts/access.js';
import { sharedArtifactEmail } from '../../mail/templates.js';
import { instanceNameFrom } from './auth.js';
import { readJsonObject, jsonBodyCap } from '../body.js';

export function registerSharingRoutes(app: Hono<AppEnv>, context: AppContext): void {
  const { artifacts, sharing, config, mailer, rateLimiter } = context;

  const bodyCap = jsonBodyCap(config.maxArtifactBytes);

  // Sharing emails an address the sharer chose, which is the same mail-relay
  // problem the sign-in limit exists for, one account further in. Anyone with an
  // account could otherwise send as many as they liked.
  const shareLimit = rateLimiter.middleware({
    by: 'user',
    bucket: 'share',
    limit: config.limits.sharesPerHour,
    windowSeconds: 3600,
  });

  /**
   * Any change to who can reach an artifact is announced as share.changed,
   * recorded in the same transaction as the change (so its webhook lands with
   * it or not at all). Open live connections are then re-checked by a
   * subscriber: a revoked person is cut off, a downgraded editor comes back
   * read-only, and an upgraded viewer can start editing.
   */
  const changeSharing = <R>(c: Context<AppEnv>, artifactId: string, change: ShareChange, work: () => R): R =>
    sharingChange(context, c, artifactId, change, work);

  function ownedArtifact(id: string, subject: Parameters<typeof requireAccess>[0]) {
    const artifact = artifacts.get(id);
    requireAccess(subject, sharing.accessFactsFor(artifact), 'manage');
    return artifact;
  }

  /** Who this artifact is shared with. */
  app.get('/api/artifacts/:id/sharing', requireUser, (c) => {
    const artifact = ownedArtifact(c.req.param('id'), callerOf(c));
    return c.json(sharing.state(artifact.id));
  });

  /** Share with a person, by address. */
  app.post('/api/artifacts/:id/sharing/people', requireUser, shareLimit, async (c) => {
    requireScope(callerOf(c), 'share:named');
    const user = currentUser(c);
    const artifact = ownedArtifact(c.req.param('id'), callerOf(c));
    const body = await readJsonObject(c.req.raw, bodyCap);

    if (typeof body.email !== 'string') {
      throw new ApiError('validation_failed', 'email is required.');
    }

    const email = body.email;
    const shared = context.events.atomically((record) => {
      const made = sharing.shareWithEmail(artifact.id, email, user.id, roleFrom(body.role));
      record(
        'share.changed',
        { artifactId: artifact.id, change: 'person', person: { email: made.share.email, userId: made.share.userId, isNew: made.isNew } },
        actorOf(callerOf(c)),
      );
      return made;
    });
    const { share, isNew } = shared.result;

    // Only a new share sends an email. Sharing the same artifact with the same
    // person again, which happens when somebody re-opens the dialog and adds a
    // name that is already there, must not send them another one.
    if (isNew && share.notifiedAt === null) {
      const content = sharedArtifactEmail({
        sharedBy: user.displayName ?? user.email,
        artifactTitle: artifact.title,
        url: `${config.baseUrl}/a/${artifact.slug}`,
        instanceName: instanceNameFrom(config.baseUrl),
        recipientHasAccount: share.userId !== null,
      });
      await mailer.send({
        to: share.email,
        subject: content.subject,
        text: content.text,
        html: content.html,
      });
      sharing.markNotified(share.id);
    }

    // They are told in the app, anything held for them goes out now (the
    // reason for holding was never the request, it was the lack of access),
    // and open live connections are re-checked: all by subscribers.
    shared.dispatch();

    return c.json({ ...sharing.state(artifact.id), notified: isNew }, isNew ? 201 : 200);
  });

  /** Stop sharing with a person. Takes effect on their next request. */
  app.delete('/api/artifacts/:id/sharing/people/:email', requireUser, (c) => {
    const artifact = ownedArtifact(c.req.param('id'), callerOf(c));
    const email = decodeURIComponent(c.req.param('email'));

    if (!changeSharing(c, artifact.id, 'removed', () => sharing.unshareEmail(artifact.id, email))) {
      throw new ApiError('not_found', 'That artifact is not shared with that address.');
    }
    return c.json(sharing.state(artifact.id));
  });

  /** Share with everybody at a domain. */
  app.post('/api/artifacts/:id/sharing/domains', requireUser, async (c) => {
    requireScope(callerOf(c), 'share:domain');
    const user = currentUser(c);
    const artifact = ownedArtifact(c.req.param('id'), callerOf(c));
    const body = await readJsonObject(c.req.raw, bodyCap);

    if (typeof body.domain !== 'string') {
      throw new ApiError('validation_failed', 'domain is required.');
    }

    const domain = body.domain;
    const { isNew } = changeSharing(c, artifact.id, 'domain', () => sharing.shareWithDomain(artifact.id, domain, user.id, roleFrom(body.role)));
    return c.json(sharing.state(artifact.id), isNew ? 201 : 200);
  });

  app.delete('/api/artifacts/:id/sharing/domains/:domain', requireUser, (c) => {
    const artifact = ownedArtifact(c.req.param('id'), callerOf(c));

    const domain = decodeURIComponent(c.req.param('domain'));
    if (!changeSharing(c, artifact.id, 'domain', () => sharing.unshareDomain(artifact.id, domain))) {
      throw new ApiError('not_found', 'That artifact is not shared with that domain.');
    }
    return c.json(sharing.state(artifact.id));
  });

  /** Make it readable by anybody with the link, or stop. */
  app.put('/api/artifacts/:id/sharing/public', requireUser, async (c) => {
    requireScope(callerOf(c), 'share:public');
    const artifact = ownedArtifact(c.req.param('id'), callerOf(c));
    const body = await readJsonObject(c.req.raw, bodyCap);

    if (typeof body.isPublic !== 'boolean') {
      throw new ApiError('validation_failed', 'isPublic is required and must be true or false.');
    }

    const isPublic = body.isPublic;
    changeSharing(c, artifact.id, 'public', () => sharing.setPublic(artifact.id, isPublic));
    return c.json(sharing.state(artifact.id));
  });

  /**
   * Set when the link stops working.
   *
   * Takes a duration rather than a date, and turns it into a deadline here.
   * A client sending an absolute timestamp would be sending one off its own
   * clock, and a laptop an hour fast would quietly cut an hour off every link
   * published from it.
   */
  app.put('/api/artifacts/:id/sharing/expiry', requireUser, async (c) => {
    const artifact = ownedArtifact(c.req.param('id'), callerOf(c));
    const body = await readJsonObject(c.req.raw, bodyCap);

    if (typeof body.expiresIn !== 'string') {
      throw new ApiError(
        'validation_failed',
        'expiresIn is required: a duration like "24h" or "30d", or "forever".',
      );
    }

    const spec = parseExpiry(body.expiresIn);
    if (!spec) {
      throw new ApiError(
        'validation_failed',
        `"${body.expiresIn}" is not a duration. Give one like "12h", "30d", or "forever".`,
      );
    }

    changeSharing(c, artifact.id, 'expiry', () => sharing.setExpiry(artifact.id, spec));
    return c.json(sharing.state(artifact.id));
  });

  /**
   * Artifacts other people shared with me.
   *
   * Deliberately not under /api/artifacts/, where it would collide with
   * /api/artifacts/:id and be matched as an artifact called "shared-with-me".
   * Depending on which route was registered first is the kind of thing that
   * works until somebody reorders the file.
   */
  app.get('/api/shared-with-me', requireUser, (c) => {
    const user = currentUser(c);
    const starred = artifacts.starredArtifactIdsFor(user.id);

    // An artifact whose link has expired drops off this list. Leaving it there
    // would be listing something that opens onto "this link has expired".
    const reachable = sharing
      .sharedWith(user, callerOf(c).workspace?.id)
      .filter((a) => !isExpired(a.expiresAt, nowIso()));

    return c.json({
      artifacts: reachable.map((artifact) => ({
        id: artifact.id,
        slug: artifact.slug,
        ownerId: artifact.ownerId,
        ownerName: context.auth.findUserById(artifact.ownerId)?.displayName ?? null,
        ownerEmail: context.auth.findUserById(artifact.ownerId)?.email ?? null,
        type: artifact.type,
        title: artifact.title,
        version: artifact.currentVersion,
        url: `${config.baseUrl}/a/${artifact.slug}`,
        starred: starred.has(artifact.id),
        createdAt: artifact.createdAt,
        updatedAt: artifact.updatedAt,
      })),
    });
  });
}

type ShareChange = EventPayloads['share.changed']['change'];

/**
 * Runs a change to who can reach an artifact and records share.changed with
 * it, in one transaction; then runs the event's subscribers. A change that
 * throws records nothing. For every route that changes sharing.
 */
export function sharingChange<R>(context: AppContext, c: Context<AppEnv>, artifactId: string, change: ShareChange, work: () => R): R {
  const committed = context.events.atomically((record) => {
    const result = work();
    record('share.changed', { artifactId, change }, actorOf(callerOf(c)));
    return result;
  });
  committed.dispatch();
  return committed.result;
}

/**
 * The role asked for, or the default when none was. Anything else is passed on
 * as-is so the service refuses it with a message naming the valid roles.
 */
function roleFrom(value: unknown): ShareRole {
  return value === undefined ? DEFAULT_SHARE_ROLE : (value as ShareRole);
}
