/**
 * Dashboards on the server (DASHBOARDS_PRD.md §1–§3): what every MCP tool
 * and its REST twin under /api/v1/dashboards does. One function per tool,
 * taking a Caller and the tool's parsed input and returning the response
 * object, so the two ways in answer with the same thing and the same errors.
 *
 * Changes go through the ops kernel (types/kernel.ts) with the dashboard
 * planner below: the kernel does access, mode, idempotency, revision,
 * version and events; the planner stores dataset blobs first, then writes
 * the structure inside the realtime transaction.
 */

import * as Y from 'yjs';
import { and, eq } from 'drizzle-orm';
import {
  DEFAULT_MAX_GROUPS,
  SERVER_QUERY_BUDGET_MS,
  canonicalJson,
  computeWidget,
  dashboardGuide,
  dashboardRevision,
  datasetsNeeded,
  emptyDashboard,
  headlineSummary,
  planOps,
  readDashboard,
  structureRevision,
  structureToYDoc,
  writeStructure,
  yDocToStructure,
  type ApplyResult,
  type Column,
  type DashboardStructure,
  type DatasetLimits,
  type DataSource,
  type DatasetRef,
  type FilterValues,
  type Row,
} from '@open-artifact/dashboard';
import type { AppContext } from '../http/app.js';
import type { ArtifactDetail } from '../artifacts/service.js';
import { canAccess } from '../artifacts/access.js';
import { isAgentCaller, requireScope, requireTypeGrant, type Caller } from '../auth/caller.js';
import { artifactVersions, artifactYdocs } from '../db/schema.js';
import { ApiError, notFound } from '../errors.js';
import { actorOf } from '../events/bus.js';
import { opsRefused, type BatchPlanner, type BatchResult, type PlannedBatch } from '../types/kernel.js';
import type { OpsAuthor, OpsError, OpsOutcome } from '../types/driver.js';
import { toOpsError } from '../types/dashboard-driver.js';
import { nowIso } from '../time.js';
import { dashboardSnapshot, stableStructure, structureFromSnapshot } from './content.js';
import { DATA_EXPIRED_MESSAGE, viewOf, type DatasetStore, type DatasetVersionView } from './datasets.js';
import { DashboardSearch, type FindInput, type FoundDashboard } from './search.js';
import type { DashboardInput } from './inputs.js';

/** What a caller may do to a dashboard. */
export type DashboardAccess = 'view' | 'comment' | 'edit' | 'owner';

/**
 * The hook for per-viewer rows (§5). The pull-refresh lane registers one; until
 * then per_viewer datasets have no rows on the server, for anybody.
 */
export interface ViewerRowsRequest {
  artifactId: string;
  dataset: DatasetRef;
  caller: Caller;
  filters?: FilterValues;
}
export type ViewerRowsResolver = (request: ViewerRowsRequest) => Promise<{ rows: Row[]; as_of?: string } | null>;

/**
 * Checks a dataset source as an op sets it (§5): the host, its catalogue and
 * the params. Returns each problem; empty when the source can be pulled.
 */
export type SourceValidator = (
  workspaceId: string | null,
  source: DataSource,
  label: string,
  teamspaceId?: string | null,
) => string[];

/** Why a dataset's rows were not part of a computation. */
type DataNote = 'per_viewer' | 'expired' | 'refresh_failed';

interface LoadedData {
  data: Record<string, Row[] | undefined>;
  notes: Map<string, DataNote>;
  /** Why a per_viewer dataset's rows could not be fetched for this caller. */
  errors: Map<string, { code: string; message: string }>;
}

const DEFAULT_READ_DATASET_LIMIT = 100;

export class DashboardService {
  /** Set by the pull-refresh lane: rows of a per_viewer dataset for one caller. */
  viewerRows: ViewerRowsResolver | null = null;
  /** Set by the pull-refresh lane: checks sources against the host's catalogue. */
  validateSource: SourceValidator | null = null;
  readonly search: DashboardSearch;
  readonly planner: BatchPlanner;

  constructor(
    private readonly context: AppContext,
    readonly store: DatasetStore,
  ) {
    this.search = new DashboardSearch(context);
    this.planner = { plan: (input) => this.plan(input) };
  }

  // -------------------------------------------------------------------------
  // Basics
  // -------------------------------------------------------------------------

  limits(): DatasetLimits {
    return { maxRows: this.context.config.limits.datasetMaxRows, maxBytes: this.context.config.limits.datasetMaxBytes };
  }

  url(artifact: Pick<ArtifactDetail, 'slug'>): string {
    return `${this.context.config.baseUrl}/a/${artifact.slug}`;
  }

