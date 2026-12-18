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
  bus.on('share.changed', (event) => {
    const person = event.data.person;
    if (!person) return;
    if (person.userId && event.actor.userId) {
      const actor = deps.db.select().from(users).where(eq(users.id, event.actor.userId)).get();
      if (actor) {
        deps.notifications.notifyShare({ recipientUserId: person.userId, actor, artifactId: event.data.artifactId });
      }
    }
    deps.notifications.releaseHeldFor(person.email, event.data.artifactId);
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

  // Everybody already on a thread hears about a reply to it.
  bus.on('comment.created', (event) => {
    if (!event.data.isReply || !event.actor.userId) return;
    const author = deps.db.select().from(users).where(eq(users.id, event.actor.userId)).get();
    if (!author) return;
    deps.notifications.notifyReply({
      comment: { id: event.data.commentId, threadId: event.data.threadId },
      artifact: deps.artifacts.get(event.data.artifactId),
      author,
      participantIds: deps.comments.participantsOn(event.data.threadId),
    });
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
