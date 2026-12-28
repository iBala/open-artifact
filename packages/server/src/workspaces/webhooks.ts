/**
 * Webhooks per workspace (DASHBOARDS_PRD.md §7).
 *
 * A workspace admin adds endpoints: a URL, the events it wants and whether it
 * is active. The signing secret is made here, shown once, and stored sealed.
 * This module is the WebhookEndpointSource the outbox (events/webhooks.ts)
 * asks which endpoints an event goes to, how to sign for one, and what body
 * to send.
 *
 * Event names an endpoint can subscribe to: every bus event
 * (artifact.created, artifact.updated, artifact.deleted, comment.created,
 * comment.mentioned, share.changed, data.refreshed), plus dashboard.updated
 * (artifact.updated on a dashboard) and dashboard.refreshed (data.refreshed),
 * or '*' for all.
 *
 * The body follows the artifact's sensitivity: on a sensitive artifact the
 * quoted text a comment hangs on is left out, unless the endpoint belongs to
 * a host granted `webhooks:sensitive`.
 */

import { isIP } from 'node:net';
import { isBlockedAddress } from '../hosts/data-call.js';
import { randomBytes } from 'node:crypto';
import { and, desc, eq, inArray } from 'drizzle-orm';
import type { Db } from '../db/index.js';
import {
  artifacts,
  commentThreads,
  hostApps,
  webhookDeliveries,
  webhookEndpoints,
  type WebhookDeliveryRow,
  type WebhookEndpointRow,
} from '../db/schema.js';
import { ApiError, notFound } from '../errors.js';
import { newId } from '../ids.js';
import { nowIso } from '../time.js';
import { EVENT_TYPES, type EventEnvelope } from '../events/bus.js';
import type { WebhookEndpoint, WebhookEndpointSource } from '../events/webhooks.js';
import { SecretBox } from '../hosts/secret-box.js';

export const WEBHOOK_EVENT_NAMES = [...EVENT_TYPES, 'dashboard.updated', 'dashboard.refreshed'] as const;
export type WebhookEventName = (typeof WEBHOOK_EVENT_NAMES)[number];

const MAX_ENDPOINTS_PER_WORKSPACE = 20;

export interface WebhookEndpointView {
  id: string;
  workspaceId: string;
  url: string;
  events: (WebhookEventName | '*')[];
  active: boolean;
  description: string | null;
  hostId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface WebhookDeliveryView {
  id: string;
  endpointId: string;
  eventId: string;
  eventType: string;
  status: string;
  attempts: number;
  lastStatus: number | null;
  lastError: string | null;
  nextAttemptAt: string;
  createdAt: string;
  deliveredAt: string | null;
  payload: unknown;
}

export interface WorkspaceWebhooksOptions {
  db: Db;
  sessionSecret: string;
  baseUrl: string;
  /** Development and test may post to http:// URLs. */
  allowInsecureUrls: boolean;
  /**
   * Whether an artifact is sensitive. By default: it requires readers to
   * verify, or discourages copying. Dashboards add their `sensitive` flag here.
   */
  sensitiveOf?: (artifactId: string) => boolean;
}

export class WorkspaceWebhooks implements WebhookEndpointSource {
  private readonly db: Db;
  private readonly box: SecretBox;
  /** Replaceable, so the dashboard type can add its own `sensitive` flag. */
  sensitiveOf: (artifactId: string) => boolean;

  constructor(private readonly options: WorkspaceWebhooksOptions) {
    this.db = options.db;
    this.box = new SecretBox(options.sessionSecret, 'webhook-secret');
    this.sensitiveOf = options.sensitiveOf ?? ((artifactId) => this.storedSensitivity(artifactId));
  }

  // ---------------------------------------------------------------------------
  // Endpoints (workspace admins)
  // ---------------------------------------------------------------------------

  list(workspaceId: string): WebhookEndpointView[] {
    return this.db
      .select()
      .from(webhookEndpoints)
      .where(eq(webhookEndpoints.workspaceId, workspaceId))
      .all()
      .map(viewOf);
  }