  /** A dashboard by id or link that the caller may at least view; refused the same way otherwise. */
  resolve(caller: Caller, reference: string): { artifact: ArtifactDetail; access: DashboardAccess } {
    requireTypeGrant(caller, 'dashboard', 'read');
    const { artifacts, sharing } = this.context;
    const fromLink = /\/a\/([A-Za-z0-9_-]+)/.exec(reference)?.[1];
    let artifact: ArtifactDetail | null = fromLink ? artifacts.findBySlug(fromLink) : null;
    if (!artifact) {
      try {
        artifact = artifacts.get(reference);
      } catch {
        artifact = null;
      }
    }
    const missing = new ApiError('not_found', 'No dashboard you can open has that id or link.');
    if (!artifact) throw missing;
    const facts = sharing.accessFactsFor(artifact);
    if (!canAccess(caller, facts, 'view')) {
      // The person could see it, but this credential may not read: say so.
      if (caller.user && canAccess(caller.user, facts, 'view')) requireScope(caller, 'artifacts:read');
      throw missing;
    }
    if (artifact.type !== 'dashboard') {
      throw new ApiError('unsupported_type', `That artifact is ${artifact.type === 'doc' ? 'a doc' : artifact.type}, not a dashboard.`);
    }
    const access: DashboardAccess = canAccess(caller, facts, 'manage')
      ? 'owner'
      : canAccess(caller, facts, 'edit')
        ? 'edit'
        : canAccess(caller, facts, 'comment')
          ? 'comment'
          : 'view';
    return { artifact, access };
  }

  private requireEdit(caller: Caller, access: DashboardAccess): void {
    requireTypeGrant(caller, 'dashboard', 'write');
    if (access === 'edit' || access === 'owner') return;
    requireScope(caller, 'artifacts:write');
    throw new ApiError('forbidden', 'You can read this dashboard but not change it. Ask its owner for edit access.');
  }

  /** The live structure as it stands, and its revision. */
  async live(artifactId: string): Promise<{ structure: DashboardStructure; revision: string }> {
    const copy = await this.context.realtime.snapshotState(artifactId);
    try {
      const structure = yDocToStructure(copy);
      return { structure, revision: structureRevision(structure) };
    } finally {
      copy.destroy();
    }
  }

  /** Rows of every dataset for this caller: shared ones from blobs, per_viewer ones through the hook. */
  async dataFor(artifactId: string, structure: DashboardStructure, caller: Caller, filters?: FilterValues): Promise<LoadedData> {
    const data: Record<string, Row[] | undefined> = {};
    const notes = new Map<string, DataNote>();
    const errors = new Map<string, { code: string; message: string }>();
    for (const dataset of structure.datasets) {
      if (dataset.access === 'per_viewer') {
        try {
          const fetched = this.viewerRows ? await this.viewerRows({ artifactId, dataset, caller, ...(filters ? { filters } : {}) }) : null;
          if (fetched) data[dataset.id] = fetched.rows;
          else notes.set(dataset.id, 'per_viewer');
        } catch (error) {
          // The rest of the dashboard still reads; this dataset says why it has no rows.
          if (!(error instanceof ApiError)) throw error;
          notes.set(dataset.id, 'refresh_failed');
          errors.set(dataset.id, { code: error.code, message: error.message });
        }
        continue;
      }
      if (dataset.version <= 0) {
        data[dataset.id] = [];
        continue;
      }
      const row = this.store.versionRow(artifactId, dataset.id, dataset.version);
      const loaded = await this.store.rowsOf(row);
      if (loaded) data[dataset.id] = loaded.rows;
      else notes.set(dataset.id, 'expired');
    }
    return { data, notes, errors };
  }

  private computeOptions(filters?: FilterValues) {
    return { budgetMs: SERVER_QUERY_BUDGET_MS, maxGroups: DEFAULT_MAX_GROUPS, ...(filters ? { filterValues: filters } : {}) };
  }

  async headline(artifactId: string, caller: Caller, structure?: DashboardStructure): Promise<string> {
    const current = structure ?? (await this.live(artifactId)).structure;
    const { data } = await this.dataFor(artifactId, current, caller);
    return headlineSummary(current, data, this.computeOptions());
  }

  private authorOf(caller: Caller): OpsAuthor {
    return this.context.kernel.authorOf(caller);
  }

  /** Stamps the MCP connection on what an agent creates, so its other tools can find it. */
  private connectionIdOf(caller: Caller): string | null {
    return caller.actor?.kind === 'mcp' ? caller.actor.connectionId : null;
  }

