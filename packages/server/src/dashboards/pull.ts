/**
 * Pull refresh (DASHBOARDS_PRD.md §5): Open Artifact asks a host for a
 * dataset's rows, for one viewer.
 *
 * A dataset's source is `{host_id, dataset, params}`. The URL is always the
 * host's registered data endpoint, never anything from the dashboard; the
 * dataset must be one the host lists in its catalogue, and the params must
 * fit the schema it published for it.
 *
 * The request is signed with Open Artifact's own key (an `oa-data+jwt` JWS,
 * verifiable at /.well-known/jwks.json) and carries the viewer's identity at
 * the host, never their token. The token binds the exact body by its sha256.
 *
 * The answer's scope decides where it goes:
 * - `workspace` (shared datasets only): written as a new shared dataset
 *   version through the ops kernel, like put_dataset; everyone sees it.
 * - `viewer` (per_viewer datasets only): never written anywhere. Kept in
 *   memory for that viewer alone, for max_age (at most 10 minutes), in a
 *   bounded cache keyed by (artifact, source, params, filters, viewer).
 * A scope that does not match the dataset's access is refused and nothing is
 * stored.
 *
 * Load control: identical concurrent pulls share one host call; each viewer
 * and each dashboard has a rate limit on host calls; the call times out after
 * 10 seconds; a failure keeps the last data and answers `refresh_failed`.
 */

import { createHash } from 'node:crypto';
import { z } from 'zod';
import {
  Column,
  canonicalJson,
  didYouMean,
  inferSchema,
  isConnectionDataSource,
  isHostDataSource,
  prepareDataset,
  type ConnectionDataSource,
  type DataSource,
  type DatasetRef,
  type FilterValues,
  type HostDataSource,
  type Row,
} from '@open-artifact/dashboard';
import type { AppContext } from '../http/app.js';
import type { Caller } from '../auth/caller.js';
import type { DataConnectionRow, HostAppRow } from '../db/schema.js';
import { ApiError } from '../errors.js';
import { newId } from '../ids.js';
import { trustedCaller } from '../auth/caller.js';
import { canAccess } from '../artifacts/access.js';
import { checkParams, readCatalogue } from '../hosts/data-catalogue.js';
import { DataCallError, getFromEndpoint, postToHost } from '../hosts/data-call.js';
import { buildConnectionUrl } from '../connections/service.js';
import { fetchInternalMetrics } from '../connections/internal-metrics.js';
import type { RateLimit } from '../http/rate-limit.js';
import type { DashboardService } from './service.js';

/** The `typ` of the JWS Open Artifact signs its data requests with. */
export const DATA_REQUEST_TYP = 'oa-data+jwt';
/** How long that token lives. */
export const DATA_REQUEST_TOKEN_SECONDS = 60;
/** The sub sent for a viewer who did not sign in through the host (when the host allows them). */
export const OA_VIEWER_SUB_PREFIX = 'oa:';

export interface PullOptions {
  /** The whole host call, in milliseconds. */
  timeoutMs: number;
  /** A viewer's rows are kept at most this long, whatever max_age says. */
  maxAgeCapSeconds: number;
  /** When the host sends no max_age. */
  defaultMaxAgeSeconds: number;
  /** After max_age, rows are still kept this long to show if a refresh fails. */
  staleSeconds: number;
  /** The viewer cache: at most this many entries and bytes. */
  cacheEntries: number;
  cacheBytes: number;
  /** Host calls per viewer, and per dashboard. */
  viewerLimit: RateLimit;
  dashboardLimit: RateLimit;
  /** Plain http:// data endpoints (outside production). */
  allowInsecure: boolean;
  /** Private, loopback and link-local addresses. */
  allowPrivate: boolean;
}

export function defaultPullOptions(context: AppContext): PullOptions {
  return {
    timeoutMs: 10_000,
    maxAgeCapSeconds: 600,
    defaultMaxAgeSeconds: 60,
    staleSeconds: 3600,
    cacheEntries: 1000,
    cacheBytes: 128 * 1024 * 1024,
    viewerLimit: { limit: 60, windowSeconds: 60 },
    dashboardLimit: { limit: 600, windowSeconds: 60 },
    allowInsecure: !context.config.isProduction,
    allowPrivate: context.config.hosts.allowPrivateDataEndpoints,
  };
}

/** Why a pull failed, as `details.reason` of a refresh_failed error. */
export type PullFailure =
  | 'unknown_host'
  | 'host_disabled'
  | 'no_data_endpoint'
  | 'unknown_dataset'
  | 'invalid_params'
  | 'workspace_not_allowed'
  | 'no_source'
  | 'host_error'
  | 'bad_response'
  | 'scope_mismatch'
  | 'invalid_rows'
  | DataCallError['reason'];