  /** Creates an endpoint. The secret is returned here and never again. */
  create(
    workspaceId: string,
    input: { url?: unknown; events?: unknown; active?: unknown; description?: unknown; hostId?: unknown },
    createdBy: string | null,
  ): { endpoint: WebhookEndpointView; secret: string } {
    if (this.list(workspaceId).length >= MAX_ENDPOINTS_PER_WORKSPACE) {
      throw new ApiError('validation_failed', `A workspace can have ${MAX_ENDPOINTS_PER_WORKSPACE} webhook endpoints at most.`);
    }
    const secret = newSecret();
    const timestamp = nowIso();
    const row: WebhookEndpointRow = {
      id: newId('whe'),
      workspaceId,
      url: this.requireUrl(input.url),
      secret: this.box.seal(secret),
      events: JSON.stringify(input.events === undefined ? ['*'] : requireEvents(input.events)),
      active: input.active === false ? 0 : 1,
      description: optionalText(input.description),
      hostId: this.optionalHost(input.hostId, workspaceId),
      createdByUserId: createdBy,
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    this.db.insert(webhookEndpoints).values(row).run();
    return { endpoint: viewOf(row), secret };
  }

  update(
    workspaceId: string,
    endpointId: string,
    input: { url?: unknown; events?: unknown; active?: unknown; description?: unknown; hostId?: unknown },
  ): WebhookEndpointView {
    const row = this.requireEndpoint(workspaceId, endpointId);
    const set: Partial<WebhookEndpointRow> = { updatedAt: nowIso() };
    if (input.url !== undefined) set.url = this.requireUrl(input.url);
    if (input.events !== undefined) set.events = JSON.stringify(requireEvents(input.events));
    if (input.active !== undefined) {
      if (typeof input.active !== 'boolean') throw new ApiError('validation_failed', 'active must be true or false.');
      set.active = input.active ? 1 : 0;
    }
    if (input.description !== undefined) set.description = optionalText(input.description);
    if (input.hostId !== undefined) set.hostId = this.optionalHost(input.hostId, workspaceId);
    this.db.update(webhookEndpoints).set(set).where(eq(webhookEndpoints.id, row.id)).run();
    return viewOf({ ...row, ...set });
  }

  /** A new secret, returned once; the old one stops signing at once. */
  rotateSecret(workspaceId: string, endpointId: string): { endpoint: WebhookEndpointView; secret: string } {
    const row = this.requireEndpoint(workspaceId, endpointId);
    const secret = newSecret();
    const updatedAt = nowIso();
    this.db.update(webhookEndpoints).set({ secret: this.box.seal(secret), updatedAt }).where(eq(webhookEndpoints.id, row.id)).run();
    return { endpoint: viewOf({ ...row, updatedAt }), secret };
  }

  /** Removes it. Pending deliveries to it then fail ("The endpoint was removed."). */
  delete(workspaceId: string, endpointId: string): void {
    const row = this.requireEndpoint(workspaceId, endpointId);
    this.db.delete(webhookEndpoints).where(eq(webhookEndpoints.id, row.id)).run();
  }

  /** The delivery log, newest first, for one workspace (optionally one endpoint). */
  deliveries(workspaceId: string, options: { endpointId?: string; limit?: number } = {}): WebhookDeliveryView[] {
    const ids = options.endpointId
      ? [this.requireEndpoint(workspaceId, options.endpointId).id]
      : this.list(workspaceId).map((endpoint) => endpoint.id);
    if (ids.length === 0) return [];
    return this.db
      .select()
      .from(webhookDeliveries)
      .where(inArray(webhookDeliveries.endpointId, ids))
      .orderBy(desc(webhookDeliveries.createdAt))
      .limit(Math.min(Math.max(options.limit ?? 50, 1), 200))
      .all()
      .map(deliveryView);
  }

  /** Sends a delivery again on the worker's next pass, whatever happened to it before. */
  retry(workspaceId: string, deliveryId: string): WebhookDeliveryView {
    const delivery = this.db.select().from(webhookDeliveries).where(eq(webhookDeliveries.id, deliveryId)).get();
    if (!delivery) throw notFound('delivery');
    this.requireEndpoint(workspaceId, delivery.endpointId);
    // A fresh window: a manual retry gets its own 24 hours of backoff.
    const now = nowIso();
    this.db
      .update(webhookDeliveries)
      .set({ status: 'pending', nextAttemptAt: now, createdAt: now })
      .where(eq(webhookDeliveries.id, deliveryId))
      .run();
    return deliveryView({ ...delivery, status: 'pending', nextAttemptAt: now, createdAt: now });
  }

  private requireEndpoint(workspaceId: string, endpointId: string): WebhookEndpointRow {
    const row = this.db
      .select()
      .from(webhookEndpoints)
      .where(and(eq(webhookEndpoints.id, endpointId), eq(webhookEndpoints.workspaceId, workspaceId)))
      .get();
    if (!row) throw notFound('webhook endpoint');
    return row;
  }

  private requireUrl(value: unknown): string {
    let url: URL;
    try {
      url = new URL(String(value));
    } catch {
      throw new ApiError('validation_failed', 'url must be a URL.');
    }
    const insecureOk = this.options.allowInsecureUrls && url.protocol === 'http:';
    if (url.protocol !== 'https:' && !insecureOk) throw new ApiError('validation_failed', 'url must be an https URL.');
    if (url.username || url.password) throw new ApiError('validation_failed', 'url must not carry credentials.');
    const hostname = url.hostname.replace(/^\[|\]$/g, '');
    if (!this.options.allowInsecureUrls && isIP(hostname) && isBlockedAddress(hostname)) {
      throw new ApiError('validation_failed', 'url must not point to a private, loopback, or reserved IP address.');
    }
    return url.toString();
  }

  private optionalHost(value: unknown, workspaceId: string): string | null {
    if (value === undefined || value === null || value === '') return null;
    if (typeof value !== 'string') {
      throw new ApiError('validation_failed', `There is no host app "${String(value)}".`);
    }
    const host = this.db.select().from(hostApps).where(eq(hostApps.id, value)).get();
    if (!host || host.disabledAt !== null || !hostAllowsWorkspace(host.allowedWorkspaces, workspaceId)) {
      throw new ApiError('validation_failed', `Host app "${value}" is not enabled for this workspace.`);
    }
    return value;
  }

  // ---------------------------------------------------------------------------
  // The outbox's source
  // ---------------------------------------------------------------------------

  endpointsFor(event: EventEnvelope): WebhookEndpoint[] {
    if (!event.workspaceId) return [];
    const out: WebhookEndpoint[] = [];
    for (const row of this.db
      .select()
      .from(webhookEndpoints)
      .where(and(eq(webhookEndpoints.workspaceId, event.workspaceId), eq(webhookEndpoints.active, 1)))
      .all()) {
      if (nameFor(event, parseEvents(row.events))) out.push({ id: row.id, url: row.url, events: '*' });
    }
    return out;
  }

  secretFor(endpointId: string): string | null {
    const row = this.db.select({ secret: webhookEndpoints.secret }).from(webhookEndpoints).where(eq(webhookEndpoints.id, endpointId)).get();
    return row ? this.box.open(row.secret) : null;
  }

  payloadFor(event: EventEnvelope, endpoint: WebhookEndpoint): unknown {
    const row = this.db.select().from(webhookEndpoints).where(eq(webhookEndpoints.id, endpoint.id)).get();
    const name = row ? (nameFor(event, parseEvents(row.events)) ?? event.type) : event.type;
    const data = event.data as Record<string, unknown>;
    const artifactId = typeof data.artifactId === 'string' ? data.artifactId : null;
    const artifact = artifactId
      ? this.db
          .select({ id: artifacts.id, slug: artifacts.slug, type: artifacts.type, title: artifacts.title })
          .from(artifacts)
          .where(eq(artifacts.id, artifactId))
          .get()
      : undefined;
    const sensitive = artifactId ? this.sensitiveOf(artifactId) : false;
    const mayQuote = !sensitive || this.hostMayQuote(row?.hostId ?? null, event.workspaceId ?? null);

    const body: Record<string, unknown> = { ...data };
    if (typeof data.threadId === 'string' && (event.type === 'comment.created' || event.type === 'comment.mentioned')) {
      const thread = this.db
        .select({ kind: commentThreads.anchorKind, target: commentThreads.anchorTarget, data: commentThreads.anchorData })
        .from(commentThreads)
        .where(eq(commentThreads.id, data.threadId))
        .get();
      if (thread) {
        body.anchor = { kind: thread.kind, target: thread.target || null };
        if (mayQuote) body.quoted_text = quoteOf(thread.data);
      }
    }
    return {
      id: event.id,
      type: name,
      occurred_at: event.occurredAt,
      workspace_id: event.workspaceId,
      actor: {
        user_id: event.actor.userId,
        via: event.actor.via,
        ...(event.actor.connectionId ? { connection_id: event.actor.connectionId } : {}),
        ...(event.actor.hostId ? { host_id: event.actor.hostId } : {}),
      },
      artifact: artifact
        ? { id: artifact.id, type: artifact.type, title: artifact.title, url: `${this.options.baseUrl}/a/${artifact.slug}`, sensitive }
        : artifactId
          ? { id: artifactId, sensitive }
          : null,
      data: body,
    };
  }

  private hostMayQuote(hostId: string | null, workspaceId: string | null): boolean {
    if (!hostId || !workspaceId) return false;
    const host = this.db
      .select({
        scopes: hostApps.scopes,
        disabledAt: hostApps.disabledAt,
        allowedWorkspaces: hostApps.allowedWorkspaces,
      })
      .from(hostApps)
      .where(eq(hostApps.id, hostId))
      .get();
    if (!host || host.disabledAt !== null || !hostAllowsWorkspace(host.allowedWorkspaces, workspaceId)) return false;
    try {
      const scopes = JSON.parse(host.scopes) as unknown;
      return Array.isArray(scopes) && scopes.includes('webhooks:sensitive');
    } catch {
      return false;
    }
  }

  private storedSensitivity(artifactId: string): boolean {
    const row = this.db
      .select({ verify: artifacts.requireVerification, blockCopy: artifacts.blockCopy })
      .from(artifacts)
      .where(eq(artifacts.id, artifactId))
      .get();
    return row ? row.verify === 1 || row.blockCopy === 1 : false;
  }
}

/** The name an endpoint knows this event by, or null when it did not ask for it. */
export function nameFor(event: EventEnvelope, subscribed: string[]): string | null {
  const isDashboard = (event.data as { type?: unknown }).type === 'dashboard';
  if (event.type === 'artifact.updated' && isDashboard && subscribed.includes('dashboard.updated')) return 'dashboard.updated';
  if (event.type === 'data.refreshed' && subscribed.includes('dashboard.refreshed')) return 'dashboard.refreshed';
  if (subscribed.includes(event.type) || subscribed.includes('*')) return event.type;
  return null;
}

function requireEvents(value: unknown): string[] {
  if (!Array.isArray(value) || value.length === 0 || value.some((entry) => typeof entry !== 'string')) {
    throw new ApiError('validation_failed', `events must be a list: "*" or any of ${WEBHOOK_EVENT_NAMES.join(', ')}.`);
  }
  const unknown = (value as string[]).filter((name) => name !== '*' && !(WEBHOOK_EVENT_NAMES as readonly string[]).includes(name));
  if (unknown.length > 0) {
    throw new ApiError('validation_failed', `Unknown events: ${unknown.join(', ')}. Use "*" or any of ${WEBHOOK_EVENT_NAMES.join(', ')}.`);
  }
  return [...new Set(value as string[])];
}

function parseEvents(stored: string): string[] {
  try {
    const value: unknown = JSON.parse(stored);
    return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : [];
  } catch {
    return [];
  }
}

function optionalText(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') throw new ApiError('validation_failed', 'description must be text.');
  return value.trim().slice(0, 200) || null;
}

function quoteOf(stored: string): string | null {
  try {
    const data = JSON.parse(stored) as { snippet?: unknown };
    return typeof data.snippet === 'string' && data.snippet ? data.snippet : null;
  } catch {
    return null;
  }
}

function newSecret(): string {
  return `whsec_${randomBytes(24).toString('base64url')}`;
}

function hostAllowsWorkspace(stored: string, workspaceId: string): boolean {
  try {
    const parsed = JSON.parse(stored) as unknown;
    return Array.isArray(parsed) && parsed.some((entry) => entry === workspaceId || entry === '*');
  } catch {
    return false;
  }
}

function viewOf(row: WebhookEndpointRow): WebhookEndpointView {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    url: row.url,
    events: parseEvents(row.events) as WebhookEndpointView['events'],
    active: row.active === 1,
    description: row.description,
    hostId: row.hostId,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function deliveryView(row: WebhookDeliveryRow): WebhookDeliveryView {
  let payload: unknown = null;
  try {
    payload = JSON.parse(row.payload);
  } catch {
    payload = null;
  }
  return {
    id: row.id,
    endpointId: row.endpointId,
    eventId: row.eventId,
    eventType: row.eventType,
    status: row.status,
    attempts: row.attempts,
    lastStatus: row.lastStatus,
    lastError: row.lastError,
    nextAttemptAt: row.nextAttemptAt,
    createdAt: row.createdAt,
    deliveredAt: row.deliveredAt,
    payload,
  };
}