  /** Problems with the sources a batch sets: put_dataset's source and set_data_source. */
  private sourceErrors(workspaceId: string | null, teamspaceId: string | null, ops: unknown[]): OpsError[] {
    const validate = this.validateSource;
    if (!validate) return [];
    const errors: OpsError[] = [];
    ops.forEach((raw, index) => {
      if (typeof raw !== 'object' || raw === null) return;
      const op = raw as { op?: unknown; dataset?: unknown; source?: unknown };
      if ((op.op !== 'put_dataset' && op.op !== 'set_data_source') || typeof op.source !== 'object' || op.source === null) return;
      const source = op.source as Record<string, unknown>;
      const isHost = typeof source.host_id === 'string' && typeof source.dataset === 'string';
      const isConn = typeof source.connection_id === 'string' && typeof source.resource === 'string';
      if (!isHost && !isConn) return; // The op's own check says what is missing.
      const label = typeof op.dataset === 'string' ? op.dataset : `op ${index}`;
      for (const message of validate(workspaceId, source as DataSource, label, teamspaceId)) {
        errors.push({ index, rule: 'invalid_source', message, ...(typeof op.dataset === 'string' ? { target: op.dataset } : {}) });
      }
    });
    return errors;
  }

  private requireOwnFolder(userId: string, folderId: string): void {
    if (!this.context.folders.list(userId).folders.some((folder) => folder.id === folderId)) throw notFound('folder');
  }

  // -------------------------------------------------------------------------
  // The planner the kernel runs dashboard batches through
  // -------------------------------------------------------------------------

  private async plan(input: Parameters<BatchPlanner['plan']>[0]): Promise<PlannedBatch> {
    const { artifactId, caller, state, ops, options, dryRun, actor } = input;
    const current = yDocToStructure(state);
    const baseRevision = structureRevision(current);

    // A source is checked against the host's catalogue or workspace connection when the op sets it (§5).
    const artifactRow = this.context.artifacts.get(artifactId);
    const sourceErrors = this.sourceErrors(
      this.context.artifacts.workspaceOf(artifactId),
      artifactRow.teamspaceId ?? null,
      ops,
    );
    if (sourceErrors.length) {
      return {
        outcome: { ok: false, applied: 0, errors: sourceErrors, revision: baseRevision, created: [], suggestionIds: [], summary: 'Nothing was changed.' },
      };
    }

    // append_rows and patch_rows work on the current rows.
    const loaded: Record<string, { rows: Row[] } | undefined> = {};
    for (const id of datasetsNeeded(ops)) {
      const ref = current.datasets.find((dataset) => dataset.id === id);
      if (!ref || ref.access !== 'shared' || ref.version <= 0) continue;
      const rows = await this.store.rowsOf(this.store.versionRow(artifactId, id, ref.version));
      if (rows) loaded[id] = { rows: rows.rows };
    }

    const result = planOps(current, ops, {
      mode: options.mode,
      author: options.author,
      ...(options.baseRevision !== undefined ? { base_revision: options.baseRevision } : {}),
      ...(options.threadId ? { thread_id: options.threadId } : {}),
      dry_run: dryRun,
      datasets: loaded,
      limits: this.limits(),
    });
    const outcome = outcomeOf(result);
    if (!result.ok || dryRun) return { outcome };

    // Blobs first: the structure never points at rows that are not stored.
    const userId = caller.user?.id ?? null;
    const assigned = await this.store.storeWrites(artifactId, result.dataset_writes, {
      userId,
      artifactVersion: this.context.artifacts.get(artifactId).version,
      names: new Map(result.structure.datasets.map((dataset) => [dataset.id, dataset.name])),
    });
    const next = result.structure;
    for (const dataset of next.datasets) {
      const version = assigned.get(dataset.id);
      if (version !== undefined) dataset.version = version;
    }
    const revision = structureRevision(next);
    const landedOutcome: OpsOutcome = {
      ...outcome,
      revision,
      extra: {
        ...outcome.extra,
        datasets: result.dataset_writes.map((write) => ({
          id: write.dataset.id,
          version: assigned.get(write.dataset.id) ?? write.dataset.version,
          row_count: write.dataset.access === 'per_viewer' ? 0 : write.dataset.rows.length,
          as_of: write.dataset.asOf,
          access: write.dataset.access,
          schema_changed: write.schema_changed,
        })),
      },
    };
    // A refresh that keeps the data's shape records no structure version (§3).
    const refreshOnly = canonicalJson(stableStructure(current)) === canonicalJson(stableStructure(next));
    return {
      outcome: landedOutcome,
      commit: (document: Y.Doc) => {
        if (dashboardRevision(document) !== baseRevision) return null;
        writeStructure(document, next, { source: 'dashboard-ops', author: options.author });
        return landedOutcome;
      },
      version: !refreshOnly,
      landed: () => {
        for (const change of result.access_changes) {
          if (change.drop_stored_rows) this.store.dropRows(artifactId, change.dataset);
        }
        for (const write of result.dataset_writes) {
          this.context.events.emit(
            'data.refreshed',
            { artifactId, datasetId: write.dataset.id, version: assigned.get(write.dataset.id) ?? write.dataset.version },
            actor,
          );
        }
      },
    };
  }