export function remediationFor(reason: PullFailure, extra: Record<string, unknown> = {}): string {
  switch (reason) {
    case 'no_source':
      return 'Attach a data connection or host app to this dataset in Editing mode (or via MCP set_data_source).';
    case 'unknown_host':
      return 'Check that the data connection or host app still exists in Settings and re-link this dataset.';
    case 'host_disabled':
      return 'Re-enable the data connection or host app in Settings, then click Refresh again.';
    case 'no_data_endpoint':
      return 'Set a valid base URL / data endpoint on the connection in Settings.';
    case 'workspace_not_allowed':
      return 'Move this dashboard into the connection’s workspace/teamspace, or broaden the connection’s scope in Settings.';
    case 'unknown_dataset':
      return 'Check that the dataset/resource name matches what the upstream source exposes.';
    case 'invalid_params':
      return 'Review the dataset’s query or filter parameters so they match the source schema.';
    case 'host_error': {
      const status = typeof extra.status === 'number' ? extra.status : null;
      if (status === 401 || status === 403) {
        return 'Check or rotate the connection’s API key or credentials in Settings.';
      }
      if (status === 404) {
        return 'Verify the endpoint path or resource name on the data connection.';
      }
      if (status && status >= 500) {
        return 'The upstream data source returned a server error. Wait a moment and retry, or check the upstream service.';
      }
      return 'Check the upstream data source logs and connection settings, then retry.';
    }
    case 'bad_response':
      return 'Ensure the upstream endpoint returns valid JSON matching the expected dataset format.';
    case 'scope_mismatch':
      return 'Update the dataset’s access mode (shared vs. per_viewer) to match the scope returned by the host.';
    case 'invalid_rows':
      return 'Fix the upstream payload so every row matches the dataset column types.';
    case 'timeout':
      return 'The upstream source took too long to respond. Optimize the query or check upstream latency and retry.';
    case 'insecure_url':
    case 'too_large':
      return 'Verify the connection URL is HTTPS, publicly reachable from this server, and returns a response under the size limit.';
    default:
      return 'Check the data connection configuration and try refreshing again.';
  }
}

export function refreshFailed(reason: PullFailure, message: string, extra: Record<string, unknown> = {}): ApiError {
  const remediation = typeof extra.remediation === 'string' ? extra.remediation : remediationFor(reason, extra);
  return new ApiError('refresh_failed', `Couldn't refresh: ${message}`, { reason, remediation, ...extra });
}

/** What the host answers. */
const HostAnswer = z.object({
  schema: z.array(Column).min(1).max(500).optional(),
  rows: z.union([z.array(z.unknown()), z.record(z.string(), z.unknown())]),
  as_of: z.string().max(40).optional(),
  scope: z.enum(['viewer', 'workspace']),
  max_age: z.number().min(0).optional(),
});

/** One viewer's rows of one dataset. */
export interface ViewerRows {
  schema: Column[];
  rows: Row[];
  as_of: string;
  fetched_at: string;
  /** Served from memory rather than a host call. */
  cached: boolean;
  /** Older than max_age: the refresh failed (or was limited), so these are the last rows. */
  stale?: boolean;
  /** Why the rows are stale. */
  refresh_error?: { code: string; message: string };
}

interface CacheEntry {
  schema: Column[];
  rows: Row[];
  asOf: string;
  fetchedAt: number;
  freshUntil: number;
  keepUntil: number;
  bytes: number;
}

/** A small LRU for viewers' rows. Memory only: per-viewer rows are never written anywhere. */
class ViewerCache {
  private readonly entries = new Map<string, CacheEntry>();
  private total = 0;

  constructor(private readonly limits: () => { entries: number; bytes: number }) {}

  get(key: string, now: number): CacheEntry | undefined {
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    if (entry.keepUntil <= now) {
      this.delete(key);
      return undefined;
    }
    this.entries.delete(key);
    this.entries.set(key, entry);
    return entry;
  }

  set(key: string, entry: CacheEntry): void {
    const { entries, bytes } = this.limits();
    this.delete(key);
    if (entry.bytes > bytes) return;
    this.entries.set(key, entry);
    this.total += entry.bytes;
    for (const [oldest, value] of this.entries) {
      if (this.entries.size <= entries && this.total <= bytes) break;
      this.entries.delete(oldest);
      this.total -= value.bytes;
    }
  }

  delete(key: string): void {
    const entry = this.entries.get(key);
    if (!entry) return;
    this.entries.delete(key);
    this.total -= entry.bytes;
  }

  /** Forgets everything of one artifact (it was deleted). */
  forgetArtifact(artifactId: string): void {
    for (const key of [...this.entries.keys()]) if (key.startsWith(`${artifactId}|`)) this.delete(key);
  }

  /** Forgets one person's rows (their sessions were revoked, or a share removed). */
  forgetUser(userId: string): void {
    for (const key of [...this.entries.keys()]) if (key.endsWith(`|${userId}`)) this.delete(key);
  }

