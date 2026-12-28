/**
 * Telling people things happened.
 *
 * One row per person per event. Marking one read never touches anybody else's,
 * and somebody who gains access later never sees a backlog of things that
 * happened before they could have cared.
 *
 * The rule worth understanding before reading the code is what happens when
 * somebody is named who cannot see the artifact:
 *
 *   The owner names an outsider. The owner can grant access, so they are asked
 *   to, in one step, and the mention is delivered once they do.
 *
 *   Somebody else names an outsider. They cannot grant access, so the owner is
 *   asked instead, and the mention notification is held rather than sent. Telling
 *   somebody they were mentioned on a document they cannot open is pointing at a
 *   door and not giving them the key.
 *
 * Nothing here throws into the request that triggered it. Losing a notification
 * is worse than losing nothing, but it is not a reason to also lose the comment
 * somebody just wrote.
 */

import { eq, and, or, isNull, desc, inArray, sql } from 'drizzle-orm';
import type { Db } from '../db/index.js';
import {
  notifications,
  commentMentions,
  accessRequests,
  users,
  artifacts,
  comments,
  commentThreads,
  type UserRow,
} from '../db/schema.js';
import { newId } from '../ids.js';
import { nowIso } from '../time.js';
import { normaliseEmail, isValidEmail, domainOf } from '../auth/email-address.js';
import { mentionedAddresses, assignedAddresses, type MentionCandidate } from './mentions.js';

export type NotificationType =
  | 'share'
  | 'mention'
  | 'reply'
  | 'access-request'
  | 'comment'
  | 'suggestion'
  | 'assigned'
  | 'deleted'
  | 'permission-change';

export interface NotificationView {
  id: string;
  type: NotificationType;
  createdAt: string;
  read: boolean;
  actor: { email: string; displayName: string | null } | null;
  artifact: { id: string; slug: string; title: string } | null;
  threadId: string | null;
  commentId: string | null;
  /** A short line of what happened, so the bell does not have to reconstruct it. */
  summary: string;
}

export interface MentionOutcome {
  /** Addresses that were named and told about it. */
  notified: string[];
  /** Addresses the artifact was newly shared with because the owner named them. */
  shared: string[];
  /** Addresses named who cannot see it, and whose mention is waiting on the owner. */
  awaitingAccess: string[];
}

/**
 * The one thing this service may do to sharing: grant access to somebody the
 * owner just named. Narrower than handing over the whole SharingService, so
 * a reader of this file knows mentions can share and can do nothing else.
 */
export interface MentionSharing {
  shareWithEmail(
    artifactId: string,
    email: string,
    sharedByUserId: string,
  ): { share: { id: string }; isNew: boolean };
  markNotified(shareId: string): void;
}

export class NotificationService {
  private readonly db: Db;
  private readonly sharing: MentionSharing | null;

  constructor(db: Db, sharing?: MentionSharing) {
    this.db = db;
    this.sharing = sharing ?? null;
  }

  // ---------------------------------------------------------------------------
  // Who can be named
  // ---------------------------------------------------------------------------

  /**
   * The people who may be mentioned on an artifact: whoever it is shared with,
   * plus anybody who has already commented, plus its owner.
   */
  mentionCandidates(artifactId: string, sharedEmails: string[]): MentionCandidate[] {
    const artifact = this.db.select().from(artifacts).where(eq(artifacts.id, artifactId)).get();
    if (!artifact) return [];

    const commenterIds = this.db
      .select({ authorId: comments.authorId })
      .from(comments)
      .innerJoin(commentThreads, eq(comments.threadId, commentThreads.id))
      .where(eq(commentThreads.artifactId, artifactId))
      .all()
      .map((row) => row.authorId)
      .filter((id): id is string => id !== null);

    const ids = [...new Set([artifact.ownerId, ...commenterIds])];
    const byId = ids.length
      ? this.db.select().from(users).where(inArray(users.id, ids)).all()
      : [];

    const candidates = new Map<string, MentionCandidate>();

    for (const user of byId) {
      if (user.deletedAt) continue;
      candidates.set(user.email, {
        email: user.email,
        displayName: user.displayName,
        userId: user.id,
        hasAccess: true,
      });
    }

    for (const email of sharedEmails) {
      if (candidates.has(email)) continue;
      const account = this.db.select().from(users).where(eq(users.email, email)).get();
      candidates.set(email, {
        email,
        displayName: account?.displayName ?? null,
        userId: account?.id ?? null,
        hasAccess: true,
      });
    }

    return [...candidates.values()].sort((a, b) => a.email.localeCompare(b.email));
  }