  // -------------------------------------------------------------------------
  // Tools
  // -------------------------------------------------------------------------

  guide() {
    return dashboardGuide();
  }

  async create(caller: Caller, input: DashboardInput<'create_dashboard'>) {
    const user = caller.user;
    if (!user) throw new ApiError('unauthenticated', 'You need to be signed in to do this.');
    requireScope(caller, 'artifacts:write');
    requireTypeGrant(caller, 'dashboard', 'write');
    if (input.folder_id !== undefined) this.requireOwnFolder(user.id, input.folder_id);

    const ops: unknown[] = [
      ...(input.datasets ?? []).map((dataset) => ({ op: 'put_dataset', ...dataset })),
      ...(input.ops ?? []),
    ];
    const author = this.authorOf(caller);
    const result = ops.length
      ? planOps(emptyDashboard(input.title), ops, { mode: 'direct', author, limits: this.limits() })
      : null;
    if (result && !result.ok) throw opsRefused(result.errors.map(toOpsError));
    const workspaceId = caller.workspace?.id ?? null;
    const sourceErrors = this.sourceErrors(
      workspaceId ?? this.context.artifacts.workspaceFor?.(user.id) ?? 'wsp_default',
      null,
      ops,
    );
    if (sourceErrors.length) throw opsRefused(sourceErrors);
    const structure = result?.structure ?? emptyDashboard(input.title);

    const created = this.context.artifacts.create({
      ownerId: user.id,
      connectionId: this.connectionIdOf(caller),
      type: 'dashboard',
      content: dashboardSnapshot(structure),
      ...(workspaceId ? { workspaceId } : {}),
      actor: actorOf(caller),
    });
    try {
      if (result?.dataset_writes.length) {
        await this.store.storeWrites(created.id, result.dataset_writes, {
          userId: user.id,
          artifactVersion: created.version,
          names: new Map(structure.datasets.map((dataset) => [dataset.id, dataset.name])),
        });
      }
    } catch (error) {
      this.context.artifacts.delete(created.id, actorOf(caller));
      throw error;
    }
    this.storeState(created.id, structure);
    // An agent keeps building what it made: its own dashboard takes direct edits.
    if (isAgentCaller(caller)) this.context.readers.setAiEditMode(created.id, 'direct');
    if (input.folder_id !== undefined) this.context.folders.file(user.id, created.id, input.folder_id);
    for (const write of result?.dataset_writes ?? []) {
      this.context.events.emit('data.refreshed', { artifactId: created.id, datasetId: write.dataset.id, version: write.dataset.version }, actorOf(caller));
    }

    const artifact = this.context.artifacts.get(created.id);
    return {
      id: artifact.id,
      url: this.url(artifact),
      title: artifact.title,
      revision: structureRevision(structure),
      version: artifact.version,
      created: result?.created ?? [],
      summary: result?.summary ?? [`Created the dashboard "${artifact.title}"`],
      headline_summary: await this.headline(artifact.id, caller, structure),
      broken_widgets: result?.broken_widgets ?? [],
      warnings: result?.warnings ?? [],
      ...(input.folder_id !== undefined ? { folder_id: input.folder_id } : {}),
    };
  }

  /** Stores the live state of a new dashboard, so its first load finds exactly this. */
  private storeState(artifactId: string, structure: DashboardStructure): void {
    const document = structureToYDoc(structure);
    const state = Buffer.from(Y.encodeStateAsUpdate(document));
    document.destroy();
    this.context.database.db
      .insert(artifactYdocs)
      .values({ artifactId, state, updatedAt: nowIso() })
      .onConflictDoUpdate({ target: artifactYdocs.artifactId, set: { state, updatedAt: nowIso() } })
      .run();
  }