    get size(): number {
    return this.entries.size;
  }

  clear(): void {
    this.entries.clear();
    this.total = 0;
  }
}

function hashOf(value: unknown): string {
  return createHash('sha256').update(canonicalJson(value ?? null)).digest('base64url').slice(0, 32);
}

interface Viewer {
  sub: string;
  wid: string;
  kind: 'host' | 'oa';
  email?: string;
}

interface HostCall {
  schema: Column[];
  rows: Row[];
  bytes: number;
  asOf: string;
  scope: 'viewer' | 'workspace';
  maxAgeSeconds: number;
}

export class PullService {
  readonly options: PullOptions;
  readonly cache: ViewerCache;
  private readonly inflight = new Map<string, Promise<HostCall>>();
  /** Host calls made, for tests and the log. */
  calls = 0;

  constructor(
    private readonly context: AppContext,
    private readonly dashboards: DashboardService,
    options: Partial<PullOptions> = {},
  ) {
    this.options = { ...defaultPullOptions(context), ...options };
    this.cache = new ViewerCache(() => ({ entries: this.options.cacheEntries, bytes: this.options.cacheBytes }));
    context.events.on('artifact.deleted', (event) => this.cache.forgetArtifact(event.data.artifactId));
    context.events.on('share.changed', (event) => {
      // Access may have narrowed: drop this artifact's rows so the next load
      // asks the host again, after the access check.
      this.cache.forgetArtifact(event.data.artifactId);
    });
  }

  // ---------------------------------------------------------------------------
  // Sources: checked when an op sets one, and before every pull
  // ---------------------------------------------------------------------------

  /**
   * What is wrong with a source for a dashboard in this workspace; empty when
   * it can be pulled. Each problem names the field and what to do.
   */
  sourceProblems(
    workspaceId: string | null,
    source: DataSource,
    label: string,
    teamspaceId: string | null = null,
  ): string[] {
    const workspace = workspaceId ?? 'wsp_default';
    if (isConnectionDataSource(source)) {
      const conn = this.context.connections.findRow(source.connection_id);
      if (!conn) {
        return [`${label}: source.connection_id "${source.connection_id}" is not a registered data connection`];
      }
      if (conn.status !== 'active') {
        return [`${label}: data connection "${conn.name}" is disabled`];
      }
      if (conn.workspaceId !== workspace) {
        return [`${label}: data connection "${conn.name}" belongs to another workspace`];
      }
      if (conn.teamspaceId && conn.teamspaceId !== teamspaceId) {
        return [`${label}: data connection "${conn.name}" is scoped to a different teamspace`];
      }
      if (conn.kind === 'http') {
        if (!conn.baseUrl) return [`${label}: HTTP connection "${conn.name}" has no baseUrl`];
        try {
          buildConnectionUrl(conn.baseUrl, source.resource, source.params);
        } catch (err) {
          return [`${label}: ${err instanceof Error ? err.message : 'invalid resource path'}`];
        }
      } else if (conn.kind === 'internal_metrics') {
        const key = source.resource.trim().replace(/^\/+/, '').toLowerCase();
        if (!['monthly', 'weekly', 'users', 'countries'].includes(key)) {
          return [`${label}: unknown internal_metrics resource "${source.resource}" (use monthly, weekly, users, or countries)`];
        }
      }
      return [];
    }

    const host = this.context.hosts.find(source.host_id);
    if (!host) {
      const known = this.context.hosts.list().map((entry) => entry.hostId);
      return [`${label}: source.host_id "${source.host_id}" is not a registered host app${didYouMean(source.host_id, known)}`];
    }
    if (host.disabledAt) return [`${label}: the host app "${host.id}" is disabled`];
    if (!host.dataEndpoint) return [`${label}: the host app "${host.id}" has no data endpoint registered; an admin sets dataEndpoint on the host`];
    const allowed = parseList(host.allowedWorkspaces);
    if (!allowed.includes(workspace)) {
      return [`${label}: the host app "${host.id}" may not serve data to this dashboard's workspace (${workspace}); an admin adds it to the host's allowedWorkspaces`];
    }
    const catalogue = readCatalogue(host.datasets);
    const entry = catalogue[source.dataset];
    if (!entry) {
      const names = Object.keys(catalogue);
      return [
        `${label}: source.dataset "${source.dataset}" is not in the catalogue of "${host.id}"${names.length ? didYouMean(source.dataset, names) : '; it lists no datasets yet (an admin sets datasets on the host)'}`,
      ];
    }
    return checkParams(entry, source.params, `${label}: source`);
  }