  // ---------------------------------------------------------------------------
  // A comment was written
  // ---------------------------------------------------------------------------

  /**
   * Records who a comment named, and tells them, or asks the owner to let them in.
   *
   * `canGrantAccess` is true when the person writing owns the artifact. It is the
   * whole difference between "here is a share to confirm" and "somebody would
   * like this person added".
   */
  recordMentions(input: {
    comment: { id: string; body: string; threadId: string };
    artifact: { id: string; ownerId: string; isPublic: number };
    author: UserRow;
    /** Everybody who may be named here, with whether they can already see it. */
    candidates: MentionCandidate[];
    /** Domains the artifact is shared with: their people can already see it. */
    sharedDomains: string[];
    canGrantAccess: boolean;
    /**
     * Spends one unit of the sharing budget, false when it is used up. The
     * owner tagging somebody new is a share, and a comment naming thirty
     * strangers must not be a way around the share limit.
     */
    shareBudget?: () => boolean;
  }): MentionOutcome {
    const named = mentionedAddresses(input.comment.body);
    const assigned = new Set(assignedAddresses(input.comment.body));
    const outcome: MentionOutcome = { notified: [], shared: [], awaitingAccess: [] };

    for (const address of named) {
      // One name failing must not take the others with it, or 500 a request
      // whose comment is already saved. Worst case one mention is lost, which
      // is the trade the module contract at the top of this file already made.
      try {
        this.handleMention(input, address, outcome, assigned.has(address) ? 'assigned' : 'mention');
      } catch {
        // Logged nowhere on purpose: there is no logger here, and the failure
        // repeats visibly the next time the same address is named.
      }
    }

    return outcome;
  }