  async read(caller: Caller, input: DashboardInput<'read_dashboard'>) {
    const { artifact, access } = this.resolve(caller, input.dashboard);
    const { structure, revision } = await this.live(artifact.id);
    const filters = input.filters as FilterValues | undefined;
    const { data, notes, errors } = await this.dataFor(artifact.id, structure, caller, filters);
    const read = readDashboard(structure, data, {
      ...this.computeOptions(filters),
      revision,
      ...(input.max_rows !== undefined ? { maxRows: input.max_rows } : {}),
    });
    for (const dataset of read.datasets) {
      if (notes.get(dataset.id) === 'expired') {
        dataset.note = DATA_EXPIRED_MESSAGE;
        (dataset as typeof dataset & { data_expired?: boolean }).data_expired = true;
      }
      const failed = errors.get(dataset.id);
      if (failed) {
        dataset.note = failed.message;
        (dataset as typeof dataset & { refresh_error?: { code: string; message: string } }).refresh_error = failed;
      }
    }
    return {
      id: artifact.id,
      url: this.url(artifact),
      version: artifact.version,
      your_access: access,
      agents_may_edit_directly: this.context.kernel.agentsMayEditDirectly(artifact.id),
      headline_summary: headlineSummary(structure, data, this.computeOptions(filters)),
      ...read,
    };
  }

  async readDataset(caller: Caller, input: DashboardInput<'read_dataset'>) {
    const { artifact } = this.resolve(caller, input.dashboard);
    const { structure } = await this.live(artifact.id);
    const ref = structure.datasets.find((dataset) => dataset.id === input.dataset);
    const versions = this.store.versionsOf(artifact.id, input.dataset);
    if (!ref && !versions.length) {
      throw new ApiError(
        'not_found',
        `No dataset ${input.dataset} on this dashboard.${structure.datasets.length ? ` Its datasets: ${structure.datasets.map((d) => d.id).join(', ')}.` : ''}`,
      );
    }
    const version = input.version ?? ref?.version ?? versions[0]!.version;
    const offset = input.offset ?? 0;
    const limit = input.limit ?? DEFAULT_READ_DATASET_LIMIT;
    if (ref?.access === 'per_viewer' && input.version === undefined) {
      const fetched = this.viewerRows ? await this.viewerRows({ artifactId: artifact.id, dataset: ref, caller }) : null;
      if (!fetched) throw perViewerError(ref.id);
      return pageOf({ dataset: ref.id, version: ref.version, schema: ref.schema, access: 'per_viewer' as const, as_of: fetched.as_of ?? null }, fetched.rows, offset, limit);
    }
    const row = this.store.versionRow(artifact.id, input.dataset, version);
    const why = this.store.unavailable(row);
    if (why === 'per_viewer') throw perViewerError(input.dataset);
    if (why === 'not_found') {
      if (version === 0) return pageOf({ dataset: input.dataset, version, schema: ref?.schema ?? [], access: 'shared' as const, as_of: null }, [], offset, limit);
      throw new ApiError('not_found', `${input.dataset} has no version ${version}.`);
    }
    const loaded = why ? null : await this.store.rowsOf(row);
    if (!loaded) throw expiredError(input.dataset, version);
    const view = viewOf(row!);
    return pageOf({ dataset: view.dataset, version: view.version, schema: view.schema, access: view.access, as_of: view.as_of }, loaded.rows, offset, limit);
  }

  /** The ops batch, through the kernel. */
  async edit(caller: Caller, input: DashboardInput<'edit_dashboard'>, internal: { author?: OpsAuthor } = {}) {
    const { artifact } = this.resolve(caller, input.dashboard);
    return this.runBatch(caller, artifact, input.ops, {
      mode: input.mode ?? 'suggest',
      ...(internal.author ? { author: internal.author } : {}),
      ...(input.base_revision !== undefined ? { base_revision: input.base_revision } : {}),
      ...(input.idempotency_key !== undefined ? { idempotency_key: input.idempotency_key } : {}),
      ...(input.dry_run ? { dry_run: true } : {}),
      ...(input.thread_id !== undefined ? { thread_id: input.thread_id } : {}),
    });
  }

  async putDataset(caller: Caller, input: DashboardInput<'put_dataset'>) {
    const { dashboard, base_revision, idempotency_key, dry_run, ...dataset } = input;
    const { artifact } = this.resolve(caller, dashboard);
    const result = await this.runBatch(caller, artifact, [{ op: 'put_dataset', ...dataset }], {
      mode: 'direct',
      ...(base_revision !== undefined ? { base_revision } : {}),
      ...(idempotency_key !== undefined ? { idempotency_key } : {}),
      ...(dry_run ? { dry_run: true } : {}),
    });
    const datasetId = (result.created.find((entry) => entry.kind === 'dataset')?.id ?? dataset.dataset) as string | undefined;
    return { dataset: datasetId ?? null, ...result };
  }