  private requireSource(workspaceId: string, ref: DatasetRef): { host: HostAppRow; source: HostDataSource } {
    const source = ref.source;
    if (!source) throw refreshFailed('no_source', `${ref.id} has no source to pull from. Set one with set_data_source.`);
    if (!isHostDataSource(source)) {
      throw refreshFailed('no_source', `${ref.id} uses a data connection, not a host app.`);
    }
    const host = this.context.hosts.find(source.host_id);
    if (!host) throw refreshFailed('unknown_host', `${ref.id}'s source names the host "${source.host_id}", which is not registered.`);
    if (host.disabledAt) throw refreshFailed('host_disabled', `the host app "${host.id}" is disabled.`);
    if (!host.dataEndpoint) throw refreshFailed('no_data_endpoint', `the host app "${host.id}" has no data endpoint.`);
    if (!parseList(host.allowedWorkspaces).includes(workspaceId)) {
      throw refreshFailed('workspace_not_allowed', `the host app "${host.id}" may not serve this dashboard's workspace.`);
    }
    const entry = readCatalogue(host.datasets)[source.dataset];
    if (!entry) throw refreshFailed('unknown_dataset', `"${source.dataset}" is not in the catalogue of "${host.id}".`);
    const problems = checkParams(entry, source.params, `${ref.id} source`);
    if (problems.length) throw refreshFailed('invalid_params', problems.join('; '), { problems });
    return { host, source };
  }

  /**
   * Who the viewer is at the host. A person who signed in through this host
   * is their host `sub`. Anybody else is refused unless the host allows Open
   * Artifact's own users, who are then sent as "oa:<user id>" with their email.
   */
  private viewerAt(host: HostAppRow, caller: Caller, workspaceId: string): Viewer {
    const user = caller.user;
    if (!user) throw new ApiError('unauthenticated', "Sign in to see this data: it is fetched for each viewer from the system it comes from.");
    if (user.hostId === host.id) {
      const identity = this.context.hosts.identityOf(user.id);
      if (identity && identity.hostId === host.id) return { sub: identity.sub, wid: workspaceId, kind: 'host' };
    }
    if (host.allowOaViewers === 1) return { sub: `${OA_VIEWER_SUB_PREFIX}${user.id}`, wid: workspaceId, kind: 'oa', ...(user.hostId ? {} : { email: user.email }) };
    throw new ApiError(
      'forbidden',
      `This data comes from ${host.name} for each viewer, and you did not sign in through ${host.name}. Open this dashboard from ${host.name} to see it.`,
      { reason: 'viewer_not_from_host', host_id: host.id },
    );
  }

  // ---------------------------------------------------------------------------
  // The host call
  // ---------------------------------------------------------------------------

  private limit(caller: Caller, artifactId: string): void {
    const who = caller.user?.id ?? 'anonymous';
    const byViewer = this.context.rateLimiter.check('dashboard-pull-viewer', who, this.options.viewerLimit);
    const byDashboard = byViewer === null ? this.context.rateLimiter.check('dashboard-pull-dashboard', artifactId, this.options.dashboardLimit) : null;
    const wait = byViewer ?? byDashboard;
    if (wait !== null) {
      throw new ApiError('rate_limited', `Too many refreshes. Try again in ${wait} second${wait === 1 ? '' : 's'}.`, {
        retryAfterSeconds: wait,
        limit: byViewer !== null ? 'viewer' : 'dashboard',
      });
    }
  }

  /** One call, shared by identical concurrent pulls. */
  private once(key: string, run: () => Promise<HostCall>): Promise<HostCall> {
    const running = this.inflight.get(key);
    if (running) return running;
    const started = run().finally(() => this.inflight.delete(key));
    this.inflight.set(key, started);
    return started;
  }