  private handleMention(
    input: {
      comment: { id: string; body: string; threadId: string };
      artifact: { id: string; ownerId: string; isPublic: number };
      author: UserRow;
      candidates: MentionCandidate[];
      sharedDomains: string[];
      canGrantAccess: boolean;
      shareBudget?: () => boolean;
    },
    address: string,
    outcome: MentionOutcome,
    bellType: 'mention' | 'assigned' = 'mention',
  ): void {
    // Naming yourself is not a notification.
    if (address === input.author.email) return;

    const candidate = input.candidates.find((entry) => entry.email === address);
    // Somebody covered by a domain share can already see the artifact, even
    // though the candidate list (people plus commenters) does not name them.
    // Treating them as a stranger would ask the owner to grant access the
    // person already has.
    const coveredByDomainShare = input.sharedDomains.includes(domainOf(address));
    const knownUser = this.db.select().from(users).where(eq(users.email, address)).get();

    if (candidate || coveredByDomainShare) {
      this.recordMention(input, address, knownUser?.id ?? null);
      // Somebody who can see the artifact. If they have an account it goes on
      // their bell; either way they get the email, because being shared
      // something and not yet having signed in is the ordinary case here and
      // an email is exactly how they find out about it.
      if (knownUser && !knownUser.deletedAt) this.mentionBell(input, knownUser.id, false, bellType);
      outcome.notified.push(address);
      return;
    }

    // The owner naming somebody new is not a request, it is a decision:
    // share the document with them and tell them, in one step. When the
    // grant fails — budget spent, address refused — the name stays plain
    // text; the comment they are part of is already saved and must stand.
    if (input.canGrantAccess) {
      if (!this.grantShareTo(input.artifact.id, address, input.author.id, input.shareBudget)) {
        return;
      }

      this.recordMention(input, address, knownUser?.id ?? null);
      if (knownUser && !knownUser.deletedAt) this.mentionBell(input, knownUser.id, false, bellType);
      outcome.notified.push(address);
      outcome.shared.push(address);
      return;
    }

    // An outsider named by somebody who cannot grant access. The owner
    // decides whether they may take part; the only question is whether the
    // mention itself waits with them.
    this.recordMention(input, address, knownUser?.id ?? null);
    this.db
      .insert(accessRequests)
      .values({
        id: newId('req'),
        artifactId: input.artifact.id,
        email: address,
        requestedByUserId: input.author.id,
        commentId: input.comment.id,
        createdAt: nowIso(),
        decidedAt: null,
        granted: null,
      })
      .run();

    this.notify({
      userId: input.artifact.ownerId,
      type: 'access-request',
      actorUserId: input.author.id,
      artifactId: input.artifact.id,
      threadId: input.comment.threadId,
      commentId: input.comment.id,
      held: false,
    });

    if (input.artifact.isPublic === 1) {
      // Anybody can already read this page, so holding the mention would be
      // pointing at an open door. They are told now; what still waits on the
      // owner is the right to comment.
      if (knownUser && !knownUser.deletedAt) this.mentionBell(input, knownUser.id, false, bellType);
      outcome.notified.push(address);
    } else {
      // Held, not sent. Pointing somebody at a document they cannot open is
      // worse than saying nothing until they can.
      if (knownUser && !knownUser.deletedAt) this.mentionBell(input, knownUser.id, true, bellType);
      outcome.awaitingAccess.push(address);
    }
  }

  /**
   * Shares because the owner named somebody. Never throws: the comment this
   * rides on is already committed, so any refusal turns the mention into plain
   * text instead of failing the request.
   */
  private grantShareTo(
    artifactId: string,
    address: string,
    ownerId: string,
    shareBudget?: () => boolean,
  ): boolean {
    if (!this.sharing) return false;
    // Validity first, budget second: an address that could never be shared
    // with must not spend a slot of the hourly allowance on being refused.
    if (!isValidEmail(address)) return false;
    if (shareBudget && !shareBudget()) return false;

    try {
      const { share } = this.sharing.shareWithEmail(artifactId, address, ownerId);
      // The mention email is the notification for this share; a second
      // "shared with you" email on top would say the same thing twice.
      this.sharing.markNotified(share.id);
      return true;
    } catch {
      return false;
    }
  }

  private recordMention(
    input: { comment: { id: string } },
    address: string,
    userId: string | null,
  ): void {
    this.db
      .insert(commentMentions)
      .values({ id: newId('mnt'), commentId: input.comment.id, email: address, userId })
      .run();
  }

  private mentionBell(
    input: {
      comment: { id: string; threadId: string };
      artifact: { id: string };
      author: UserRow;
    },
    userId: string,
    held: boolean,
    type: 'mention' | 'assigned' = 'mention',
  ): void {
    this.notify({
      userId,
      type,
      actorUserId: input.author.id,
      artifactId: input.artifact.id,
      threadId: input.comment.threadId,
      commentId: input.comment.id,
      held,
    });
  }

  /** Tells everybody already on a thread that somebody replied. */
  notifyReply(input: {
    comment: { id: string; threadId: string };
    artifact: { id: string };
    author: UserRow;
    /** Everybody who has said something on this thread. */
    participantIds: string[];
  }): void {
    const mentioned = new Set(
      this.db
        .select()
        .from(commentMentions)
        .where(eq(commentMentions.commentId, input.comment.id))
        .all()
        .map((mention) => mention.userId),
    );

    for (const userId of new Set(input.participantIds)) {
      // Not yourself, and not twice for the same comment when you were also
      // named in it: the mention is the more specific thing to be told.
      if (userId === input.author.id) continue;
      if (mentioned.has(userId)) continue;

      this.notify({
        userId,
        type: 'reply',
        actorUserId: input.author.id,
        artifactId: input.artifact.id,
        threadId: input.comment.threadId,
        commentId: input.comment.id,
        held: false,
      });
    }
  }

