/**
 * Workspace-scoped external Data Connections and durable dataset sync run history.
 *
 * Dashboards reference connections by `connection_id` + relative `resource` path
 * and never hold URLs, API keys, or headers directly. Secrets are encrypted at
 * rest with AES-256-GCM using a key derived from DATA_CONNECTION_KEY (or
 * SESSION_SECRET as fallback) and version-prefixed ("v1:") for rotation.
 */

import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import { and, desc, eq, lt } from 'drizzle-orm';
import type { Db } from '../db/index.js';
import {
  dataConnections,
  datasetSyncRuns,
  type DataConnectionRow,
  type DatasetSyncRunRow,
} from '../db/schema.js';
import { ApiError, notFound } from '../errors.js';
import { newId } from '../ids.js';
import { nowIso } from '../time.js';
import { DataCallError, getFromEndpoint } from '../hosts/data-call.js';

export const CONNECTION_KINDS = ['http', 'internal_metrics'] as const;
export type ConnectionKind = (typeof CONNECTION_KINDS)[number];

export const CONNECTION_AUTH_TYPES = ['none', 'bearer', 'header'] as const;
export type ConnectionAuthType = (typeof CONNECTION_AUTH_TYPES)[number];

export const MAX_CONNECTIONS_PER_WORKSPACE = 50;
const STALE_RUN_MS = 5 * 60 * 1000;

const HEADER_NAME_RE = /^[A-Za-z0-9-]+$/;
const FORBIDDEN_HEADERS = new Set([
  'host',
  'content-length',
  'transfer-encoding',
  'connection',
  'keep-alive',
  'proxy-authorization',
  'proxy-connection',
  'te',
  'trailer',
  'upgrade',
  'cookie',
  'set-cookie',
]);