  private async callHost(input: {
    host: HostAppRow;
    source: HostDataSource;
    viewer: Viewer;
    artifactId: string;
    ref: DatasetRef;
    filters: FilterValues | undefined;
  }): Promise<HostCall> {
    const { host, source, viewer, artifactId, ref, filters } = input;
    const requestId = newId('pull');
    const body = JSON.stringify({
      viewer: { sub: viewer.sub, wid: viewer.wid, kind: viewer.kind, ...(viewer.email ? { email: viewer.email } : {}) },
      artifact: artifactId,
      dataset: source.dataset,
      dataset_id: ref.id,
      access: ref.access,
      params: source.params ?? {},
      filters: filters ?? {},
      request_id: requestId,
    });
    const token = this.context.signingKeys.sign(
      {
        iss: this.context.config.baseUrl,
        aud: host.id,
        sub: viewer.sub,
        wid: viewer.wid,
        artifact: artifactId,
        dataset: source.dataset,
        request_id: requestId,
        body_sha256: createHash('sha256').update(body, 'utf8').digest('base64url'),
      },
      { typ: DATA_REQUEST_TYP, lifetimeSeconds: DATA_REQUEST_TOKEN_SECONDS },
    );
    const limits = this.dashboards.limits();
    this.calls += 1;
    const started = Date.now();
    let response;
    try {
      response = await postToHost({
        url: host.dataEndpoint!,
        body,
        headers: { Authorization: `Bearer ${token}`, 'X-OA-Request-Id': requestId, 'User-Agent': 'OpenArtifact-Pull/1' },
        timeoutMs: this.options.timeoutMs,
        // The rows' own limit, with room for the schema and JSON's spacing.
        maxBytes: limits.maxBytes + 1024 * 1024,
        allowInsecure: this.options.allowInsecure,
        allowPrivate: this.options.allowPrivate,
      });
    } catch (error) {
      const reason = error instanceof DataCallError ? error.reason : 'network';
      this.context.logger.warn('dashboard.pull_failed', { hostId: host.id, artifactId, dataset: ref.id, requestId, reason, ms: Date.now() - started });
      throw refreshFailed(reason, `${host.name} ${error instanceof DataCallError ? error.message : 'could not be reached.'}`, { request_id: requestId });
    }
    this.context.logger.info('dashboard.pull', { hostId: host.id, artifactId, dataset: ref.id, requestId, status: response.status, ms: Date.now() - started });
    if (response.status !== 200) {
      throw refreshFailed('host_error', `${host.name} answered ${response.status}.`, {
        request_id: requestId,
        status: response.status,
        host_message: hostMessage(response.body),
      });
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(response.body.toString('utf8'));
    } catch {
      throw refreshFailed('bad_response', `${host.name}'s answer is not JSON.`, { request_id: requestId });
    }
    const answer = HostAnswer.safeParse(parsed);
    if (!answer.success) {
      const issue = answer.error.issues[0];
      throw refreshFailed('bad_response', `${host.name}'s answer is not {schema, rows, as_of, scope, max_age}${issue ? ` (${issue.path.join('.') || 'answer'}: ${issue.message})` : ''}.`, {
        request_id: requestId,
      });
    }
    const wanted = ref.access === 'per_viewer' ? 'viewer' : 'workspace';
    if (answer.data.scope !== wanted) {
      throw refreshFailed(
        'scope_mismatch',
        `${host.name} answered scope "${answer.data.scope}" for ${ref.id}, which is ${ref.access}; it must answer "${wanted}". Nothing was stored.`,
        { request_id: requestId, scope: answer.data.scope, expected: wanted },
      );
    }
    if (answer.data.as_of !== undefined && Number.isNaN(Date.parse(answer.data.as_of))) {
      throw refreshFailed('bad_response', `${host.name}'s as_of "${answer.data.as_of}" is not an ISO time.`, { request_id: requestId });
    }
    const prepared = prepareDataset({ schema: answer.data.schema ?? ref.schema, rows: answer.data.rows }, { limits, label: ref.id });
    if (!prepared.ok || !prepared.dataset) {
      throw refreshFailed('invalid_rows', prepared.errors.join('; '), { request_id: requestId, problems: prepared.errors });
    }
    return {
      schema: prepared.dataset.schema,
      rows: prepared.dataset.rows,
      bytes: prepared.dataset.bytes,
      asOf: answer.data.as_of ?? new Date().toISOString(),
      scope: answer.data.scope,
      maxAgeSeconds: Math.min(answer.data.max_age ?? this.options.defaultMaxAgeSeconds, this.options.maxAgeCapSeconds),
    };
  }

  // ---------------------------------------------------------------------------
  // per_viewer: rows for one viewer, never stored
  // ---------------------------------------------------------------------------

  /**
   * One viewer's rows of a per_viewer dataset: from memory while fresh,
   * otherwise from the host. `fresh` skips the cache (the Refresh button).
   * When the host call fails and earlier rows are still kept, those come back
   * marked stale with the error; otherwise the error is thrown.
   */
  async viewerRows(input: { artifactId: string; ref: DatasetRef; caller: Caller; filters?: FilterValues; fresh?: boolean }): Promise<ViewerRows> {
    const { artifactId, ref, caller, filters } = input;
    if (ref.access !== 'per_viewer') throw new ApiError('validation_failed', `${ref.id} is shared: its rows are the same for everyone; read them from the dataset's rows endpoint.`);
    const workspaceId = this.context.artifacts.workspaceOf(artifactId) ?? 'wsp_default';
    const { host, source } = this.requireSource(workspaceId, ref);
    const viewer = this.viewerAt(host, caller, workspaceId);
    const key = [artifactId, ref.id, source.host_id, source.dataset, hashOf(source.params ?? {}), hashOf(filters ?? {}), caller.user!.id].join('|');
    const now = Date.now();
    const cached = this.cache.get(key, now);
    if (cached && !input.fresh && cached.freshUntil > now) return rowsOf(cached, { cached: true });

    let result: HostCall;
    try {
      result = await this.once(key, async () => {
        this.limit(caller, artifactId);
        return this.callHost({ host, source, viewer, artifactId, ref, filters });
      });
    } catch (error) {
      if (cached && error instanceof ApiError && (error.code === 'refresh_failed' || error.code === 'rate_limited')) {
        return rowsOf(cached, { cached: true, stale: true, refresh_error: { code: error.code, message: error.message } });
      }
      throw error;
    }
    const fetchedAt = Date.now();
    const entry: CacheEntry = {
      schema: result.schema,
      rows: result.rows,
      asOf: result.asOf,
      fetchedAt,
      freshUntil: fetchedAt + result.maxAgeSeconds * 1000,
      keepUntil: fetchedAt + (result.maxAgeSeconds + this.options.staleSeconds) * 1000,
      bytes: result.bytes,
    };
    this.cache.set(key, entry);
    return rowsOf(entry, { cached: false });
  }