  /** Tells somebody an artifact was shared with them. */
  notifyShare(input: {
    recipientUserId: string;
    actor: UserRow;
    artifactId: string;
  }): void {
    this.notify({
      userId: input.recipientUserId,
      type: 'share',
      actorUserId: input.actor.id,
      artifactId: input.artifactId,
      threadId: null,
      commentId: null,
      held: false,
    });
  }

  /** Tells an artifact's owner that somebody else commented or suggested an edit. */
  notifyOwnerActivity(input: {
    artifact: { id: string; ownerId: string };
    author: UserRow;
    threadId: string | null;
    commentId: string | null;
    kind: 'comment' | 'suggestion';
  }): void {
    if (input.artifact.ownerId === input.author.id) return;
    if (input.commentId) {
      const mentioned = this.db
        .select()
        .from(commentMentions)
        .where(eq(commentMentions.commentId, input.commentId))
        .all()
        .some((m) => m.userId === input.artifact.ownerId);
      if (mentioned) return;
    }
    this.notify({
      userId: input.artifact.ownerId,
      type: input.kind,
      actorUserId: input.author.id,
      artifactId: input.artifact.id,
      threadId: input.threadId,
      commentId: input.commentId,
      held: false,
    });
  }

  /** Tells an owner that somebody else deleted their document. */
  notifyDeleted(input: {
    ownerId: string;
    actorUserId: string | null;
    title: string;
  }): void {
    if (input.actorUserId && input.actorUserId === input.ownerId) return;
    this.notify({
      userId: input.ownerId,
      type: 'deleted',
      actorUserId: input.actorUserId,
      artifactId: null,
      threadId: null,
      commentId: null,
      held: false,
      detail: JSON.stringify({ title: input.title }),
    });
  }

  /** Tells an owner or collaborator that sharing permissions on a doc or folder changed. */
  notifyPermissionChange(input: {
    recipientUserId: string;
    actorUserId: string | null;
    artifactId: string | null;
    targetName: string;
    change: string;
  }): void {
    if (input.actorUserId && input.actorUserId === input.recipientUserId) return;
    this.notify({
      userId: input.recipientUserId,
      type: 'permission-change',
      actorUserId: input.actorUserId,
      artifactId: input.artifactId,
      threadId: null,
      commentId: null,
      held: false,
      detail: JSON.stringify({ targetName: input.targetName, change: input.change }),
    });
  }

  // ---------------------------------------------------------------------------
  // Access requests
  // ---------------------------------------------------------------------------

  /**
   * Somebody asking for a link back, in their own name.
   *
   * Raised from the page an expired link lands on. Unlike the mention route
   * there is no comment behind it, so commentId stays null and nothing is being
   * held: the request is the whole message.
   *
   * Asking twice does nothing the second time. The owner sees one row, and
   * somebody refreshing the expired page cannot fill their bell.
   */
  requestAccess(input: {
    artifact: { id: string; ownerId: string };
    requester: { id: string; email: string };
  }): { alreadyPending: boolean } {
    const address = input.requester.email.toLowerCase();

    const pending = this.db
      .select()
      .from(accessRequests)
      .where(
        and(
          eq(accessRequests.artifactId, input.artifact.id),
          eq(accessRequests.email, address),
          isNull(accessRequests.decidedAt),
        ),
      )
      .get();
    if (pending) return { alreadyPending: true };

    this.db
      .insert(accessRequests)
      .values({
        id: newId('req'),
        artifactId: input.artifact.id,
        email: address,
        requestedByUserId: input.requester.id,
        commentId: null,
        createdAt: nowIso(),
        decidedAt: null,
        granted: null,
      })
      .run();

    this.notify({
      userId: input.artifact.ownerId,
      type: 'access-request',
      actorUserId: input.requester.id,
      artifactId: input.artifact.id,
      threadId: null,
      commentId: null,
      held: false,
    });

    return { alreadyPending: false };
  }

