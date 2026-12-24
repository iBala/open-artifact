/**
 * Closing an account.
 *
 * This is deliberately not a hard delete of the person's row. Their comments on
 * other people's artifacts stay where they are, word for word, because taking
 * the words out would tear holes in conversations other people are still having.
 * A reply that answers a question would be left answering nothing.
 *
 * So the row survives with nothing identifying on it, and everything that
 * pointed at the person either goes or forgets who it was:
 *
 *   goes    their artifacts and everything hanging off them, their sessions and
 *           CLI tokens, their sign-in codes, their notifications, every share
 *           that named them, every mention of them, their folders, their own
 *           templates, their reactions, and their reader passes and reads of
 *           other people's verified links.
 *   forgets their comments and threads on other people's artifacts, other
 *           people's notifications that they caused, files they uploaded to
 *           other people's docs, versions credited to them, and their AI usage.
 *           Those keep their shape and lose the name.
 *
 * The row is soft-deleted, so no foreign key ever fires for it: every table
 * that names a person has to be listed here by hand.
 *
 * Everything happens in one transaction. A half-deleted account is worse than a
 * whole one: some of it would be gone and the person would still be signed in.
 */

import { and, eq, or, inArray, isNotNull, isNull } from 'drizzle-orm';
import type { Db } from '../db/index.js';
import {
  users,
  teamspaceMembers,
  authSessions,
  apiTokens,
  mcpConnections,
  oauthCodes,
  oauthRefreshTokens,
  signInCodes,
  deviceCodes,
  artifacts,
  artifactShares,
  artifactDomainShares,
  folderShares,
  folderDomainShares,
  commentThreads,
  comments,
  commentMentions,
  accessRequests,
  notifications,
  folders,
  folderItems,
  templates,
  commentReactions,
  readerPasses,
  verifiedReads,
  assets,
  artifactVersions,
  aiUsage,
  brands,
} from '../db/schema.js';
import { nowIso } from '../time.js';
import { ApiError } from '../errors.js';

export interface AccountDeletionSummary {
  /** Artifacts removed, with their versions, shares, threads and comments. */
  artifactsDeleted: number;
  /** Comments on other people's artifacts that kept their body and lost their author. */
  commentsAnonymised: number;
}

/**
 * The address a closed account is left with.
 *
 * Three things it has to be, and this scheme is the smallest one that is all
 * three:
 *
 * - Unique, because users.email is unique and two people closing their accounts
 *   must not collide. The user id is already the unique thing about the row, so
 *   the address is built from it.
 * - Undeliverable, so no mail can ever reach it. `.invalid` is reserved by RFC
 *   2606 precisely for this: it is guaranteed never to resolve, anywhere.
 * - Impossible to sign in to. Asking for a sign-in code sends the digits to the
 *   address, and nobody can read mail at an address that cannot receive any.
 *
 * The id is lowercased because every address in this database is stored
 * lowercased and comparisons everywhere assume it. Two ids that differ only in
 * case would collide, which needs sixteen characters to match case-insensitively
 * by chance, so it will not happen.
 */
export function anonymisedEmailFor(userId: string): string {
  return `deleted-${userId.toLowerCase()}@deleted.invalid`;
}

/**
 * Closes an account. Returns what was removed, for the log.
 *
 * The caller must be the person themselves: there is no admin path to this, and
 * nothing here checks who is asking.
 */