  async refresh(caller: Caller, input: DashboardInput<'refresh'>) {
    const { artifact } = this.resolve(caller, input.dashboard);
    const ops = input.datasets.map((dataset) => ({ op: 'put_dataset', ...dataset }));
    return this.runBatch(caller, artifact, ops, {
      mode: 'direct',
      ...(input.base_revision !== undefined ? { base_revision: input.base_revision } : {}),
      ...(input.idempotency_key !== undefined ? { idempotency_key: input.idempotency_key } : {}),
      ...(input.dry_run ? { dry_run: true } : {}),
    });
  }

  private async runBatch(
    caller: Caller,
    artifact: ArtifactDetail,
    ops: unknown[],
    options: Parameters<AppContext['kernel']['applyBatch']>[3],
  ) {
    const result: BatchResult = await this.context.kernel.applyBatch(artifact.id, caller, ops, options);
    const extra = (result.extra ?? {}) as {
      created?: Array<{ index: number; kind: string; id: string }>;
      summary?: string[];
      broken_widgets?: Array<{ id: string; message: string }>;
      warnings?: string[];
      suggestion_id?: string;
      datasets?: unknown[];
    };
    return {
      ok: true as const,
      id: artifact.id,
      url: this.url(artifact),
      mode: result.mode,
      dry_run: result.dryRun,
      replayed: result.replayed,
      applied: result.applied,
      revision: result.revision,
      created: extra.created ?? [],
      summary: extra.summary ?? [result.summary],
      ...(extra.suggestion_id ? { suggestion_id: extra.suggestion_id } : {}),
      datasets: extra.datasets ?? [],
      broken_widgets: extra.broken_widgets ?? [],
      warnings: extra.warnings ?? [],
      headline_summary: result.dryRun ? null : await this.headline(artifact.id, caller),
    };
  }

  find(caller: Caller, input: FindInput): { dashboards: FoundDashboard[] } {
    if (!caller.user) throw new ApiError('unauthenticated', 'You need to be signed in to do this.');
    return { dashboards: this.search.find(caller, input) };
  }

  listVersions(caller: Caller, input: DashboardInput<'list_dashboard_versions'>) {
    const { artifact } = this.resolve(caller, input.dashboard);
    return { id: artifact.id, url: this.url(artifact), current: artifact.version, versions: this.context.versions.list(artifact.id) };
  }

  async restore(caller: Caller, input: DashboardInput<'restore_dashboard_version'>) {
    const { artifact, access } = this.resolve(caller, input.dashboard);
    this.requireEdit(caller, access);
    const userId = caller.user?.id ?? null;
    const old = this.context.versions.content(artifact.id, input.version);
    const restored = structureFromSnapshot(old.content);
    if (!restored) throw new ApiError('validation_failed', `Version ${input.version} holds no dashboard structure to restore.`);

    const { structure: live } = await this.live(artifact.id);
    const shown = this.store.shownAt(artifact.id, input.version);
    // A version shows what was written until the next one began (a new dashboard's first version is stamped before its data lands).
    const recordedAt = this.store.versionCreatedAt(artifact.id, input.version + 1) ?? nowIso();
    const expired: string[] = [];
    for (const dataset of restored.datasets) {
      if (dataset.access === 'per_viewer') {
        dataset.version = live.datasets.find((d) => d.id === dataset.id)?.version ?? 0;
        dataset.row_count = 0;
        continue;
      }
      const version = shown.get(dataset.id);
      const row = version !== undefined ? this.store.versionRow(artifact.id, dataset.id, version) : undefined;
      if (row && !this.store.unavailable(row)) {
        dataset.version = row.version;
        dataset.row_count = row.rowCount;
        if (row.asOf) dataset.as_of = row.asOf;
        else delete dataset.as_of;
      } else if (this.store.hadDataBy(artifact.id, dataset.id, recordedAt)) {
        // The structure comes back; the data it showed is gone. It says so until a refresh.
        dataset.version = this.store.markExpired(artifact.id, dataset, userId);
        dataset.row_count = 0;
        delete dataset.as_of;
        expired.push(dataset.id);
      } else {
        dataset.version = 0;
        dataset.row_count = 0;
        delete dataset.as_of;
      }
    }

    const before = artifact.version;
    await this.context.realtime.applyBatch(
      artifact.id,
      (document) => {
        writeStructure(document, restored, 'server:restore');
        return { ok: true };
      },
      { reason: 'restore', userId },
    );
    const after = this.context.artifacts.get(artifact.id).version;
    if (after !== before) this.setLabel(artifact.id, after, `Restored version ${input.version}`, false);
    return {
      id: artifact.id,
      url: this.url(artifact),
      restored_from: input.version,
      version: after,
      revision: structureRevision(restored),
      expired_datasets: expired,
      ...(expired.length ? { message: DATA_EXPIRED_MESSAGE } : {}),
      headline_summary: await this.headline(artifact.id, caller),
    };
  }

