/**
 * What happens after a change, as subscribers to the event bus. Each was once
 * called directly from the routes that made the change; now a new way in (an
 * MCP tool, a host API) gets the same follow-ups by emitting the same event.
 */

import { eq } from 'drizzle-orm';
import type { Db } from '../db/index.js';
import { users } from '../db/schema.js';
import type { ArtifactService } from '../artifacts/service.js';
import type { CommentService } from '../comments/service.js';
import type { NotificationService } from '../notifications/service.js';
import type { PageService } from '../pages/service.js';
import type { Realtime } from '../realtime/server.js';
import type { CommentResponder } from '../ai/comment-responder.js';
import type { AiService } from '../ai/service.js';
import { findDriver } from '../types/registry.js';
import type { EventBus } from './bus.js';

export interface SubscriberDeps {
  db: Db;
  artifacts: ArtifactService;
  comments: CommentService;
  notifications: NotificationService;
  pages: PageService;
  realtime: () => Realtime;
  responder: () => CommentResponder;
  ai: AiService;
}

export function attachSubscribers(bus: EventBus, deps: SubscriberDeps): void {
  // Who can reach an artifact changed: every open live connection to it is
  // dropped and comes back under the new rules, or not at all.
  bus.on('share.changed', (event) => deps.realtime().reauthorize(event.data.artifactId));
  bus.on('artifact.deleted', (event) => deps.realtime().reauthorize(event.data.artifactId));

  // A person given access hears about it, and anything held for their
  // address (a mention made before they could see the doc) goes out now.
  // If somebody else changed sharing on an owner's doc, the owner hears too.
  bus.on('share.changed', (event) => {
    const artifact = deps.artifacts.get(event.data.artifactId);
    const person = event.data.person;
    if (person) {
      if (person.userId && event.actor.userId) {
        const actor = deps.db.select().from(users).where(eq(users.id, event.actor.userId)).get();
        if (actor) {
          deps.notifications.notifyShare({ recipientUserId: person.userId, actor, artifactId: event.data.artifactId });
        }
      }
      deps.notifications.releaseHeldFor(person.email, event.data.artifactId);
    }
    if (event.actor.userId && artifact.ownerId !== event.actor.userId) {
      deps.notifications.notifyPermissionChange({
        recipientUserId: artifact.ownerId,
        actorUserId: event.actor.userId,
        artifactId: artifact.id,
        targetName: artifact.title,
        change: event.data.change,
      });
    }
  });

  // Everybody with it open hears a comment was written (an embed tells its host).
  bus.on('comment.created', (event) => {
    deps.realtime().announce(event.data.artifactId, {
      type: 'comment.created',
      threadId: event.data.threadId,
      commentId: event.data.commentId,
      isReply: event.data.isReply,
    });
  });

  // Everybody already on a thread hears about a reply, and the artifact owner
  // hears about new comments/replies on their own documents.
  bus.on('comment.created', (event) => {
    if (!event.actor.userId) return;
    const author = deps.db.select().from(users).where(eq(users.id, event.actor.userId)).get();
    if (!author) return;
    const artifact = deps.artifacts.get(event.data.artifactId);
    if (event.data.isReply) {
      deps.notifications.notifyReply({
        comment: { id: event.data.commentId, threadId: event.data.threadId },
        artifact,
        author,
        participantIds: [...deps.comments.participantsOn(event.data.threadId), artifact.ownerId],
      });
    } else {
      deps.notifications.notifyOwnerActivity({
        artifact,
        author,
        threadId: event.data.threadId,
        commentId: event.data.commentId,
        kind: 'comment',
      });
    }
  });

  // @agent queues the thread for the writer's own connected agent; @AI asks
  // the server's AI to answer in it.
  bus.on('comment.mentioned', (event) => {
    if (!event.actor.userId) return;
    if (event.data.agent) {
      deps.comments.setAiState(event.data.threadId, 'waiting_agent', event.actor.userId);
    } else if (event.data.ai && deps.ai.isAvailable()) {
      deps.responder().ask(event.data.threadId, event.actor.userId);
    }
  });

  // The backlink index follows every write of a paged type's text, however it
  // was written.
  const syncLinks = (artifactId: string, type: string) => {
    if (!findDriver(type)?.pages) return;
    deps.pages.syncLinks(artifactId, deps.artifacts.get(artifactId).content);
  };
  bus.on('artifact.created', (event) => syncLinks(event.data.artifactId, event.data.type));
  bus.on('artifact.updated', (event) => syncLinks(event.data.artifactId, event.data.type));
}
