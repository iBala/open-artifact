/**
 * Events (DASHBOARDS_PRD.md F7).
 *
 * Changes emit events; notifications, the AI comment responder, re-authorising
 * live connections, the backlink index and webhooks subscribe, instead of each
 * route calling each of them.
 *
 * Two kinds of subscriber:
 *
 * - Durable ones (the webhook outbox) run inside the database transaction of
 *   the change that caused the event, so what they write lands with the change
 *   or not at all. A deploy mid-request cannot drop it.
 * - Immediate ones run right after the change commits, synchronously and in
 *   the order they subscribed, so a request's response already reflects them
 *   (a reply's notification exists, a revoked editor is disconnected). One
 *   failing is logged and never fails the change that caused it.
 *
 * The bus itself is in memory and not durable; only what a durable subscriber
 * writes survives a restart.
 */

import { eq } from 'drizzle-orm';
import type { Db } from '../db/index.js';
import { artifacts } from '../db/schema.js';
import { newId } from '../ids.js';
import { nowIso } from '../time.js';
import { silentLogger, type Logger } from '../logging.js';

/** Who caused an event. */
export interface EventActor {
  /** The person, when there was one. */
  userId: string | null;
  /** How they acted: in the browser, through a token, an MCP connection, a host, or the server itself. */
  via: 'session' | 'token' | 'mcp' | 'host' | 'anonymous' | 'system';
  /** The agent connection that acted, when via is 'mcp'. */
  connectionId?: string;
  /** The host app that acted, when via is 'host'. */
  hostId?: string;
}

/** Records an event inside the transaction of the change that causes it. */
export type EventRecorder = <T extends EventType>(type: T, data: EventPayloads[T], actor?: EventActor) => void;

/** A change and the events it recorded, committed together. */
export interface Committed<R> {
  result: R;
  events: EventEnvelope[];
  /** Runs the immediate subscribers for every recorded event, in order. */
  dispatch(): void;
}

export type EventPayloads = {
  'artifact.created': { artifactId: string; type: string; ownerId: string };
  /**
   * The content changed. `versioned` is true when the change was recorded as a
   * version (a publish, an idle live doc, a batch of ops), false for the
   * steady snapshots a live doc writes as people type.
   */
  'artifact.updated': { artifactId: string; type: string; version: number; versioned: boolean };
  'artifact.deleted': { artifactId: string; type: string; ownerId: string };
  'comment.created': {
    artifactId: string;
    threadId: string;
    commentId: string;
    /** False for the first comment of a thread. */
    isReply: boolean;
    body: string;
  };
  'comment.mentioned': {
    artifactId: string;
    threadId: string;
    commentId: string;
    /** Addresses tagged and told. */
    emails: string[];
    /** The writer asked their own connected agent (@agent). */
    agent: boolean;
    /** The writer asked the server's AI (@AI). */
    ai: boolean;
  };
  /**
   * Who can reach an artifact changed: a share added or removed, made public,
   * expiry moved, a page locked. `person` is set when a named person was given
   * access, for their notification.
   */
  'share.changed': {
    artifactId: string;
    change: 'person' | 'domain' | 'public' | 'expiry' | 'role' | 'removed' | 'lock' | 'verification' | 'other';
    person?: { email: string; userId: string | null; isNew: boolean };
  };
  'data.refreshed': { artifactId: string; datasetId: string; version: number };
};

export type EventType = keyof EventPayloads;
export const EVENT_TYPES = [
  'artifact.created',
  'artifact.updated',
  'artifact.deleted',
  'comment.created',
  'comment.mentioned',
  'share.changed',
  'data.refreshed',
] as const satisfies readonly EventType[];

export interface EventEnvelope<T extends EventType = EventType> {
  /** Unique per event; sent with every webhook attempt for de-duplication. */
  id: string;
  type: T;
  occurredAt: string;
  /** The workspace the artifact belongs to; null when the artifact is already gone. */
  workspaceId: string | null;
  actor: EventActor;
  data: EventPayloads[T];
}

/** The handle durable subscribers write with: the transaction of the change. */
export type EventTx = Pick<Db, 'insert' | 'select' | 'update' | 'delete'>;

type Handler<T extends EventType> = (event: EventEnvelope<T>) => void;
type DurableHandler<T extends EventType> = (event: EventEnvelope<T>, tx: EventTx) => void;

export const SYSTEM_ACTOR: EventActor = { userId: null, via: 'system' };