  // ---------------------------------------------------------------------------
  // The Refresh button, and pull_dataset
  // ---------------------------------------------------------------------------

  /**
   * Pulls one dataset now. A shared dataset gets a new shared version
   * (written through the ops kernel like put_dataset, so everyone watching
   * sees it); a per_viewer dataset gets fresh rows for this viewer only.
   *
   * Anyone who can view the dashboard may pull: the rows come from the host,
   * not from them. A shared version is written with the owner's access,
   * because a viewer may not edit, but the version and data.refreshed name the
   * viewer who pressed Refresh, with reason 'pull_refresh'.
   */
  async pull(
    caller: Caller,
    reference: string,
    datasetId: string,
    filters?: FilterValues,
    trigger: 'manual' | 'scheduled' = 'manual',
  ) {
    if (!caller.user) throw new ApiError('unauthenticated', 'You need to be signed in to do this.');
    const { artifact } = this.dashboards.resolve(caller, reference);
    const { structure } = await this.dashboards.live(artifact.id);
    const ref = structure.datasets.find((dataset) => dataset.id === datasetId);
    if (!ref) {
      throw new ApiError('not_found', `No dataset ${datasetId} on this dashboard${didYouMean(datasetId, structure.datasets.map((d) => d.id))}.`);
    }

    if (ref.source && isConnectionDataSource(ref.source)) {
      return this.pullFromConnection(caller, artifact, structure, ref, ref.source, trigger);
    }

    if (ref.access === 'per_viewer') {
      const rows = await this.viewerRows({ artifactId: artifact.id, ref, caller, ...(filters ? { filters } : {}), fresh: true });
      // The button asked for new rows: say it failed. The viewer keeps what they have.
      if (rows.stale) {
        const code = rows.refresh_error?.code === 'rate_limited' ? 'rate_limited' : 'refresh_failed';
        throw new ApiError(code, rows.refresh_error?.message ?? "Couldn't refresh.", { reason: 'kept_last', kept_as_of: rows.as_of });
      }
      return {
        id: artifact.id,
        dataset: ref.id,
        access: 'per_viewer' as const,
        as_of: rows.as_of,
        row_count: rows.rows.length,
        schema: rows.schema,
        sample_rows: rows.rows.slice(0, 3),
        stored: false,
        note: 'These rows are for you alone and are never stored. Load them from the viewer endpoint (GET /api/v1/dashboards/:id/datasets/:datasetId/viewer), which serves them from memory now, or page through them with read_dataset.',
      };
    }

    const workspaceId = this.context.artifacts.workspaceOf(artifact.id) ?? 'wsp_default';
    const { host, source } = this.requireSource(workspaceId, ref);
    const viewer = this.viewerAt(host, caller, workspaceId);
    const key = ['shared', artifact.id, ref.id, source.host_id, source.dataset, hashOf(source.params ?? {})].join('|');
    const result = await this.once(key, async () => {
      this.limit(caller, artifact.id);
      return this.callHost({ host, source, viewer, artifactId: artifact.id, ref, filters: undefined });
    });

    const owner = this.context.auth.findUserById(artifact.ownerId) ?? null;
    const writer = owner ? trustedCaller(owner) : caller;
    const batch = await this.context.kernel.applyBatch(
      artifact.id,
      writer,
      [{ op: 'put_dataset', dataset: ref.id, schema: result.schema, rows: result.rows, as_of: result.asOf }],
      { mode: 'direct', ...(writer !== caller ? { triggeredBy: { caller, reason: 'pull_refresh' } } : {}) },
    );
    const written = ((batch.extra?.datasets as Array<{ id: string; version: number; row_count: number; as_of: string }> | undefined) ?? []).find(
      (entry) => entry.id === ref.id,
    );
    const extra = (batch.extra ?? {}) as { broken_widgets?: unknown[]; summary?: string[] };
    return {
      id: artifact.id,
      dataset: ref.id,
      access: 'shared' as const,
      version: written?.version ?? null,
      as_of: result.asOf,
      row_count: result.rows.length,
      revision: batch.revision,
      stored: true,
      broken_widgets: extra.broken_widgets ?? [],
      summary: extra.summary ?? [batch.summary],
      headline_summary: await this.dashboards.headline(artifact.id, caller),
    };
  }