  /** Everything waiting on this owner, across their artifacts. */
  pendingRequestsFor(ownerId: string) {
    return this.db
      .select()
      .from(accessRequests)
      .innerJoin(artifacts, eq(accessRequests.artifactId, artifacts.id))
      .where(and(eq(artifacts.ownerId, ownerId), isNull(accessRequests.decidedAt)))
      .all()
      .map((row) => row.access_requests);
  }

  /**
   * Answers a request. Granting releases every mention that was waiting on it,
   * which is the moment telling that person becomes useful rather than annoying.
   */
  decideRequest(requestId: string, granted: boolean): { email: string; artifactId: string } | null {
    const request = this.db
      .select()
      .from(accessRequests)
      .where(eq(accessRequests.id, requestId))
      .get();
    if (!request || request.decidedAt !== null) return null;

    this.db
      .update(accessRequests)
      .set({ decidedAt: nowIso(), granted: granted ? 1 : 0 })
      .where(eq(accessRequests.id, requestId))
      .run();

    if (granted) this.releaseHeldFor(request.email, request.artifactId);

    return { email: request.email, artifactId: request.artifactId };
  }

  /**
   * Releases mentions that were waiting for somebody to be let in.
   *
   * Also called when an artifact is shared with an address by any other route,
   * because the reason for holding was never the request, it was the lack of
   * access.
   */
  releaseHeldFor(email: string, artifactId: string): number {
    const address = normaliseEmail(email);
    const user = this.db.select().from(users).where(eq(users.email, address)).get();
    if (!user) return 0;

    const result = this.db
      .update(notifications)
      .set({ held: 0, createdAt: nowIso() })
      .where(
        and(
          eq(notifications.userId, user.id),
          eq(notifications.artifactId, artifactId),
          eq(notifications.held, 1),
        ),
      )
      .run();

    return result.changes;
  }

  // ---------------------------------------------------------------------------
  // Reading
  // ---------------------------------------------------------------------------

  /** Somebody's notifications, newest first. Held ones are not theirs to see yet. */
  list(userId: string, limit = 50, workspaceId?: string | null): NotificationView[] {
    const workspaceFilter = workspaceId
      ? or(isNull(notifications.artifactId), eq(artifacts.workspaceId, workspaceId))
      : undefined;

    const rows = this.db
      .select({
        id: notifications.id,
        type: notifications.type,
        detail: notifications.detail,
        threadId: notifications.threadId,
        commentId: notifications.commentId,
        createdAt: notifications.createdAt,
        readAt: notifications.readAt,
        actorEmail: users.email,
        actorDisplayName: users.displayName,
        actorDeletedAt: users.deletedAt,
        artifactId: artifacts.id,
        artifactSlug: artifacts.slug,
        artifactTitle: artifacts.title,
      })
      .from(notifications)
      .leftJoin(users, eq(notifications.actorUserId, users.id))
      .leftJoin(artifacts, eq(notifications.artifactId, artifacts.id))
      .where(and(eq(notifications.userId, userId), eq(notifications.held, 0), workspaceFilter))
      .orderBy(desc(notifications.createdAt))
      .limit(limit)
      .all();

    return rows.map((row) => {
      const parsed = parseDetail(row.detail);
      const actor =
        row.actorEmail !== null && row.actorDeletedAt === null
          ? { email: row.actorEmail, displayName: row.actorDisplayName }
          : null;
      const artifact =
        row.artifactId !== null && row.artifactSlug !== null && row.artifactTitle !== null
          ? { id: row.artifactId, slug: row.artifactSlug, title: row.artifactTitle }
          : null;
      const who = actor ? (actor.displayName ?? actor.email) : 'Somebody';
      const what = artifact?.title ?? parsed.title ?? parsed.targetName ?? 'an artifact';

      return {
        id: row.id,
        type: row.type as NotificationType,
        createdAt: row.createdAt,
        read: row.readAt !== null,
        actor,
        artifact,
        threadId: row.threadId,
        commentId: row.commentId,
        summary: summarise(row.type as NotificationType, who, what),
      };
    });
  }