export class EventBus {
  private readonly immediate: { type: EventType | '*'; handler: Handler<EventType> }[] = [];
  private readonly durable: { type: EventType | '*'; handler: DurableHandler<EventType> }[] = [];

  constructor(
    private readonly db: Db,
    private readonly logger: Logger = silentLogger(),
  ) {}

  /** Runs after the change commits. */
  on<T extends EventType>(type: T | '*', handler: Handler<T>): () => void {
    const entry = { type, handler: handler as unknown as Handler<EventType> };
    this.immediate.push(entry);
    return () => this.immediate.splice(this.immediate.indexOf(entry), 1);
  }

  /** Runs inside the change's transaction. Throwing rolls the change back. */
  onDurable<T extends EventType>(type: T | '*', handler: DurableHandler<T>): () => void {
    const entry = { type, handler: handler as unknown as DurableHandler<EventType> };
    this.durable.push(entry);
    return () => this.durable.splice(this.durable.indexOf(entry), 1);
  }

  /**
   * Inside the change's transaction: builds the event and runs the durable
   * subscribers with the transaction. Call dispatch with what it returns once
   * the transaction has committed.
   */
  record<T extends EventType>(tx: EventTx, type: T, data: EventPayloads[T], actor: EventActor = SYSTEM_ACTOR): EventEnvelope<T> {
    const event: EventEnvelope<T> = { id: newId('evt'), type, occurredAt: nowIso(), workspaceId: workspaceOf(tx, data), actor, data };
    for (const entry of this.durable) {
      if (entry.type === '*' || entry.type === type) entry.handler(event as unknown as EventEnvelope<EventType>, tx);
    }
    return event;
  }

  /** After the commit: runs the immediate subscribers. Never throws. */
  dispatch(event: EventEnvelope): void {
    for (const entry of [...this.immediate]) {
      if (entry.type !== '*' && entry.type !== event.type) continue;
      try {
        entry.handler(event);
      } catch (error) {
        this.logger.error('events.subscriber_failed', { type: event.type, eventId: event.id, error: String(error) });
      }
    }
  }

  /**
   * Runs a synchronous change and records the events it causes in one
   * database transaction, so the webhook outbox rows land with the change or
   * not at all. The services the change calls may open transactions of their
   * own; on the one SQLite connection those become savepoints inside this one.
   * Call dispatch on what it returns when the caller is ready to run the
   * immediate subscribers.
   */
  atomically<R>(change: (record: EventRecorder) => R): Committed<R> {
    const { result, events } = this.db.transaction((tx) => {
      const recorded: EventEnvelope[] = [];
      const record: EventRecorder = (type, data, actor) => {
        recorded.push(this.record(tx, type, data, actor) as unknown as EventEnvelope);
      };
      return { result: change(record), events: recorded };
    });
    return { result, events, dispatch: () => events.forEach((event) => this.dispatch(event)) };
  }

  /**
   * For a change that has already committed on its own: records the event in
   * a transaction of its own, then dispatches it.
   */
  emit<T extends EventType>(type: T, data: EventPayloads[T], actor: EventActor = SYSTEM_ACTOR): EventEnvelope<T> {
    const event = this.db.transaction((tx) => this.record(tx, type, data, actor));
    this.dispatch(event as unknown as EventEnvelope);
    return event;
  }
}

/** The workspace of the artifact an event is about, read in the change's transaction. */
function workspaceOf(tx: EventTx, data: unknown): string | null {
  const artifactId = (data as { artifactId?: unknown }).artifactId;
  if (typeof artifactId !== 'string') return null;
  try {
    return tx.select({ id: artifacts.workspaceId }).from(artifacts).where(eq(artifacts.id, artifactId)).get()?.id ?? null;
  } catch {
    return null;
  }
}

/** The actor of a request's caller: the person, how they acted, and the connection or host they acted through. */
export function actorOf(
  caller:
    | {
        user: { id: string } | null;
        via: EventActor['via'];
        actor?: { kind: 'mcp'; connectionId: string } | { kind: 'host'; hostId: string } | undefined;
      }
    | null
    | undefined,
): EventActor {
  if (!caller) return SYSTEM_ACTOR;
  return {
    userId: caller.user?.id ?? null,
    via: caller.via,
    ...(caller.actor?.kind === 'mcp' ? { connectionId: caller.actor.connectionId } : {}),
    ...(caller.actor?.kind === 'host' ? { hostId: caller.actor.hostId } : {}),
  };
}