  private async pullFromConnection(
    caller: Caller,
    artifact: { id: string; ownerId: string; teamspaceId?: string | null },
    structure: { settings: { refresh_policy: { viewer_refresh: boolean } } },
    ref: DatasetRef,
    source: ConnectionDataSource,
    trigger: 'manual' | 'scheduled',
  ) {
    if (trigger === 'manual') {
      const full = this.context.artifacts.get(artifact.id);
      const canEdit = canAccess(caller, this.context.sharing.accessFactsFor(full), 'edit');
      if (!canEdit && !structure.settings.refresh_policy.viewer_refresh) {
        throw new ApiError('forbidden', 'Only editors can refresh this dashboard.');
      }
      this.limit(caller, artifact.id);
    }

    const workspaceId = this.context.artifacts.workspaceOf(artifact.id) ?? 'wsp_default';
    const conn = this.context.connections.findRow(source.connection_id);
    if (!conn) throw refreshFailed('unknown_host', `Data connection "${source.connection_id}" was not found.`);
    if (conn.status !== 'active') throw refreshFailed('host_disabled', `Data connection "${conn.name}" is disabled.`);
    if (conn.workspaceId !== workspaceId) {
      throw refreshFailed('workspace_not_allowed', `Data connection "${conn.name}" belongs to another workspace.`);
    }
    const artifactRow = this.context.artifacts.get(artifact.id);
    if (conn.teamspaceId && conn.teamspaceId !== artifactRow.teamspaceId) {
      throw refreshFailed('workspace_not_allowed', `Data connection "${conn.name}" is scoped to a different teamspace.`);
    }

    const runId = this.context.connections.startRun({
      artifactId: artifact.id,
      datasetId: ref.id,
      connectionId: conn.id,
      trigger,
    });

    try {
      const fetched = await this.fetchConnectionDataset(conn, source, trigger === 'scheduled' ? 30_000 : this.options.timeoutMs);

      if (fetched === null) {
        // E.g. optional countries file not configured: keep existing dataset rows intact.
        const isInternalCountries =
          conn.kind === 'internal_metrics' && source.resource.trim().replace(/^\/+/, '').toLowerCase() === 'countries';
        const skipReason = isInternalCountries
          ? 'No countries data file is configured on this server (METRICS_COUNTRIES_PATH is not set).'
          : 'The source did not return a new snapshot for this dataset.';
        const remediation = isInternalCountries
          ? 'Set METRICS_COUNTRIES_PATH on the server to refresh geographic data automatically, or leave this dataset as a static snapshot.'
          : 'Check the upstream source configuration or leave this dataset as a static snapshot.';
        this.context.connections.finishRun(runId, {
          status: 'ok',
          rowCount: ref.row_count,
          version: ref.version,
        });
        return {
          id: artifact.id,
          dataset: ref.id,
          access: 'shared' as const,
          version: ref.version,
          as_of: ref.as_of,
          row_count: ref.row_count,
          stored: false,
          skipped: true,
          skip_reason: skipReason,
          remediation,
        };
      }

      const owner = this.context.auth.findUserById(artifact.ownerId) ?? null;
      const writer = owner ? trustedCaller(owner) : caller;
      const batch = await this.context.kernel.applyBatch(
        artifact.id,
        writer,
        [{ op: 'put_dataset', dataset: ref.id, schema: fetched.schema, rows: fetched.rows, as_of: fetched.asOf }],
        { mode: 'direct', ...(writer !== caller ? { triggeredBy: { caller, reason: trigger === 'scheduled' ? 'scheduled_refresh' : 'pull_refresh' } } : {}) },
      );
      const written = ((batch.extra?.datasets as Array<{ id: string; version: number; row_count: number; as_of: string }> | undefined) ?? []).find(
        (entry) => entry.id === ref.id,
      );
      this.context.artifacts.touchUpdatedAt(artifact.id, fetched.asOf);
      this.context.connections.finishRun(runId, {
        status: 'ok',
        rowCount: fetched.rows.length,
        version: written?.version ?? null,
      });
      const extra = (batch.extra ?? {}) as { broken_widgets?: unknown[]; summary?: string[] };
      return {
        id: artifact.id,
        dataset: ref.id,
        access: 'shared' as const,
        version: written?.version ?? null,
        as_of: fetched.asOf,
        row_count: fetched.rows.length,
        revision: batch.revision,
        stored: true,
        broken_widgets: extra.broken_widgets ?? [],
        summary: extra.summary ?? [batch.summary],
        headline_summary: await this.dashboards.headline(artifact.id, caller),
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Refresh failed.';
      this.context.connections.finishRun(runId, { status: 'error', errorMessage: msg });
      throw err;
    }
  }

  private async fetchConnectionDataset(
    conn: DataConnectionRow,
    source: ConnectionDataSource,
    timeoutMs: number,
  ): Promise<{ schema: Column[]; rows: Row[]; asOf: string } | null> {
    if (conn.kind === 'internal_metrics') {
      const res = fetchInternalMetrics(this.context.database.db, source.resource);
      if (res === null) return null;
      const prepared = prepareDataset({ schema: res.schema ?? inferSchema(res.rows), rows: res.rows });
      if (!prepared.ok || !prepared.dataset) throw refreshFailed('invalid_rows', prepared.errors.join('; '));
      return { schema: prepared.dataset.schema, rows: prepared.dataset.rows, asOf: res.asOf };
    }

    if (!conn.baseUrl) throw refreshFailed('no_data_endpoint', `Connection "${conn.name}" has no baseUrl.`);
    const url = buildConnectionUrl(conn.baseUrl, source.resource, source.params);
    let response;
    try {
      this.calls += 1;
      response = await getFromEndpoint({
        url,
        headers: this.context.connections.authHeadersFor(conn),
        timeoutMs,
        maxBytes: 10 * 1024 * 1024,
        allowInsecure: this.options.allowInsecure,
        allowPrivate: this.options.allowPrivate,
      });
    } catch (err) {
      if (err instanceof DataCallError) throw refreshFailed(err.reason, err.message);
      throw refreshFailed('network', err instanceof Error ? err.message : 'Network error.');
    }

    if (response.status < 200 || response.status >= 300) {
      const detail = hostMessage(response.body);
      throw refreshFailed('host_error', `${conn.name} answered HTTP ${response.status}${detail ? `: ${detail}` : ''}.`);
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(response.body.toString('utf8'));
    } catch {
      throw refreshFailed('bad_response', `${conn.name} did not return valid JSON.`);
    }

    let rawRows: unknown;
    let rawSchema: Column[] | undefined;
    let asOf = new Date().toISOString();

    if (source.rows_path) {
      rawRows = extractPath(parsed, source.rows_path);
    } else if (Array.isArray(parsed)) {
      rawRows = parsed;
    } else if (parsed && typeof parsed === 'object') {
      const obj = parsed as { rows?: unknown; schema?: unknown; as_of?: unknown };
      rawRows = obj.rows;
      if (Array.isArray(obj.schema)) {
        const checked = z.array(Column).safeParse(obj.schema);
        if (checked.success) rawSchema = checked.data;
      }
      if (typeof obj.as_of === 'string' && obj.as_of.trim()) asOf = obj.as_of.trim();
    }

    if (!Array.isArray(rawRows)) {
      throw refreshFailed('bad_response', `${conn.name} response did not contain a rows array.`);
    }
    const rows = rawRows.filter((r): r is Row => Boolean(r) && typeof r === 'object' && !Array.isArray(r));
    const schema = rawSchema ?? inferSchema(rows);
    const prepared = prepareDataset({ schema, rows });
    if (!prepared.ok || !prepared.dataset) throw refreshFailed('invalid_rows', prepared.errors.join('; '));
    return { schema: prepared.dataset.schema, rows: prepared.dataset.rows, asOf };
  }
}

function extractPath(obj: unknown, path: string): unknown {
  let cur: unknown = obj;
  for (const seg of path.split('.').filter(Boolean)) {
    if (!cur || typeof cur !== 'object' || Array.isArray(cur)) return undefined;
    cur = (cur as Record<string, unknown>)[seg];
  }
  return cur;
}

function rowsOf(entry: CacheEntry, extra: { cached: boolean; stale?: boolean; refresh_error?: { code: string; message: string } }): ViewerRows {
  return {
    schema: entry.schema,
    rows: entry.rows,
    as_of: entry.asOf,
    fetched_at: new Date(entry.fetchedAt).toISOString(),
    ...extra,
  };
}

function parseList(value: string): string[] {
  try {
    const parsed = JSON.parse(value) as unknown;
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : [];
  } catch {
    return [];
  }
}

/** A short excerpt of what the host said when it refused, for the log and details. */
function hostMessage(body: Buffer): string | undefined {
  const text = body.toString('utf8').slice(0, 2000);
  try {
    const parsed = JSON.parse(text) as { error?: { message?: unknown } | string; message?: unknown };
    const message = typeof parsed.error === 'string' ? parsed.error : (parsed.error?.message ?? parsed.message);
    if (typeof message === 'string') return message.slice(0, 200);
  } catch {
    // Not JSON: say nothing rather than echo a page.
  }
  return undefined;
}