  async label(caller: Caller, input: DashboardInput<'label_dashboard_version'>) {
    const { artifact, access } = this.resolve(caller, input.dashboard);
    this.requireEdit(caller, access);
    let version = input.version;
    if (version === undefined) {
      // The dashboard as it stands, recorded as a version if it is not one yet.
      const copy = await this.context.realtime.snapshotState(artifact.id);
      const snapshot = dashboardSnapshot(yDocToStructure(copy));
      copy.destroy();
      version = this.context.artifacts.writeSnapshot(artifact.id, snapshot, {
        version: true,
        reason: 'saved',
        createdByUserId: caller.user?.id ?? null,
      }).version;
    } else {
      this.context.versions.content(artifact.id, version); // 404 when there is no such version
    }
    this.setLabel(artifact.id, version, input.label, true);
    const summary = this.context.versions.list(artifact.id).find((entry) => entry.version === version);
    return { id: artifact.id, url: this.url(artifact), version: summary };
  }

  private setLabel(artifactId: string, version: number, label: string, pin: boolean): void {
    this.context.database.db
      .update(artifactVersions)
      .set({ label })
      .where(and(eq(artifactVersions.artifactId, artifactId), eq(artifactVersions.version, version)))
      .run();
    // A labelled version keeps the data it showed (F5).
    if (pin) this.context.assets.blobs.pinVersion(artifactId, version);
  }

  async duplicate(caller: Caller, input: DashboardInput<'duplicate_dashboard'>) {
    const user = caller.user;
    if (!user) throw new ApiError('unauthenticated', 'You need to be signed in to do this.');
    requireScope(caller, 'artifacts:write');
    requireTypeGrant(caller, 'dashboard', 'write');
    const { artifact, access } = this.resolve(caller, input.dashboard);
    const { structure } = await this.live(artifact.id);
    // A copy carries the data: a viewer may only take it where exporting is allowed.
    if (access !== 'edit' && access !== 'owner' && !structure.settings.export_allowed) {
      throw new ApiError('forbidden', "This dashboard's owner does not allow exporting its data, so it cannot be copied.");
    }
    if (input.folder_id !== undefined) this.requireOwnFolder(user.id, input.folder_id);
    const copy: DashboardStructure = { ...structure, title: input.title ?? `Copy of ${structure.title}`.slice(0, 300), suggestions: [] };
    const created = this.context.artifacts.create({
      ownerId: user.id,
      connectionId: this.connectionIdOf(caller),
      type: 'dashboard',
      content: dashboardSnapshot(copy),
      ...(caller.workspace?.id ? { workspaceId: caller.workspace.id } : {}),
      actor: actorOf(caller),
    });
    this.store.copyCurrent(artifact.id, created.id, copy, user.id);
    this.storeState(created.id, copy);
    if (isAgentCaller(caller)) this.context.readers.setAiEditMode(created.id, 'direct');
    if (input.folder_id !== undefined) this.context.folders.file(user.id, created.id, input.folder_id);
    const result = this.context.artifacts.get(created.id);
    return { id: result.id, url: this.url(result), title: result.title, revision: structureRevision(copy), duplicated_from: artifact.id };
  }

  delete(caller: Caller, input: DashboardInput<'delete_dashboard'>) {
    // The scope first: a credential without it is refused whatever it points at.
    requireScope(caller, 'artifacts:delete');
    requireTypeGrant(caller, 'dashboard', 'delete');
    const { artifact, access } = this.resolve(caller, input.dashboard);
    if (access !== 'owner') throw new ApiError('forbidden', 'Only the owner can delete this dashboard.');
    this.context.artifacts.delete(artifact.id, actorOf(caller));
    return { deleted: true as const, id: artifact.id };
  }

  // -------------------------------------------------------------------------
  // Exports
  // -------------------------------------------------------------------------

  async exportSpec(caller: Caller, reference: string) {
    const { artifact } = this.resolve(caller, reference);
    const { structure, revision } = await this.live(artifact.id);
    return { format: 'open-artifact.dashboard', schema_version: structure.schema_version, id: artifact.id, revision, structure };
  }

  private async requireExport(caller: Caller, reference: string) {
    const resolved = this.resolve(caller, reference);
    const { structure } = await this.live(resolved.artifact.id);
    if (resolved.access !== 'edit' && resolved.access !== 'owner' && !structure.settings.export_allowed) {
      throw new ApiError('forbidden', "This dashboard's owner does not allow exporting its data.");
    }
    return { ...resolved, structure };
  }