  unreadCount(userId: string, workspaceId?: string | null): number {
    const row = this.db.get<{ count: number }>(
      sql`select count(*) as count from notifications
          where user_id = ${userId} and read_at is null and held = 0 and ${inWorkspace(workspaceId) ?? sql`1 = 1`}`,
    );
    return row?.count ?? 0;
  }

  markRead(userId: string, notificationId: string): boolean {
    const result = this.db
      .update(notifications)
      .set({ readAt: nowIso() })
      .where(
        and(
          eq(notifications.id, notificationId),
          eq(notifications.userId, userId),
          isNull(notifications.readAt),
        ),
      )
      .run();
    return result.changes > 0;
  }

  markBatchRead(userId: string, ids: string[]): number {
    if (ids.length === 0) return 0;
    return this.db
      .update(notifications)
      .set({ readAt: nowIso() })
      .where(
        and(
          eq(notifications.userId, userId),
          inArray(notifications.id, ids),
          isNull(notifications.readAt),
        ),
      )
      .run().changes;
  }

  markAllRead(userId: string): number {
    return this.db
      .update(notifications)
      .set({ readAt: nowIso() })
      .where(and(eq(notifications.userId, userId), isNull(notifications.readAt)))
      .run().changes;
  }

  // ---------------------------------------------------------------------------
  // Internals
  // ---------------------------------------------------------------------------

  private notify(input: {
    userId: string;
    type: NotificationType;
    actorUserId: string | null;
    artifactId: string | null;
    threadId: string | null;
    commentId: string | null;
    held: boolean;
    detail?: string | null;
  }): void {
    this.db
      .insert(notifications)
      .values({
        id: newId('ntf'),
        userId: input.userId,
        type: input.type,
        detail: input.detail ?? null,
        actorUserId: input.actorUserId,
        artifactId: input.artifactId,
        threadId: input.threadId,
        commentId: input.commentId,
        createdAt: nowIso(),
        readAt: null,
        held: input.held ? 1 : 0,
      })
      .run();
  }
}

function parseDetail(raw: string | null | undefined): { title?: string; targetName?: string; change?: string } {
  if (!raw) return {};
  try {
    const value = JSON.parse(raw) as unknown;
    return value && typeof value === 'object' ? (value as { title?: string; targetName?: string; change?: string }) : {};
  } catch {
    return {};
  }
}

function summarise(type: NotificationType, who: string, what: string): string {
  switch (type) {
    case 'share':
      return `${who} shared ${what} with you`;
    case 'mention':
      return `${who} mentioned you on ${what}`;
    case 'assigned':
      return `${who} assigned you a comment on ${what}`;
    case 'reply':
      return `${who} replied on ${what}`;
    case 'comment':
      return `${who} commented on ${what}`;
    case 'suggestion':
      return `${who} suggested an edit on ${what}`;
    case 'deleted':
      return `${who} deleted ${what}`;
    case 'permission-change':
      return `${who} changed sharing permissions on ${what}`;
    case 'access-request':
      return `${who} wants to add somebody to ${what}`;
  }
}

/**
 * Notifications about artifacts in one workspace (and those about no
 * artifact), for a person working there. Undefined: no filter.
 */
function inWorkspace(workspaceId: string | null | undefined) {
  if (!workspaceId) return undefined;
  return sql`(${notifications.artifactId} is null or ${notifications.artifactId} in (select id from artifacts where workspace_id = ${workspaceId}))`;
}
