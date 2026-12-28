/**
 * Webhooks: an outbox written in the change's transaction, and a worker that
 * sends from it (DASHBOARDS_PRD.md F7, §7).
 *
 * Which endpoints exist, and their secrets, come from a WebhookEndpointSource.
 * This instance has none configured until workspaces add per-workspace
 * webhooks; that lane implements the source and nothing else here changes.
 *
 * Every delivery is signed: `X-OA-Signature: t=<unix seconds>,v1=<hex>` where
 * the hex is HMAC-SHA256 of `${t}.${body}` with the endpoint's secret. It
 * carries `X-OA-Event-Id`, the same on every retry, so a receiver can drop
 * duplicates. Failures retry with exponential backoff for 24 hours, then the
 * delivery is marked failed. Each attempt is recorded on the row, which is the
 * delivery log a settings page can show.
 */

import { createHmac } from 'node:crypto';
import { postToHost } from '../hosts/data-call.js';
import { and, asc, eq, lte } from 'drizzle-orm';
import type { Db } from '../db/index.js';
import { webhookDeliveries, type WebhookDeliveryRow } from '../db/schema.js';
import { newId } from '../ids.js';
import { silentLogger, type Logger } from '../logging.js';
import type { EventBus, EventEnvelope, EventType } from './bus.js';

export interface WebhookEndpoint {
  id: string;
  url: string;
  /** The events it wants; '*' for all. */
  events: readonly EventType[] | '*';
}

export interface WebhookEndpointSource {
  /** The endpoints an event goes to (the workspace's webhooks, a host's URL). */
  endpointsFor(event: EventEnvelope): WebhookEndpoint[];
  /** The signing secret of an endpoint, read at send time. Null when it was removed. */
  secretFor(endpointId: string): string | null;
  /**
   * The JSON body sent to one endpoint. Optional: by default the whole event.
   * The place to leave out what a sensitive artifact must not send.
   */
  payloadFor?(event: EventEnvelope, endpoint: WebhookEndpoint): unknown;
}

/** No webhooks configured: nothing is written to the outbox. */
export const NO_WEBHOOKS: WebhookEndpointSource = {
  endpointsFor: () => [],
  secretFor: () => null,
};

/** How long a delivery keeps being retried. */
export const RETRY_WINDOW_MS = 24 * 60 * 60 * 1000;
const FIRST_RETRY_MS = 30 * 1000;
const MAX_RETRY_MS = 60 * 60 * 1000;
const SEND_TIMEOUT_MS = 10 * 1000;

/** The wait before attempt `attempts + 1`, after `attempts` failures. */
export function backoffMs(attempts: number): number {
  return Math.min(MAX_RETRY_MS, FIRST_RETRY_MS * 2 ** Math.max(0, attempts - 1));
}

export function signatureFor(secret: string, timestamp: number, body: string): string {
  return `t=${timestamp},v1=${createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex')}`;
}

/**
 * Subscribes the outbox to the bus: one row per event per endpoint, written in
 * the same transaction as the change that caused it.
 */
export function attachWebhookOutbox(bus: EventBus, source: WebhookEndpointSource): () => void {
  return bus.onDurable('*', (event, tx) => {
    // Live docs write a snapshot as people type; only versioned changes are news.
    if (event.type === 'artifact.updated' && !(event as EventEnvelope<'artifact.updated'>).data.versioned) return;
    for (const endpoint of source.endpointsFor(event)) {
      if (endpoint.events !== '*' && !endpoint.events.includes(event.type)) continue;
      const body = source.payloadFor ? source.payloadFor(event, endpoint) : event;
      tx.insert(webhookDeliveries)
        .values({
          id: newId('whd'),
          eventId: event.id,
          eventType: event.type,
          endpointId: endpoint.id,
          url: endpoint.url,
          payload: JSON.stringify(body),
          status: 'pending',
          attempts: 0,
          nextAttemptAt: event.occurredAt,
          createdAt: event.occurredAt,
        })
        .run();
    }
  });
}

export interface WebhookWorkerOptions {
  db: Db;
  source: WebhookEndpointSource;
  /** Overridable in tests so nothing leaves the process. */
  fetch?: typeof fetch;
  /** Allow plain http:// webhook URLs (development/tests only). */
  allowInsecure?: boolean;
  /** Allow private/loopback webhook addresses (development/tests only). */
  allowPrivate?: boolean;
  logger?: Logger;
  now?: () => number;
  /** How many due deliveries one pass sends. */
  batchSize?: number;
}