  async datasetCsv(caller: Caller, reference: string, datasetId: string, version?: number): Promise<{ filename: string; csv: string }> {
    const { artifact, structure } = await this.requireExport(caller, reference);
    const page = await this.readDataset(caller, {
      dashboard: artifact.id,
      dataset: datasetId,
      ...(version !== undefined ? { version } : {}),
      offset: 0,
      limit: Number.MAX_SAFE_INTEGER,
    });
    const name = structure.datasets.find((d) => d.id === datasetId)?.name ?? datasetId;
    return { filename: `${fileName(name)}.csv`, csv: toCsv(page.schema, page.rows) };
  }

  async widgetCsv(caller: Caller, reference: string, widgetId: string, filters?: FilterValues): Promise<{ filename: string; csv: string }> {
    const { artifact, structure } = await this.requireExport(caller, reference);
    const widget = structure.widgets.find((w) => w.id === widgetId);
    if (!widget) throw new ApiError('not_found', `No widget ${widgetId} on this dashboard.`);
    const { data } = await this.dataFor(artifact.id, structure, caller, filters);
    const value = computeWidget(widget, structure.datasets, structure.filters, data, this.computeOptions(filters));
    if (value.kind === 'error' || value.kind === 'no_data') throw new ApiError('validation_failed', value.message);
    if (value.kind !== 'rows') throw new ApiError('validation_failed', `${widgetId} (${widget.type}) shows no rows to export.`);
    return { filename: `${fileName(widget.title ?? widgetId)}.csv`, csv: toCsv(value.columns, value.rows) };
  }

  /** The versions a dataset has, for the UI's history and the rows endpoint. */
  datasetVersions(caller: Caller, reference: string, datasetId: string): { dataset: string; versions: DatasetVersionView[] } {
    const { artifact } = this.resolve(caller, reference);
    return { dataset: datasetId, versions: this.store.versionsOf(artifact.id, datasetId) };
  }

  /** For the comment routes: each widget's label, by id, as the dashboard stands. */
  async widgetLabels(artifactId: string): Promise<Map<string, string>> {
    const { structure } = await this.live(artifactId);
    return new Map(structure.widgets.map((w) => [w.id, w.title?.trim() || `${w.type} ${w.id}`]));
  }
}

// ---------------------------------------------------------------------------

function outcomeOf(result: ApplyResult): OpsOutcome {
  return {
    ok: result.ok,
    applied: result.applied,
    errors: result.errors.map(toOpsError),
    revision: result.revision,
    created: result.created.map((entry) => entry.id),
    suggestionIds: result.suggestion_id ? [result.suggestion_id] : [],
    summary: result.ok ? result.summary.join('; ') || 'Nothing changed.' : 'Nothing was changed.',
    extra: {
      created: result.created,
      summary: result.summary,
      broken_widgets: result.broken_widgets,
      warnings: result.warnings,
      ...(result.suggestion_id ? { suggestion_id: result.suggestion_id } : {}),
    },
  };
}

export function perViewerError(datasetId: string): ApiError {
  return new ApiError(
    'per_viewer_dataset',
    `${datasetId} is per_viewer: its rows differ by viewer and are fetched for each viewer from its source (the pull protocol). They are never stored.`,
    { dataset: datasetId },
  );
}

export function expiredError(datasetId: string, version: number): ApiError {
  return new ApiError('dataset_expired', `${datasetId} version ${version}: ${DATA_EXPIRED_MESSAGE}`, { dataset: datasetId, version });
}

function pageOf(
  head: { dataset: string; version: number; schema: Column[]; access: 'shared' | 'per_viewer'; as_of: string | null },
  rows: Row[],
  offset: number,
  limit: number,
) {
  const page = rows.slice(offset, offset + limit);
  return {
    ...head,
    row_count: rows.length,
    offset,
    rows: page,
    next_offset: offset + page.length < rows.length ? offset + page.length : null,
  };
}

function fileName(name: string): string {
  return name.replace(/[^A-Za-z0-9 _-]+/g, '').trim().replace(/\s+/g, '-').slice(0, 80) || 'export';
}

function csvCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  const text = typeof value === 'object' ? JSON.stringify(value) : String(value);
  // Formula injection: a cell a spreadsheet would run is quoted as text.
  const safe = /^[=+\-@\t\r]/.test(text) && !/^-?\d+(?:\.\d+)?$/.test(text) ? `'${text}` : text;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

export function toCsv(columns: Array<Pick<Column, 'key'> & { label?: string | undefined }>, rows: Row[]): string {
  const lines = [columns.map((column) => csvCell(column.label ?? column.key)).join(',')];
  for (const row of rows) lines.push(columns.map((column) => csvCell(row[column.key])).join(','));
  return `${lines.join('\r\n')}\r\n`;
}