export function deleteAccount(db: Db, userId: string): AccountDeletionSummary {
  const user = db.select().from(users).where(eq(users.id, userId)).get();
  if (!user || user.deletedAt !== null) {
    throw new ApiError('not_found', 'No such account.');
  }

  const email = user.email;
  const timestamp = nowIso();

  return db.transaction((tx) => {
    // Preserve Teamspace artifacts by transferring ownership to a live Teamspace
    // admin (or usr_unclaimed) before deleting personal artifacts.
    const teamspaceOwned = tx
      .select({ id: artifacts.id, teamspaceId: artifacts.teamspaceId })
      .from(artifacts)
      .where(and(eq(artifacts.ownerId, userId), isNotNull(artifacts.teamspaceId)))
      .all();
    for (const art of teamspaceOwned) {
      const nextAdmin = tx
        .select({ userId: teamspaceMembers.userId })
        .from(teamspaceMembers)
        .where(and(eq(teamspaceMembers.teamspaceId, art.teamspaceId!), eq(teamspaceMembers.role, 'admin')))
        .all()
        .find((m) => m.userId && m.userId !== userId);
      tx.update(artifacts)
        .set({ ownerId: nextAdmin?.userId ?? 'usr_unclaimed' })
        .where(eq(artifacts.id, art.id))
        .run();
    }
    tx.delete(teamspaceMembers).where(eq(teamspaceMembers.userId, userId)).run();

    // Their own personal work first. The foreign keys take the rest with it: versions,
    // shares of both kinds, threads, comments, mentions, access requests, and
    // every notification that pointed at the artifact. Comments other people
    // left on their artifacts go too, because the document they were about is
    // gone and a comment about nothing is not a conversation.
    const artifactsDeleted = tx
      .delete(artifacts)
      .where(and(eq(artifacts.ownerId, userId), isNull(artifacts.teamspaceId)))
      .run().changes;

    // Anything they could still sign in or act with. Deleted rather than
    // revoked: a revoked row still says which account it belonged to.
    tx.delete(authSessions).where(eq(authSessions.userId, userId)).run();
    // OAuth grants for this account, before the connections they hang off go.
    // Authorization codes are held against the person; refresh tokens against the
    // connections, so those are cleared by the connection ids first.
    tx.delete(oauthCodes).where(eq(oauthCodes.userId, userId)).run();
    const connectionIds = tx
      .select({ id: mcpConnections.id })
      .from(mcpConnections)
      .where(eq(mcpConnections.userId, userId))
      .all()
      .map((row) => row.id);
    if (connectionIds.length > 0) {
      tx
        .delete(oauthRefreshTokens)
        .where(inArray(oauthRefreshTokens.connectionId, connectionIds))
        .run();
    }
    // Tokens before connections: an MCP token points at its connection, so the
    // connection cannot go while a token still references it.
    tx.delete(apiTokens).where(eq(apiTokens.userId, userId)).run();
    tx.delete(mcpConnections).where(eq(mcpConnections.userId, userId)).run();
    // Sign-in codes are held against the address, not the account, so this has
    // to happen while we still know what the address was.
    tx.delete(signInCodes).where(eq(signInCodes.email, email)).run();
    // A command-line sign-in they approved, or one waiting on them.
    tx.delete(deviceCodes).where(eq(deviceCodes.approvedByUserId, userId)).run();

    // Access other people gave them, and invitations still waiting for their
    // address. Both by id and by address: a share to somebody who never signed
    // in has no account on it yet.
    tx
      .delete(artifactShares)
      .where(or(eq(artifactShares.userId, userId), eq(artifactShares.email, email)))
      .run();
    tx
      .delete(folderShares)
      .where(or(eq(folderShares.userId, userId), eq(folderShares.email, email)))
      .run();

    // Shares they created on somebody else's artifact. The share stays, because
    // taking it away would take somebody else's access with it; only the name of
    // who set it up goes.
    tx
      .update(artifactShares)
      .set({ createdByUserId: null })
      .where(eq(artifactShares.createdByUserId, userId))
      .run();
    tx
      .update(artifactDomainShares)
      .set({ createdByUserId: null })
      .where(eq(artifactDomainShares.createdByUserId, userId))
      .run();
    tx.update(folderShares).set({ createdByUserId: null }).where(eq(folderShares.createdByUserId, userId)).run();
    tx
      .update(folderDomainShares)
      .set({ createdByUserId: null })
      .where(eq(folderDomainShares.createdByUserId, userId))
      .run();

    // Being named in somebody else's comment. The row is only there so the
    // mention can be resolved to an account and notified; the words that named
    // them are in the comment body and are not ours to edit. Deleting the row
    // means the mention resolves to nobody, which is what they asked for.
    tx
      .delete(commentMentions)
      .where(or(eq(commentMentions.userId, userId), eq(commentMentions.email, email)))
      .run();

    // A request that somebody be given access to their address is pointless now.
    tx.delete(accessRequests).where(eq(accessRequests.email, email)).run();
    // One they raised for somebody else still needs an answer from the owner, so
    // it stays and loses the name.
    tx
      .update(accessRequests)
      .set({ requestedByUserId: null })
      .where(eq(accessRequests.requestedByUserId, userId))
      .run();

    tx.delete(notifications).where(eq(notifications.userId, userId)).run();
    // Somebody else's notification that they caused. It stays in that person's
    // list, attributed to a deleted user, the same way the comment it is about
    // does.
    tx
      .update(notifications)
      .set({ actorUserId: null })
      .where(eq(notifications.actorUserId, userId))
      .run();

    // The point of the whole exercise: their words on other people's artifacts,
    // kept exactly as written, with the authorship gone.
    const commentsAnonymised = tx
      .update(comments)
      .set({ authorId: null })
      .where(eq(comments.authorId, userId))
      .run().changes;

    tx
      .update(commentThreads)
      .set({ createdByUserId: null })
      .where(eq(commentThreads.createdByUserId, userId))
      .run();
    tx
      .update(commentThreads)
      .set({ resolvedByUserId: null })
      .where(eq(commentThreads.resolvedByUserId, userId))
      .run();

    // Their own filing and their own templates are nobody else's business.
    tx.delete(folderItems).where(eq(folderItems.userId, userId)).run();
    tx.delete(folders).where(eq(folders.userId, userId)).run();
    tx.delete(templates).where(eq(templates.ownerId, userId)).run();
    // Brands they made, logos included. Docs they were applied to keep their copy.
    tx.delete(brands).where(eq(brands.ownerId, userId)).run();
    tx.delete(commentReactions).where(eq(commentReactions.userId, userId)).run();

    // Proof they read somebody else's verified link: a pass still in a browser
    // somewhere, and the owner's record of the read. Both are held by address.
    tx.delete(readerPasses).where(eq(readerPasses.email, email)).run();
    tx.delete(verifiedReads).where(eq(verifiedReads.email, email)).run();

    // Their contributions to other people's docs stay, unattributed: a file they
    // uploaded is part of somebody else's page, a version is part of its history.
    tx.update(assets).set({ uploadedByUserId: null }).where(eq(assets.uploadedByUserId, userId)).run();
    tx
      .update(artifactVersions)
      .set({ createdByUserId: null })
      .where(eq(artifactVersions.createdByUserId, userId))
      .run();
    tx
      .update(commentThreads)
      .set({ aiForUserId: null })
      .where(eq(commentThreads.aiForUserId, userId))
      .run();
    // Usage stays counted against the instance, but no longer says whose it was.
    tx.update(aiUsage).set({ userId: null }).where(eq(aiUsage.userId, userId)).run();

    // Last, the person. The row lives on so the comments above have something to
    // point at, holding nothing that says who it was. emailVerified goes back to
    // 0 as well: the address on the row now is not one anybody proved they own.
    tx
      .update(users)
      .set({
        email: anonymisedEmailFor(userId),
        displayName: null,
        emailVerified: 0,
        deletedAt: timestamp,
        updatedAt: timestamp,
      })
      .where(eq(users.id, userId))
      .run();

    return { artifactsDeleted, commentsAnonymised };
  });
}