export class WebhookWorker {
  private timer: ReturnType<typeof setInterval> | null = null;
  private running: Promise<unknown> | null = null;
  private readonly customFetch: typeof fetch | undefined;
  private readonly allowInsecure: boolean;
  private readonly allowPrivate: boolean;
  private readonly logger: Logger;
  private readonly now: () => number;

  constructor(private readonly options: WebhookWorkerOptions) {
    this.customFetch = options.fetch;
    this.allowInsecure = options.allowInsecure ?? false;
    this.allowPrivate = options.allowPrivate ?? false;
    this.logger = options.logger ?? silentLogger();
    this.now = options.now ?? Date.now;
  }

  /** Sends every delivery that is due, once. */
  async runOnce(): Promise<{ delivered: number; retrying: number; failed: number }> {
    const { db } = this.options;
    const nowIso = new Date(this.now()).toISOString();
    const due = db
      .select()
      .from(webhookDeliveries)
      .where(and(eq(webhookDeliveries.status, 'pending'), lte(webhookDeliveries.nextAttemptAt, nowIso)))
      .orderBy(asc(webhookDeliveries.nextAttemptAt))
      .limit(this.options.batchSize ?? 50)
      .all();
    const tally = { delivered: 0, retrying: 0, failed: 0 };
    for (const delivery of due) {
      const outcome = await this.attempt(delivery);
      tally[outcome] += 1;
    }
    return tally;
  }

  private async attempt(delivery: WebhookDeliveryRow): Promise<'delivered' | 'retrying' | 'failed'> {
    const { db, source } = this.options;
    const attempts = delivery.attempts + 1;
    const secret = source.secretFor(delivery.endpointId);
    if (secret === null) {
      db.update(webhookDeliveries)
        .set({ status: 'failed', attempts, lastError: 'The endpoint was removed.' })
        .where(eq(webhookDeliveries.id, delivery.id))
        .run();
      return 'failed';
    }

    const timestamp = Math.floor(this.now() / 1000);
    const headers: Record<string, string> = {
      'content-type': 'application/json',
      'user-agent': 'OpenArtifact-Webhooks/1',
      'x-oa-event': delivery.eventType,
      'x-oa-event-id': delivery.eventId,
      'x-oa-delivery': delivery.id,
      'x-oa-signature': signatureFor(secret, timestamp, delivery.payload),
    };
    let status: number | null = null;
    let error: string | null = null;
    try {
      if (this.customFetch) {
        const response = await this.customFetch(delivery.url, {
          method: 'POST',
          headers,
          body: delivery.payload,
          redirect: 'manual',
          signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
        });
        status = response.status;
      } else {
        const response = await postToHost({
          url: delivery.url,
          body: delivery.payload,
          headers,
          timeoutMs: SEND_TIMEOUT_MS,
          maxBytes: 64 * 1024,
          allowInsecure: this.allowInsecure,
          allowPrivate: this.allowPrivate,
        });
        status = response.status;
      }
      if (status < 200 || status >= 300) error = `Answered ${status}.`;
    } catch (caught) {
      error = caught instanceof Error ? caught.message : String(caught);
    }

    if (error === null) {
      db.update(webhookDeliveries)
        .set({ status: 'delivered', attempts, lastStatus: status, lastError: null, deliveredAt: new Date(this.now()).toISOString() })
        .where(eq(webhookDeliveries.id, delivery.id))
        .run();
      return 'delivered';
    }

    const next = this.now() + backoffMs(attempts);
    const givesUp = next - Date.parse(delivery.createdAt) > RETRY_WINDOW_MS;
    db.update(webhookDeliveries)
      .set({
        status: givesUp ? 'failed' : 'pending',
        attempts,
        lastStatus: status,
        lastError: error.slice(0, 500),
        nextAttemptAt: new Date(next).toISOString(),
      })
      .where(eq(webhookDeliveries.id, delivery.id))
      .run();
    this.logger.info('webhooks.attempt_failed', { deliveryId: delivery.id, attempts, error, givesUp });
    return givesUp ? 'failed' : 'retrying';
  }

  /** Sends due deliveries every `intervalMs` until stopped. One pass at a time. */
  start(intervalMs = 15_000): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      if (this.running) return;
      this.running = this.runOnce()
        .catch((error: unknown) => this.logger.error('webhooks.pass_failed', { error: String(error) }))
        .finally(() => {
          this.running = null;
        });
    }, intervalMs);
    this.timer.unref?.();
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await this.running;
  }
}