export interface ConnectionView {
  id: string;
  workspaceId: string;
  teamspaceId: string | null;
  kind: ConnectionKind;
  name: string;
  baseUrl: string | null;
  authType: ConnectionAuthType;
  authHeader: string | null;
  hasSecret: boolean;
  status: 'active' | 'disabled';
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface SyncRunView {
  id: string;
  artifactId: string;
  datasetId: string;
  connectionId: string | null;
  trigger: 'manual' | 'scheduled';
  status: 'running' | 'ok' | 'error';
  rowCount: number | null;
  version: number | null;
  errorMessage: string | null;
  startedAt: string;
  finishedAt: string | null;
}

function toView(row: DataConnectionRow): ConnectionView {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    teamspaceId: row.teamspaceId,
    kind: (CONNECTION_KINDS as readonly string[]).includes(row.kind) ? (row.kind as ConnectionKind) : 'http',
    name: row.name,
    baseUrl: row.baseUrl,
    authType: (CONNECTION_AUTH_TYPES as readonly string[]).includes(row.authType)
      ? (row.authType as ConnectionAuthType)
      : 'none',
    authHeader: row.authHeader,
    hasSecret: Boolean(row.secretEnc),
    status: row.status === 'disabled' ? 'disabled' : 'active',
    createdBy: row.createdBy,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function toRunView(row: DatasetSyncRunRow): SyncRunView {
  return {
    id: row.id,
    artifactId: row.artifactId,
    datasetId: row.datasetId,
    connectionId: row.connectionId,
    trigger: row.trigger === 'scheduled' ? 'scheduled' : 'manual',
    status: row.status === 'ok' ? 'ok' : row.status === 'error' ? 'error' : 'running',
    rowCount: row.rowCount,
    version: row.version,
    errorMessage: row.errorMessage,
    startedAt: row.startedAt,
    finishedAt: row.finishedAt,
  };
}

export function validateHeaderName(name: unknown): string {
  if (typeof name !== 'string') throw new ApiError('validation_failed', 'authHeader must be a string.');
  const trimmed = name.trim();
  if (!trimmed || trimmed.length > 80 || !HEADER_NAME_RE.test(trimmed)) {
    throw new ApiError('validation_failed', 'authHeader must contain only letters, digits, and hyphens.');
  }
  const lower = trimmed.toLowerCase();
  if (FORBIDDEN_HEADERS.has(lower) || lower.startsWith('x-forwarded-')) {
    throw new ApiError('validation_failed', `Header "${trimmed}" is not allowed.`);
  }
  return trimmed;
}

export function validateBaseUrl(raw: unknown, allowInsecure: boolean): string {
  if (typeof raw !== 'string' || !raw.trim()) {
    throw new ApiError('validation_failed', 'baseUrl is required for HTTP connections.');
  }
  let parsed: URL;
  try {
    parsed = new URL(raw.trim());
  } catch {
    throw new ApiError('validation_failed', 'baseUrl must be a valid URL.');
  }
  if (parsed.protocol !== 'https:' && !(allowInsecure && parsed.protocol === 'http:')) {
    throw new ApiError('validation_failed', 'baseUrl must use https://.');
  }
  if (parsed.username || parsed.password) {
    throw new ApiError('validation_failed', 'Put credentials in the secret field, not in baseUrl.');
  }
  return parsed.toString().replace(/\/+$/, '');
}

/**
 * Safely joins a connection's baseUrl with a dataset's relative resource path
 * and optional query params, ensuring the resulting origin cannot change.
 */
export function buildConnectionUrl(
  baseUrl: string,
  resource: string,
  params?: Record<string, string | number | boolean | null>,
): string {
  const clean = resource.trim();
  if (!clean || clean.includes('..') || clean.startsWith('//') || /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(clean)) {
    throw new ApiError('validation_failed', 'resource must be a relative path without ".." or a URL scheme.');
  }
  const base = new URL(`${baseUrl.replace(/\/+$/, '')}/`);
  const rel = clean.replace(/^\/+/, '');
  const joined = new URL(rel, base);
  if (joined.origin !== base.origin) {
    throw new ApiError('validation_failed', 'resource must stay on the same origin as the connection baseUrl.');
  }
  if (params) {
    for (const [k, v] of Object.entries(params)) {
      if (v !== null && v !== undefined) joined.searchParams.set(k, String(v));
    }
  }
  return joined.toString();
}

export class ConnectionService {
  private readonly key: Buffer;

  constructor(
    private readonly db: Db,
    secretSeed: string,
    private readonly allowInsecure: boolean,
    private readonly allowPrivate: boolean,
  ) {
    if (!secretSeed || !secretSeed.trim()) {
      throw new Error('ConnectionService requires a non-empty secretSeed.');
    }
    this.key = Buffer.from(hkdfSync('sha256', secretSeed, 'oa-connection-salt', 'oa-connection-secret-v1', 32));
  }

  encryptSecret(plain: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv);
    const enc = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return `v1:${iv.toString('base64url')}:${tag.toString('base64url')}:${enc.toString('base64url')}`;
  }

  decryptSecret(stored: string | null): string | null {
    if (!stored) return null;
    const parts = stored.split(':');
    if (parts.length !== 4 || parts[0] !== 'v1') {
      throw new ApiError('internal_error', 'Stored connection secret uses an unsupported format.');
    }
    const iv = Buffer.from(parts[1]!, 'base64url');
    const tag = Buffer.from(parts[2]!, 'base64url');
    const data = Buffer.from(parts[3]!, 'base64url');
    const decipher = createDecipheriv('aes-256-gcm', this.key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
  }

  list(workspaceId: string): ConnectionView[] {
    return this.db
      .select()
      .from(dataConnections)
      .where(eq(dataConnections.workspaceId, workspaceId))
      .orderBy(desc(dataConnections.createdAt))
      .all()
      .map(toView);
  }

  findRow(id: string): DataConnectionRow | undefined {
    return this.db.select().from(dataConnections).where(eq(dataConnections.id, id)).get();
  }

  getRow(id: string): DataConnectionRow {
    const row = this.findRow(id);
    if (!row) throw notFound('connection');
    return row;
  }

  create(
    workspaceId: string,
    actorId: string,
    input: {
      kind?: unknown;
      name?: unknown;
      teamspaceId?: unknown;
      baseUrl?: unknown;
      authType?: unknown;
      authHeader?: unknown;
      secret?: unknown;
    },
    isInstanceAdmin: boolean,
  ): ConnectionView {
    const existingCount = this.db
      .select({ id: dataConnections.id })
      .from(dataConnections)
      .where(eq(dataConnections.workspaceId, workspaceId))
      .all().length;
    if (existingCount >= MAX_CONNECTIONS_PER_WORKSPACE) {
      throw new ApiError('validation_failed', `A workspace can have at most ${MAX_CONNECTIONS_PER_WORKSPACE} connections.`);
    }

    const kind = typeof input.kind === 'string' && (CONNECTION_KINDS as readonly string[]).includes(input.kind)
      ? (input.kind as ConnectionKind)
      : null;
    if (!kind) {
      throw new ApiError('validation_failed', `kind must be one of: ${CONNECTION_KINDS.join(', ')}.`);
    }
    if (kind === 'internal_metrics' && !isInstanceAdmin) {
      throw new ApiError('forbidden', 'Only an instance admin can create an internal_metrics connection.');
    }

    const name = typeof input.name === 'string' ? input.name.trim() : '';
    if (!name || name.length > 120) {
      throw new ApiError('validation_failed', 'name is required (1–120 characters).');
    }

    const teamspaceId =
      input.teamspaceId === undefined || input.teamspaceId === null || input.teamspaceId === ''
        ? null
        : typeof input.teamspaceId === 'string'
          ? input.teamspaceId.trim()
          : null;

    let baseUrl: string | null = null;
    let authType: ConnectionAuthType = 'none';
    let authHeader: string | null = null;
    let secretEnc: string | null = null;

    if (kind === 'http') {
      baseUrl = validateBaseUrl(input.baseUrl, this.allowInsecure);
      const rawAuth = input.authType === undefined ? 'none' : input.authType;
      if (typeof rawAuth !== 'string' || !(CONNECTION_AUTH_TYPES as readonly string[]).includes(rawAuth)) {
        throw new ApiError('validation_failed', `authType must be one of: ${CONNECTION_AUTH_TYPES.join(', ')}.`);
      }
      authType = rawAuth as ConnectionAuthType;
      if (authType === 'header') {
        authHeader = validateHeaderName(input.authHeader);
      }
      if (authType !== 'none') {
        if (typeof input.secret !== 'string' || !input.secret.trim()) {
          throw new ApiError('validation_failed', 'secret is required when authType is bearer or header.');
        }
        secretEnc = this.encryptSecret(input.secret.trim());
      }
    }

    const timestamp = nowIso();
    const row: DataConnectionRow = {
      id: newId('conn'),
      workspaceId,
      teamspaceId,
      kind,
      name,
      baseUrl,
      authType,
      authHeader,
      secretEnc,
      configJson: '{}',
      status: 'active',
      createdBy: actorId,
      createdAt: timestamp,
      updatedAt: timestamp,
    };

    this.db.insert(dataConnections).values(row).run();
    return toView(row);
  }

  update(
    workspaceId: string,
    id: string,
    input: {
      name?: unknown;
      baseUrl?: unknown;
      authType?: unknown;
      authHeader?: unknown;
      secret?: unknown;
      status?: unknown;
    },
  ): ConnectionView {
    const existing = this.getRow(id);
    if (existing.workspaceId !== workspaceId) throw notFound('connection');

    const patch: Partial<DataConnectionRow> = { updatedAt: nowIso() };
    if (input.name !== undefined) {
      const name = typeof input.name === 'string' ? input.name.trim() : '';
      if (!name || name.length > 120) throw new ApiError('validation_failed', 'name must be 1–120 characters.');
      patch.name = name;
    }
    if (input.status !== undefined) {
      if (input.status !== 'active' && input.status !== 'disabled') {
        throw new ApiError('validation_failed', 'status must be "active" or "disabled".');
      }
      patch.status = input.status;
    }
    if (existing.kind === 'http') {
      if (input.baseUrl !== undefined) {
        patch.baseUrl = validateBaseUrl(input.baseUrl, this.allowInsecure);
      }
      if (input.authType !== undefined) {
        if (typeof input.authType !== 'string' || !(CONNECTION_AUTH_TYPES as readonly string[]).includes(input.authType)) {
          throw new ApiError('validation_failed', `authType must be one of: ${CONNECTION_AUTH_TYPES.join(', ')}.`);
        }
        patch.authType = input.authType;
        if (input.authType === 'none') {
          patch.authHeader = null;
          patch.secretEnc = null;
        }
      }
      const nextAuth = patch.authType ?? existing.authType;
      const hasNewSecret = typeof input.secret === 'string' && input.secret.trim().length > 0;
      if (
        patch.baseUrl !== undefined &&
        patch.baseUrl !== existing.baseUrl &&
        existing.secretEnc !== null &&
        nextAuth !== 'none' &&
        !hasNewSecret
      ) {
        throw new ApiError(
          'validation_failed',
          'Changing baseUrl on an authenticated connection requires supplying a new secret or switching authType to "none".',
        );
      }
      if (nextAuth === 'header' && input.authHeader !== undefined) {
        patch.authHeader = validateHeaderName(input.authHeader);
      }
      if (hasNewSecret) {
        patch.secretEnc = this.encryptSecret((input.secret as string).trim());
      }
    }

    this.db.update(dataConnections).set(patch).where(eq(dataConnections.id, existing.id)).run();
    return toView(this.getRow(existing.id));
  }

  delete(workspaceId: string, id: string): void {
    const existing = this.getRow(id);
    if (existing.workspaceId !== workspaceId) throw notFound('connection');
    this.db.delete(dataConnections).where(eq(dataConnections.id, existing.id)).run();
  }

  authHeadersFor(row: DataConnectionRow): Record<string, string> {
    if (row.authType === 'none') return {};
    const secret = this.decryptSecret(row.secretEnc);
    if (!secret) return {};
    if (row.authType === 'bearer') return { Authorization: `Bearer ${secret}` };
    if (row.authType === 'header' && row.authHeader) return { [row.authHeader]: secret };
    return {};
  }

  async test(workspaceId: string, id: string): Promise<{ ok: boolean; status?: number; latencyMs: number; error?: string }> {
    const row = this.getRow(id);
    if (row.workspaceId !== workspaceId) throw notFound('connection');
    const started = Date.now();
    if (row.kind === 'internal_metrics') {
      return { ok: true, status: 200, latencyMs: Date.now() - started };
    }
    if (!row.baseUrl) {
      return { ok: false, latencyMs: Date.now() - started, error: 'Connection has no baseUrl.' };
    }
    try {
      const res = await getFromEndpoint({
        url: row.baseUrl,
        headers: this.authHeadersFor(row),
        timeoutMs: 8_000,
        maxBytes: 256 * 1024,
        allowInsecure: this.allowInsecure,
        allowPrivate: this.allowPrivate,
      });
      return {
        ok: res.status >= 200 && res.status < 400,
        status: res.status,
        latencyMs: Date.now() - started,
        ...(res.status >= 400 ? { error: `Endpoint responded with HTTP ${res.status}.` } : {}),
      };
    } catch (err) {
      return {
        ok: false,
        latencyMs: Date.now() - started,
        error: err instanceof DataCallError || err instanceof Error ? err.message : 'Connection test failed.',
      };
    }
  }

  // ---------------------------------------------------------------------------
  // Durable sync run tracking & stale-run lease recovery
  // ---------------------------------------------------------------------------

  recoverStaleRuns(): number {
    const cutoff = new Date(Date.now() - STALE_RUN_MS).toISOString();
    const res = this.db
      .update(datasetSyncRuns)
      .set({
        status: 'error',
        errorMessage: 'Sync interrupted or timed out.',
        finishedAt: nowIso(),
      })
      .where(and(eq(datasetSyncRuns.status, 'running'), lt(datasetSyncRuns.startedAt, cutoff)))
      .run();
    return res.changes;
  }

  hasActiveRun(artifactId: string, datasetId: string): boolean {
    this.recoverStaleRuns();
    const active = this.db
      .select({ id: datasetSyncRuns.id })
      .from(datasetSyncRuns)
      .where(
        and(
          eq(datasetSyncRuns.artifactId, artifactId),
          eq(datasetSyncRuns.datasetId, datasetId),
          eq(datasetSyncRuns.status, 'running'),
        ),
      )
      .get();
    return active !== undefined;
  }

  startRun(input: {
    artifactId: string;
    datasetId: string;
    connectionId: string | null;
    trigger: 'manual' | 'scheduled';
  }): string {
    const id = newId('dsr');
    this.db
      .insert(datasetSyncRuns)
      .values({
        id,
        artifactId: input.artifactId,
        datasetId: input.datasetId,
        connectionId: input.connectionId,
        trigger: input.trigger,
        status: 'running',
        rowCount: null,
        version: null,
        errorMessage: null,
        startedAt: nowIso(),
        finishedAt: null,
      })
      .run();
    return id;
  }

  finishRun(
    id: string,
    result: { status: 'ok'; rowCount: number; version: number | null } | { status: 'error'; errorMessage: string },
  ): void {
    this.db
      .update(datasetSyncRuns)
      .set({
        status: result.status,
        rowCount: result.status === 'ok' ? result.rowCount : null,
        version: result.status === 'ok' ? result.version : null,
        errorMessage: result.status === 'error' ? result.errorMessage.slice(0, 500) : null,
        finishedAt: nowIso(),
      })
      .where(eq(datasetSyncRuns.id, id))
      .run();
  }

  latestRun(artifactId: string, datasetId: string): SyncRunView | null {
    const row = this.db
      .select()
      .from(datasetSyncRuns)
      .where(and(eq(datasetSyncRuns.artifactId, artifactId), eq(datasetSyncRuns.datasetId, datasetId)))
      .orderBy(desc(datasetSyncRuns.startedAt))
      .get();
    return row ? toRunView(row) : null;
  }

  listRuns(artifactId: string, limit = 20): SyncRunView[] {
    return this.db
      .select()
      .from(datasetSyncRuns)
      .where(eq(datasetSyncRuns.artifactId, artifactId))
      .orderBy(desc(datasetSyncRuns.startedAt))
      .limit(Math.max(1, Math.min(limit, 100)))
      .all()
      .map(toRunView);
  }
}
