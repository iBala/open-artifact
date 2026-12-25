/**
 * Operations: the one way to change a dashboard. Agents (edit_dashboard over
 * MCP and REST), the web editor and the optional composer all send these, and
 * all pass the same validator.
 *
 * A batch is worked out on a copy of the structure, validated as a whole,
 * then written into the Y.Doc as one minimal-diff transaction: all of it or
 * none of it.
 *
 * Data ops never put rows in the Y.Doc. They return `dataset_writes`, the new
 * immutable dataset versions the server stores as blobs, and update the
 * structure's pointer {id, version}. A refresh that breaks a widget does not
 * fail; the widget is listed in `broken_widgets`. A widget or filter the batch
 * itself adds or edits must be sound, or the batch is refused.
 *
 * Suggest mode: the batch is checked exactly as in direct mode, then held as
 * one pending suggestion (with every id it creates fixed in advance) for a
 * person to accept or reject whole, like a doc's suggestions. Ops that carry
 * rows cannot be held in a suggestion and are refused in that mode.
 *
 * Not here, because they are artifact- or server-level: create, duplicate and
 * delete of the dashboard itself, sharing, comments, and versions
 * (list_versions, restore_version, label_version). `idempotency_key` is
 * handled by the server's ops kernel (F2).
 */

import { z } from 'zod';
import { prepareDataset, removedColumns, schemaChanged, type DatasetLimits } from './dataset.js';
import { closest, didYouMean } from './didyoumean.js';
import { isId, newId, newSuggestionId } from './ids.js';
import { validateDashboard, zodMessages, propKeysOf, type Issue } from './safety.js';
import {
  Column,
  ColumnKey,
  DataSource,
  DatasetAccess,
  DatasetId,
  Filter,
  FilterId,
  FilterTarget,
  FILTER_VALUE_SCHEMAS,
  filterValueHint,
  FilterType,
  GRID_COLUMNS,
  MobileRect,
  Query,
  Scalar,
  SectionId,
  ThemeOverride,
  WidgetId,
  describeDataSource,
  isHostDataSource,
  type Dataset,
  type Row,
} from './schema.js';
import {
  AI_MODES,
  DashboardStructure as StructureSchema,
  readingOrder,
  type OpAuthor,
  type DashboardStructure,
  type DatasetRef,
  type StoredFilter,
  type Suggestion,
} from './structure.js';
import { TEXT_PROP, WIDGET_INFO, WIDGET_PROPS, WIDGET_TYPES, WidgetStyle, type Widget, type WidgetType } from './widgets.js';
import { structureRevision, writeStructure, yDocToStructure } from './ydoc.js';
import type * as Y from 'yjs';
import { widgetLabel } from './compute.js';

// --- op schemas ---------------------------------------------------------------

const PartialRect = z.strictObject({
  x: z.number().int().min(0).max(GRID_COLUMNS - 1).optional(),
  y: z.number().int().min(0).max(10_000).optional(),
  w: z.number().int().min(1).max(GRID_COLUMNS).optional(),
  h: z.number().int().min(1).max(48).optional(),
});

const WidgetType_ = z.string().min(1);
const Props = z.record(z.string(), z.unknown());
const DatasetRows = z.union([z.array(z.record(z.string(), z.unknown())), z.record(z.string(), z.unknown())]);

const widgetFields = {
  title: z.string().max(200).optional(),
  description: z.string().max(1_000).optional(),
  section_id: SectionId.nullable().optional(),
  layout: PartialRect.optional(),
  query: Query.optional(),
  props: Props.optional(),
  style: WidgetStyle.optional(),
  ignore_filters: z.array(FilterId).optional(),
};

export const OPS = {
  // Dashboard
  rename: z.strictObject({ op: z.literal('rename'), title: z.string().trim().min(1).max(300) }),
  set_meta: z.strictObject({
    op: z.literal('set_meta'),
    description: z.string().max(5_000).optional(),
    tags: z.array(z.string().min(1).max(60)).max(30).optional(),
    metrics: z.array(z.string().min(1).max(80)).max(50).optional(),
    dimensions: z.array(z.string().min(1).max(80)).max(50).optional(),
    sensitive: z.boolean().optional(),
  }),
  set_theme: z.strictObject({
    op: z.literal('set_theme'),
    theme: ThemeOverride,
    /** true: the theme becomes exactly this. false (default): merged into the current overrides. */
    replace: z.boolean().optional(),
  }),
  set_settings: z.strictObject({
    op: z.literal('set_settings'),
    export_allowed: z.boolean().optional(),
    ai_mode: z.enum(AI_MODES).optional(),
    refresh_policy: z
      .strictObject({
        mode: z.enum(['manual', 'push', 'pull']).optional(),
        max_age_seconds: z.number().int().min(0).max(86_400 * 30).nullable().optional(),
        viewer_refresh: z.boolean().optional(),
      })
      .optional(),
  }),
  // Widgets
  add_widget: z.strictObject({ op: z.literal('add_widget'), id: WidgetId.optional(), type: WidgetType_, ...widgetFields }),
  update_widget: z.strictObject({
    op: z.literal('update_widget'),
    id: WidgetId,
    title: z.string().max(200).nullable().optional(),
    description: z.string().max(1_000).nullable().optional(),
    section_id: SectionId.nullable().optional(),
    layout: PartialRect.optional(),
    /** Replaces the whole query; null removes it. */
    query: Query.nullable().optional(),
    /** Merged into the props; a null value removes that prop. */
    props: Props.optional(),
    /** Merged into the style; null removes the style, a null value removes that field. */
    style: z.record(z.string(), z.unknown()).nullable().optional(),
    ignore_filters: z.array(FilterId).nullable().optional(),
  }),
  replace_widget: z.strictObject({
    op: z.literal('replace_widget'),
    id: WidgetId,
    widget: z.strictObject({ type: WidgetType_, ...widgetFields }),
  }),
  change_widget_type: z.strictObject({ op: z.literal('change_widget_type'), id: WidgetId, type: WidgetType_, props: Props.optional() }),
  move_widget: z.strictObject({ op: z.literal('move_widget'), id: WidgetId, layout: PartialRect.optional(), section_id: SectionId.nullable().optional() }),
  duplicate_widget: z.strictObject({
    op: z.literal('duplicate_widget'),
    id: WidgetId,
    new_id: WidgetId.optional(),
    layout: PartialRect.optional(),
    section_id: SectionId.nullable().optional(),
  }),
  delete_widget: z.strictObject({ op: z.literal('delete_widget'), id: WidgetId }),
  // Layout
  add_section: z.strictObject({
    op: z.literal('add_section'),
    id: SectionId.optional(),
    title: z.string().trim().min(1).max(200),
    kind: z.enum(['section', 'tab']).optional(),
    description: z.string().max(1_000).optional(),
    /** Put it after this section; null for the top. Left out: at the end. */
    after: SectionId.nullable().optional(),
  }),
  update_section: z.strictObject({
    op: z.literal('update_section'),
    id: SectionId,
    title: z.string().trim().min(1).max(200).optional(),
    kind: z.enum(['section', 'tab']).optional(),
    description: z.string().max(1_000).nullable().optional(),
    collapsed: z.boolean().optional(),
  }),
  move_section: z.strictObject({ op: z.literal('move_section'), id: SectionId, after: SectionId.nullable() }),
  delete_section: z.strictObject({
    op: z.literal('delete_section'),
    id: SectionId,
    /** What happens to its widgets: moved to the top level (default) or deleted. */
    widgets: z.enum(['move_out', 'delete']).optional(),
  }),
  set_layout: z.strictObject({
    op: z.literal('set_layout'),
    items: z
      .array(z.strictObject({ id: WidgetId, section_id: SectionId.nullable().optional(), ...PartialRect.shape }))
      .min(1)
      .max(200),
  }),
  set_mobile_layout: z.strictObject({
    op: z.literal('set_mobile_layout'),
    /** Positions on the 4-column small-screen grid; null clears it (widgets then stack in reading order). */
    items: z.array(z.strictObject({ id: WidgetId, ...MobileRect.shape })).max(200).nullable(),
  }),
  // Filters
  add_filter: z.strictObject({
    op: z.literal('add_filter'),
    id: FilterId.optional(),
    type: FilterType,
    label: z.string().trim().min(1).max(120),
    column: ColumnKey,
    targets: z.array(FilterTarget).min(1).max(20).optional(),
    default: z.unknown().optional(),
    options: z.array(Scalar).max(500).optional(),
    placement: z.enum(['top', 'grid']).optional(),
  }),
  update_filter: z.strictObject({
    op: z.literal('update_filter'),
    id: FilterId,
    type: FilterType.optional(),
    label: z.string().trim().min(1).max(120).optional(),
    column: ColumnKey.optional(),
    targets: z.array(FilterTarget).min(1).max(20).nullable().optional(),
    default: z.unknown().optional(),
    options: z.array(Scalar).max(500).nullable().optional(),
    placement: z.enum(['top', 'grid']).optional(),
  }),
  delete_filter: z.strictObject({ op: z.literal('delete_filter'), id: FilterId }),
  set_default_filters: z.strictObject({ op: z.literal('set_default_filters'), values: z.record(FilterId, z.unknown()) }),
  // Data
  put_dataset: z.strictObject({
    op: z.literal('put_dataset'),
    /** Left out: a new dataset. Given: a new version of that dataset (or a new dataset with this id). */
    dataset: DatasetId.optional(),
    name: z.string().trim().min(1).max(200).optional(),
    /** Left out: read from the rows, keeping labels and formats of columns that still match. */
    schema: z.array(Column).min(1).max(500).optional(),
    rows: DatasetRows.optional(),
    as_of: z.string().max(40).optional(),
    access: DatasetAccess.optional(),
    source: DataSource.optional(),
    key: ColumnKey.optional(),
  }),
  append_rows: z.strictObject({ op: z.literal('append_rows'), dataset: DatasetId, rows: DatasetRows, as_of: z.string().max(40).optional() }),
  patch_rows: z.strictObject({
    op: z.literal('patch_rows'),
    dataset: DatasetId,
    /** The column that identifies rows. Defaults to the dataset's key. */
    key: ColumnKey.optional(),
    /** Each holds the key and the fields to change. */
    rows: z.array(z.record(z.string(), z.unknown())).min(1),
    /** Add rows whose key is not found, instead of failing. */
    upsert: z.boolean().optional(),
    as_of: z.string().max(40).optional(),
  }),
  delete_dataset: z.strictObject({ op: z.literal('delete_dataset'), dataset: DatasetId }),
  set_data_source: z.strictObject({ op: z.literal('set_data_source'), dataset: DatasetId, source: DataSource.nullable() }),
  set_dataset_access: z.strictObject({ op: z.literal('set_dataset_access'), dataset: DatasetId, access: DatasetAccess }),
  // Text
  set_text: z.strictObject({ op: z.literal('set_text'), id: WidgetId, find: z.string().optional(), text: z.string().max(50_000) }),
  // Suggestions
  accept_suggestion: z.strictObject({ op: z.literal('accept_suggestion'), id: z.string() }),
  reject_suggestion: z.strictObject({ op: z.literal('reject_suggestion'), id: z.string() }),
} as const;

export type OpName = keyof typeof OPS;
export const OP_NAMES = Object.keys(OPS) as OpName[];

export const DashboardOp = z.discriminatedUnion(
  'op',
  Object.values(OPS) as unknown as [(typeof OPS)['rename'], ...Array<(typeof OPS)[OpName]>],
);
export type DashboardOp = { [K in OpName]: z.input<(typeof OPS)[K]> }[OpName];
type OpOf<K extends OpName> = z.output<(typeof OPS)[K]>;
type AnyOp = { [K in OpName]: OpOf<K> }[OpName];

/** Ops that carry rows, which a suggestion cannot hold. */
const ROW_OPS = new Set<OpName>(['append_rows', 'patch_rows']);

/** The most ops one batch may carry. */
export const MAX_OPS_PER_BATCH = 200;

// --- results ------------------------------------------------------------------------

export interface ApplyOptions {
  /** 'suggest' holds the batch for a person to accept; 'direct' applies it. Follows the dashboard's AI mode. */
  mode: 'direct' | 'suggest';
  author: OpAuthor;
  /** Refuse the batch unless the dashboard is still at this revision. */
  base_revision?: string;
  /** Validate and report, but change nothing. */
  dry_run?: boolean;
  /** The comment thread a suggestion answers. */
  thread_id?: string;
  /**
   * The current rows of datasets that append_rows and patch_rows change,
   * by dataset id (see datasetsNeeded). Only those ops need them.
   */
  datasets?: Record<string, Pick<Dataset, 'rows'> | undefined>;
  limits?: Partial<DatasetLimits>;
  /** For as_of and created_at. Default: now. */
  now?: Date;
}

export interface OpError {
  /** The op's index in the batch; -1 for the batch as a whole. */
  index: number;
  op?: string;
  /** The widget, filter, section or dataset concerned. */
  id?: string;
  rule: string;
  /** Says what to do instead, so an agent can correct itself. */
  message: string;
}

export interface DatasetWrite {
  /** The new version to store as an immutable blob, then point at. */
  dataset: Dataset;
  /** Columns were added, removed, renamed or retyped. The server records a structure version only then (§3). */
  schema_changed: boolean;
  /** Uncompressed JSON size of the rows. */
  bytes: number;
}

export interface AccessChange {
  dataset: string;
  access: 'shared' | 'per_viewer';
  /** Switching to per_viewer: drop the stored rows from every retained version of this dataset. */
  drop_stored_rows: boolean;
}

export interface Created {
  index: number;
  kind: 'widget' | 'filter' | 'section' | 'dataset';
  id: string;
}

export interface ApplyResult {
  ok: boolean;
  mode: 'direct' | 'suggest';
  dry_run: boolean;
  /** The revision now (after the batch, when it was applied). */
  revision: string;
  applied: number;
  errors: OpError[];
  created: Created[];
  /** One line per change, e.g. 'Added bar w:k3 "Revenue by region"'. */
  summary: string[];
  /** In suggest mode, the pending suggestion's id. */
  suggestion_id?: string;
  dataset_writes: DatasetWrite[];
  dataset_deletes: string[];
  access_changes: AccessChange[];
  /** Widgets that cannot show their data after this batch (e.g. a refresh dropped a column). */
  broken_widgets: Array<{ id: string; message: string }>;
  warnings: string[];
  /** The structure after the batch (or as it would be, for a dry run). */
  structure: DashboardStructure;
}

class OpFailure extends Error {
  constructor(
    readonly rule: string,
    message: string,
    readonly id?: string,
  ) {
    super(message);
  }
}

// --- shape checks ----------------------------------------------------------------------

/**
 * Checks the shape of each op from outside (an agent's JSON), with teaching
 * errors. Returns the parsed ops, or the errors.
 */
export function parseOps(input: unknown): { ops: AnyOp[]; errors: OpError[] } {
  if (!Array.isArray(input)) return { ops: [], errors: [{ index: -1, rule: 'invalid_batch', message: 'ops must be a list of operations, such as [{"op": "rename", "title": "Sales"}].' }] };
  const ops: AnyOp[] = [];
  const errors: OpError[] = [];
  input.forEach((raw, index) => {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      errors.push({ index, rule: 'invalid_op', message: `ops[${index}] is not an object; each op looks like {"op": "delete_widget", "id": "w:k3f9x2ab"}.` });
      return;
    }
    const name = (raw as { op?: unknown }).op;
    if (typeof name !== 'string' || !(name in OPS)) {
      const hint = typeof name === 'string' ? didYouMean(name, OP_NAMES, 0) : '';
      errors.push({
        index,
        rule: 'unknown_op',
        message: `ops[${index}]: "op" ${typeof name === 'string' ? `"${name}" is not an operation${hint}` : 'is missing'}${hint ? '' : `. Operations: ${OP_NAMES.join(', ')}`}.`,
      });
      return;
    }
    const schema = OPS[name as OpName];
    const parsed = schema.safeParse(raw);
    if (!parsed.success) {
      const known = (path: PropertyKey[]) => (path.length === 0 ? Object.keys(schema.shape) : undefined);
      for (const message of zodMessages(parsed.error, `ops[${index}] (${name}): `, known)) {
        errors.push({ index, op: name, rule: 'invalid_op', message });
      }
      return;
    }
    ops.push(parsed.data as AnyOp);
  });
  return { ops, errors };
}

/** Datasets whose current rows applyOps needs (for append_rows and patch_rows). */
export function datasetsNeeded(ops: unknown): string[] {
  if (!Array.isArray(ops)) return [];
  const ids = new Set<string>();
  for (const op of ops) {
    if (op && typeof op === 'object' && ['append_rows', 'patch_rows'].includes((op as { op?: string }).op ?? '')) {
      const id = (op as { dataset?: unknown }).dataset;
      if (typeof id === 'string') ids.add(id);
    }
  }
  return [...ids];
}

// --- applying -----------------------------------------------------------------------------

/**
 * Works out a batch against a structure without touching any Y.Doc. The
 * server can use this to store dataset blobs first, then writeStructure.
 */
export function planOps(current: DashboardStructure, rawOps: unknown, options: ApplyOptions): ApplyResult {
  const revision = structureRevision(current);
  const mode = options.mode;
  const base: Omit<ApplyResult, 'ok' | 'errors'> = {
    mode,
    dry_run: options.dry_run === true,
    revision,
    applied: 0,
    created: [],
    summary: [],
    dataset_writes: [],
    dataset_deletes: [],
    access_changes: [],
    broken_widgets: [],
    warnings: [],
    structure: current,
  };
  const fail = (errors: OpError[]): ApplyResult => ({ ...base, ok: false, errors });

  if (options.base_revision !== undefined && options.base_revision !== revision) {
    return fail([
      {
        index: -1,
        rule: 'stale_revision',
        message: `The dashboard changed since revision ${options.base_revision}; it is now at ${revision}. Call read_dashboard again and resend the batch.`,
      },
    ]);
  }
  if (!Array.isArray(rawOps) || rawOps.length === 0) return fail([{ index: -1, rule: 'empty_batch', message: 'Send at least one op.' }]);
  if (rawOps.length > MAX_OPS_PER_BATCH) {
    return fail([{ index: -1, rule: 'batch_too_large', message: `A batch holds at most ${MAX_OPS_PER_BATCH} ops; this one has ${rawOps.length}. Split it.` }]);
  }
  const { ops, errors } = parseOps(rawOps);
  if (errors.length) return fail(errors);

  if (mode === 'suggest') {
    const refused: OpError[] = [];
    ops.forEach((op, index) => {
      if (ROW_OPS.has(op.op) || (op.op === 'put_dataset' && op.rows !== undefined)) {
        refused.push({ index, op: op.op, rule: 'cannot_suggest', message: `ops[${index}] (${op.op}): rows cannot be held in a suggestion. Send data changes in direct mode, or propose them in a comment.` });
      } else if (op.op === 'accept_suggestion' || op.op === 'reject_suggestion') {
        refused.push({ index, op: op.op, rule: 'cannot_suggest', message: `ops[${index}] (${op.op}): deciding a suggestion is itself a direct change; send it in direct mode.` });
      }
    });
    if (refused.length) return fail(refused);
  }

  const run = new BatchRun(clone(current), options);
  for (const [index, op] of ops.entries()) {
    try {
      run.apply(op, index);
    } catch (error) {
      if (error instanceof OpFailure) {
        return fail([{ index, op: op.op, rule: error.rule, message: error.message, ...(error.id ? { id: error.id } : {}) }]);
      }
      return fail([{ index, op: op.op, rule: 'invalid_op', message: `ops[${index}] (${op.op}): ${error instanceof Error ? error.message : String(error)}` }]);
    }
  }

  // Shape of the whole.
  const next = run.finish();
  const parsed = StructureSchema.safeParse(next);
  if (!parsed.success) {
    return fail(
      zodMessages(parsed.error, '').map((message) => ({ index: -1, rule: 'invalid_result', message: `The batch would leave the dashboard invalid: ${describeStructurePath(next, message)}` })),
    );
  }
  const result = parsed.data as DashboardStructure;
  result.widgets = readingOrder(result);

  // Meaning of the whole.
  // Markdown is checked when it changes; what is already stored passed this gate before.
  const issues = validateDashboard(result, { markdownOnly: run.touched });
  const blocking: Issue[] = [];
  const broken: Issue[] = [];
  const warnings: string[] = [];
  for (const issue of issues) {
    if (issue.severity === 'warning') {
      if (run.touched.has(issue.id)) warnings.push(issue.message);
    } else if (run.touched.has(issue.id)) blocking.push(issue);
    else broken.push(issue);
  }
  if (blocking.length) {
    return fail(blocking.map((issue) => ({ index: run.lastTouch.get(issue.id) ?? -1, op: opAt(ops, run.lastTouch.get(issue.id)), id: issue.id, rule: issue.rule, message: issue.message })));
  }
  const brokenWidgets = new Map<string, string>();
  for (const issue of broken) {
    if (!brokenWidgets.has(issue.id)) brokenWidgets.set(issue.id, issue.message);
  }

  if (mode === 'suggest') {
    const suggestion: Suggestion = {
      id: newSuggestionId(),
      author: options.author,
      created_at: (options.now ?? new Date()).toISOString(),
      thread_id: options.thread_id ?? null,
      base_revision: revision,
      ops: run.fixedOps,
      summary: run.summary,
      touches: [...run.touched].filter((id) => id !== 'dashboard'),
    };
    const held = clone(current);
    held.suggestions = [...held.suggestions, suggestion];
    return {
      ...base,
      ok: true,
      errors: [],
      applied: ops.length,
      created: run.created,
      summary: run.summary.map((line) => `Suggested: ${line}`),
      suggestion_id: suggestion.id,
      warnings,
      broken_widgets: [...brokenWidgets].map(([id, message]) => ({ id, message })),
      structure: held,
      revision: options.dry_run ? revision : structureRevision(held),
    };
  }

  return {
    ...base,
    ok: true,
    errors: [],
    applied: ops.length,
    created: run.created,
    summary: run.summary,
    dataset_writes: run.writes(),
    dataset_deletes: run.deletes,
    access_changes: run.accessChanges,
    broken_widgets: [...brokenWidgets].map(([id, message]) => ({ id, message })),
    warnings,
    structure: result,
    revision: options.dry_run ? revision : structureRevision(result),
  };
}

/** The origin given to the Yjs transaction, so listeners can tell who wrote it. */
export interface OpsOrigin {
  source: 'dashboard-ops';
  author: OpAuthor;
}

/**
 * Applies a batch to a live Y.Doc in one transaction: all of it or none of
 * it. Never throws for a bad op; the errors say what was wrong.
 */
export function applyOps(ydoc: Y.Doc, ops: unknown, options: ApplyOptions): ApplyResult {
  const result = planOps(yDocToStructure(ydoc), ops, options);
  if (!result.ok || result.dry_run) return result;
  const origin: OpsOrigin = { source: 'dashboard-ops', author: options.author };
  writeStructure(ydoc, result.structure, origin);
  return result;
}

function opAt(ops: AnyOp[], index: number | undefined): string | undefined {
  return index === undefined ? undefined : ops[index]?.op;
}

function describeStructurePath(structure: DashboardStructure, message: string): string {
  // "widgets[3].layout: …" → "w:abc (bar): layout: …"
  return message.replace(/^(widgets|filters|sections|datasets)\[(\d+)\]\.?/, (all, list: string, i: string) => {
    const item = (structure as unknown as Record<string, Array<{ id: string; type?: string }>>)[list]?.[Number(i)];
    if (!item) return all;
    return list === 'widgets' ? `${item.id} (${item.type}): ` : `${item.id}: `;
  });
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

// --- the batch ------------------------------------------------------------------------------

interface WorkingData {
  ref: DatasetRef;
  rows: Row[] | null;
  dirty: boolean;
  before: Column[] | undefined;
  bytes: number;
}

class BatchRun {
  readonly created: Created[] = [];
  readonly summary: string[] = [];
  /** Ids that widget, filter, section or dashboard ops changed; their problems refuse the batch. */
  readonly touched = new Set<string>();
  readonly lastTouch = new Map<string, number>();
  readonly deletes: string[] = [];
  readonly accessChanges: AccessChange[] = [];
  /** The ops as they would be re-run on accepting a suggestion: created ids filled in. */
  readonly fixedOps: unknown[] = [];
  private readonly data = new Map<string, WorkingData>();
  private index = 0;
  private readonly now: Date;

  constructor(
    private readonly s: DashboardStructure,
    private readonly options: ApplyOptions,
  ) {
    this.now = options.now ?? new Date();
  }

  apply(op: AnyOp, index: number): void {
    this.index = index;
    const fixed: Record<string, unknown> = { ...op };
    switch (op.op) {
      case 'rename':
        this.s.title = op.title;
        this.touch('dashboard');
        this.say(`Renamed the dashboard to "${op.title}"`);
        break;
      case 'set_meta': {
        const fields = op as Record<string, unknown>;
        const changed = ['description', 'tags', 'metrics', 'dimensions', 'sensitive'].filter((k) => fields[k] !== undefined);
        if (!changed.length) throw this.fail('empty_op', 'set_meta: give at least one of description, tags, metrics, dimensions, sensitive');
        Object.assign(this.s.meta, Object.fromEntries(changed.map((k) => [k, fields[k]])));
        this.touch('dashboard');
        this.say(`Set ${changed.join(', ')}`);
        break;
      }
      case 'set_theme': {
        if (op.replace) this.s.theme = clone(op.theme);
        else this.s.theme = { ...this.s.theme, ...op.theme, colors: op.theme.colors ? { ...(this.s.theme.colors ?? {}), ...op.theme.colors } : this.s.theme.colors };
        if (!this.s.theme.colors) delete this.s.theme.colors;
        this.touch('dashboard');
        this.say(op.replace ? 'Replaced the theme' : `Set theme ${Object.keys(op.theme).join(', ')}`);
        break;
      }
      case 'set_settings': {
        const changed: string[] = [];
        if (op.export_allowed !== undefined) {
          this.s.settings.export_allowed = op.export_allowed;
          changed.push('export_allowed');
        }
        if (op.ai_mode !== undefined) {
          this.s.settings.ai_mode = op.ai_mode;
          changed.push('ai_mode');
        }
        if (op.refresh_policy) {
          const rp = { ...this.s.settings.refresh_policy };
          if (op.refresh_policy.mode !== undefined) rp.mode = op.refresh_policy.mode;
          if (op.refresh_policy.viewer_refresh !== undefined) rp.viewer_refresh = op.refresh_policy.viewer_refresh;
          if (op.refresh_policy.max_age_seconds === null) delete rp.max_age_seconds;
          else if (op.refresh_policy.max_age_seconds !== undefined) rp.max_age_seconds = op.refresh_policy.max_age_seconds;
          this.s.settings.refresh_policy = rp;
          changed.push('refresh_policy');
        }
        if (!changed.length) throw this.fail('empty_op', 'set_settings: give at least one of export_allowed, ai_mode, refresh_policy');
        this.touch('dashboard');
        this.say(`Set ${changed.join(', ')}`);
        break;
      }
      case 'add_widget':
        fixed.id = this.addWidget(op);
        break;
      case 'update_widget':
        this.updateWidget(op);
        break;
      case 'replace_widget':
        this.replaceWidget(op);
        break;
      case 'change_widget_type':
        this.changeType(op);
        break;
      case 'move_widget':
        this.moveWidget(op);
        break;
      case 'duplicate_widget':
        fixed.new_id = this.duplicateWidget(op);
        break;
      case 'delete_widget': {
        const w = this.widget(op.id);
        this.s.widgets = this.s.widgets.filter((x) => x.id !== op.id);
        if (this.s.mobile_layout) delete this.s.mobile_layout[op.id];
        this.say(`Deleted ${describeWidget(w)}`);
        break;
      }
      case 'add_section':
        fixed.id = this.addSection(op);
        break;
      case 'update_section': {
        const section = this.section(op.id);
        if (op.title !== undefined) section.title = op.title;
        if (op.kind !== undefined) section.kind = op.kind;
        if (op.description === null) delete section.description;
        else if (op.description !== undefined) section.description = op.description;
        if (op.collapsed !== undefined) section.collapsed = op.collapsed;
        this.touch(section.id);
        this.say(`Updated section ${section.id} "${section.title}"`);
        break;
      }
      case 'move_section': {
        const section = this.section(op.id);
        if (op.after === op.id) throw this.fail('invalid_move', `${op.id} cannot move after itself`, op.id);
        if (op.after !== null) this.section(op.after);
        this.s.sections = this.s.sections.filter((x) => x.id !== op.id);
        const at = op.after === null ? 0 : this.s.sections.findIndex((x) => x.id === op.after) + 1;
        this.s.sections.splice(at, 0, section);
        this.touch(section.id);
        this.say(`Moved section ${section.id} ${op.after === null ? 'to the top' : `after ${op.after}`}`);
        break;
      }
      case 'delete_section':
        this.deleteSection(op);
        break;
      case 'set_layout':
        for (const item of op.items) {
          const w = this.widget(item.id);
          if (item.section_id !== undefined) {
            if (item.section_id !== null) this.section(item.section_id);
            w.section_id = item.section_id;
          }
          w.layout = this.mergeRect(w, item);
          this.touch(w.id);
        }
        this.say(`Laid out ${op.items.length} widget${op.items.length > 1 ? 's' : ''}`);
        break;
      case 'set_mobile_layout':
        if (op.items === null) {
          this.s.mobile_layout = null;
          this.say('Cleared the small-screen layout');
        } else {
          const layout: Record<string, { x: number; y: number; w: number; h: number }> = {};
          for (const item of op.items) {
            this.widget(item.id);
            layout[item.id] = { x: item.x, y: item.y, w: item.w, h: item.h };
          }
          this.s.mobile_layout = layout;
          this.say(`Set the small-screen layout for ${op.items.length} widget${op.items.length === 1 ? '' : 's'}`);
        }
        this.touch('dashboard');
        break;
      case 'add_filter':
        fixed.id = this.addFilter(op);
        break;
      case 'update_filter':
        this.updateFilter(op);
        break;
      case 'delete_filter':
        this.deleteFilter(op.id);
        break;
      case 'set_default_filters':
        for (const [id, value] of Object.entries(op.values)) {
          const filter = this.filter(id);
          if (value === null || value === undefined) delete filter.default;
          else {
            this.checkFilterValue(filter.type, value, filter.id);
            filter.default = value;
          }
          this.touch(filter.id);
        }
        this.say(`Set the default of ${Object.keys(op.values).join(', ')}`);
        break;
      case 'put_dataset':
        fixed.dataset = this.putDataset(op);
        break;
      case 'append_rows':
        this.appendRows(op);
        break;
      case 'patch_rows':
        this.patchRows(op);
        break;
      case 'delete_dataset':
        this.deleteDataset(op.dataset);
        break;
      case 'set_data_source': {
        const ref = this.dataset(op.dataset);
        if (op.source === null) {
          if (ref.access === 'per_viewer') throw this.fail('missing_source', `${ref.id} is per_viewer and must keep a source; set_dataset_access to "shared" first`, ref.id);
          delete ref.source;
        } else {
          if (ref.access === 'per_viewer' && !isHostDataSource(op.source)) {
            throw this.fail('invalid_source', `${ref.id} is per_viewer and requires a host app source (host_id + dataset)`, ref.id);
          }
          ref.source = op.source;
        }
        this.touchData(ref.id);
        this.say(op.source ? `Set the source of ${ref.id} to ${describeDataSource(op.source)}` : `Removed the source of ${ref.id}`);
        break;
      }
      case 'set_dataset_access':
        this.setAccess(op);
        break;
      case 'set_text':
        this.setText(op);
        break;
      case 'accept_suggestion':
        this.decide(op.id, 'accept');
        break;
      case 'reject_suggestion':
        this.decide(op.id, 'reject');
        break;
    }
    this.fixedOps.push(fixed);
  }

  /** The structure after the batch, with working dataset refs written back. */
  finish(): DashboardStructure {
    return this.s;
  }

  writes(): DatasetWrite[] {
    const out: DatasetWrite[] = [];
    for (const [id, work] of this.data) {
      if (!work.dirty || !this.s.datasets.some((d) => d.id === id)) continue;
      const ref = work.ref;
      out.push({
        dataset: {
          id,
          version: ref.version,
          schema: ref.schema,
          // A per-viewer dataset is never stored with rows.
          rows: ref.access === 'per_viewer' ? [] : (work.rows ?? []),
          asOf: ref.as_of ?? this.now.toISOString(),
          access: ref.access,
          ...(ref.source ? { source: ref.source } : {}),
          ...(ref.key ? { key: ref.key } : {}),
        },
        schema_changed: schemaChanged(work.before, ref.schema),
        bytes: work.bytes,
      });
    }
    return out;
  }

  // --- helpers ---------------------------------------------------------------------------

  private fail(rule: string, message: string, id?: string): OpFailure {
    return new OpFailure(rule, message, id);
  }

  private say(line: string): void {
    this.summary.push(line);
  }

  private touch(id: string): void {
    this.touched.add(id);
    this.lastTouch.set(id, this.index);
  }

  private touchData(id: string): void {
    // A dataset's own problems refuse the batch; widgets it breaks are only reported.
    this.touch(id);
  }

  private record(kind: Created['kind'], id: string): void {
    this.created.push({ index: this.index, kind, id });
  }

  private allIds(): Set<string> {
    return new Set([
      ...this.s.widgets.map((w) => w.id),
      ...this.s.filters.map((f) => f.id),
      ...this.s.sections.map((x) => x.id),
      ...this.s.datasets.map((d) => d.id),
    ]);
  }

  private freshId(kind: 'w' | 'f' | 's' | 'd', wanted?: string): string {
    const ids = this.allIds();
    if (wanted !== undefined) {
      if (!isId(kind, wanted)) throw this.fail('invalid_id', `"${wanted}" is not a valid id; ids look like ${kind}:k3f9x2ab (2 to 32 of a-z, 0-9, _ and -)`);
      if (ids.has(wanted)) throw this.fail('duplicate_id', `${wanted} already exists; leave "id" out to get a new one`, wanted);
      return wanted;
    }
    let id = newId(kind);
    while (ids.has(id)) id = newId(kind);
    return id;
  }

  private notFound(kind: string, id: string, candidates: string[], hint: string): OpFailure {
    const near = closest(id, candidates);
    return this.fail(`unknown_${kind}`, `No ${kind} ${id} in this dashboard${near ? `; did you mean ${near}?` : '.'} ${hint}`, id);
  }

  private widget(id: string): Widget {
    const w = this.s.widgets.find((x) => x.id === id);
    if (!w) throw this.notFound('widget', id, this.s.widgets.map((x) => x.id), 'read_dashboard lists the widget ids.');
    return w;
  }

  private section(id: string) {
    const s = this.s.sections.find((x) => x.id === id);
    if (!s) throw this.notFound('section', id, this.s.sections.map((x) => x.id), 'read_dashboard lists the sections.');
    return s;
  }

  private filter(id: string): StoredFilter {
    const f = this.s.filters.find((x) => x.id === id);
    if (!f) throw this.notFound('filter', id, this.s.filters.map((x) => x.id), 'read_dashboard lists the filters.');
    return f;
  }

  private dataset(id: string): DatasetRef {
    const d = this.s.datasets.find((x) => x.id === id);
    if (!d) throw this.notFound('dataset', id, this.s.datasets.map((x) => x.id), 'put_dataset creates one.');
    return d;
  }

  private widgetType(type: string): WidgetType {
    if ((WIDGET_TYPES as string[]).includes(type)) return type as WidgetType;
    throw this.fail('unknown_type', `"${type}" is not a widget type${didYouMean(type, WIDGET_TYPES, 0)}. Types: ${WIDGET_TYPES.join(', ')}.`);
  }

  /** Props filled with defaults, or a teaching error naming the widget. */
  private props(id: string, type: WidgetType, props: Record<string, unknown>): Record<string, unknown> {
    const parsed = WIDGET_PROPS[type].safeParse(props);
    if (!parsed.success) {
      const messages = zodMessages(parsed.error, `${id} (${type}): `, (p) => propKeysOf(type, p));
      throw this.fail('invalid_props', messages.join('; '), id);
    }
    return parsed.data as Record<string, unknown>;
  }

  private mergeRect(w: Widget, patch: { x?: number; y?: number; w?: number; h?: number }): Widget['layout'] {
    const next = {
      x: patch.x ?? w.layout.x,
      y: patch.y ?? w.layout.y,
      w: patch.w ?? w.layout.w,
      h: patch.h ?? w.layout.h,
    };
    if (next.x + next.w > GRID_COLUMNS) {
      if (patch.x === undefined) next.x = GRID_COLUMNS - next.w;
      else throw this.fail('invalid_layout', `${widgetLabel(w)}: layout x ${next.x} + w ${next.w} is past the ${GRID_COLUMNS}-column grid; x + w must be at most ${GRID_COLUMNS}`, w.id);
    }
    return next;
  }

  /**
   * The first free spot of w×h in a section, scanning from the top of the
   * section's last row, so new widgets go next to or below the last ones.
   */
  private place(sectionId: string | null | undefined, size: { w: number; h: number }, except?: string): { x: number; y: number } {
    const others = this.s.widgets.filter((x) => (x.section_id ?? null) === (sectionId ?? null) && x.id !== except);
    const startY = others.reduce((m, x) => Math.max(m, x.layout.y), 0);
    const free = (x: number, y: number) =>
      others.every((o) => !(x < o.layout.x + o.layout.w && o.layout.x < x + size.w && y < o.layout.y + o.layout.h && o.layout.y < y + size.h));
    for (let y = startY; y < startY + 10_000; y += 1) {
      for (let x = 0; x + size.w <= GRID_COLUMNS; x += 1) if (free(x, y)) return { x, y };
    }
    return { x: 0, y: startY };
  }

  private layoutFor(sectionId: string | null | undefined, type: WidgetType, layout: { x?: number; y?: number; w?: number; h?: number } | undefined, except?: string) {
    const size = { w: layout?.w ?? WIDGET_INFO[type].size.w, h: layout?.h ?? WIDGET_INFO[type].size.h };
    if (layout?.x !== undefined && layout.y !== undefined) {
      if (layout.x + size.w > GRID_COLUMNS) {
        throw this.fail('invalid_layout', `layout x ${layout.x} + w ${size.w} is past the ${GRID_COLUMNS}-column grid; x + w must be at most ${GRID_COLUMNS}`);
      }
      return { x: layout.x, y: layout.y, ...size };
    }
    const spot = this.place(sectionId, size, except);
    return { x: layout?.x ?? spot.x, y: layout?.y ?? spot.y, ...size };
  }

  private checkSection(id: string | null | undefined): void {
    if (id) this.section(id);
  }

  // --- widget ops ---------------------------------------------------------------------------

  private addWidget(op: OpOf<'add_widget'>): string {
    const type = this.widgetType(op.type);
    const id = this.freshId('w', op.id);
    this.checkSection(op.section_id);
    const widget: Widget = {
      id,
      type,
      ...(op.title !== undefined ? { title: op.title } : {}),
      ...(op.description !== undefined ? { description: op.description } : {}),
      ...(op.section_id ? { section_id: op.section_id } : {}),
      layout: this.layoutFor(op.section_id, type, op.layout),
      ...(op.query ? { query: op.query as Widget['query'] } : {}),
      props: this.props(id, type, op.props ?? {}),
      ...(op.style ? { style: op.style } : {}),
      ...(op.ignore_filters ? { ignore_filters: op.ignore_filters } : {}),
    };
    this.s.widgets.push(widget);
    this.touch(id);
    this.record('widget', id);
    this.say(`Added ${describeWidget(widget)}`);
    return id;
  }

  private updateWidget(op: OpOf<'update_widget'>): void {
    const w = this.widget(op.id);
    const changed: string[] = [];
    const set = <K extends keyof Widget>(key: K, value: Widget[K] | null | undefined) => {
      if (value === undefined) return;
      if (value === null) delete w[key];
      else w[key] = value as Widget[K];
      changed.push(String(key));
    };
    set('title', op.title);
    set('description', op.description);
    if (op.section_id !== undefined) {
      this.checkSection(op.section_id);
      if (op.section_id === null) delete w.section_id;
      else w.section_id = op.section_id;
      if (!op.layout) {
        const spot = this.place(op.section_id, w.layout, w.id);
        w.layout = { ...w.layout, ...spot };
      }
      changed.push('section_id');
    }
    if (op.layout) {
      w.layout = this.mergeRect(w, op.layout);
      changed.push('layout');
    }
    set('query', op.query as Widget['query'] | null | undefined);
    if (op.props) {
      const props = { ...w.props };
      for (const [k, v] of Object.entries(op.props)) {
        if (v === null) delete props[k];
        else props[k] = v;
      }
      w.props = this.props(w.id, w.type, props);
      changed.push(...Object.keys(op.props).map((k) => `props.${k}`));
    }
    if (op.style === null) {
      delete w.style;
      changed.push('style');
    } else if (op.style) {
      const style: Record<string, unknown> = { ...(w.style ?? {}) };
      for (const [k, v] of Object.entries(op.style)) {
        if (v === null) delete style[k];
        else style[k] = v;
      }
      const parsed = WidgetStyle.safeParse(style);
      if (!parsed.success) throw this.fail('invalid_style', zodMessages(parsed.error, `${widgetLabel(w)}: style.`).join('; '), w.id);
      if (Object.keys(parsed.data).length) w.style = parsed.data;
      else delete w.style;
      changed.push('style');
    }
    set('ignore_filters', op.ignore_filters);
    if (!changed.length) throw this.fail('empty_op', `update_widget ${w.id}: give at least one field to change (title, description, section_id, layout, query, props, style, ignore_filters)`, w.id);
    this.touch(w.id);
    this.say(`Updated ${describeWidget(w)}: ${changed.join(', ')}`);
  }

  private replaceWidget(op: OpOf<'replace_widget'>): void {
    const old = this.widget(op.id);
    const type = this.widgetType(op.widget.type);
    this.checkSection(op.widget.section_id);
    const section = op.widget.section_id === undefined ? old.section_id : op.widget.section_id;
    const layout = op.widget.layout
      ? this.layoutFor(section, type, { ...old.layout, ...op.widget.layout }, old.id)
      : { ...old.layout };
    const next: Widget = {
      id: old.id,
      type,
      ...(op.widget.title !== undefined ? { title: op.widget.title } : {}),
      ...(op.widget.description !== undefined ? { description: op.widget.description } : {}),
      ...(section ? { section_id: section } : {}),
      layout,
      ...(op.widget.query ? { query: op.widget.query as Widget['query'] } : {}),
      props: this.props(old.id, type, op.widget.props ?? {}),
      ...(op.widget.style ? { style: op.widget.style } : {}),
      ...(op.widget.ignore_filters ? { ignore_filters: op.widget.ignore_filters } : {}),
    };
    this.s.widgets = this.s.widgets.map((x) => (x.id === old.id ? next : x));
    this.touch(old.id);
    this.say(`Replaced ${old.id} with ${describeWidget(next)}`);
  }

  private changeType(op: OpOf<'change_widget_type'>): void {
    const w = this.widget(op.id);
    const type = this.widgetType(op.type);
    if (type === w.type && !op.props) throw this.fail('empty_op', `${widgetLabel(w)} is already a ${type}`, w.id);
    const carried = carryProps(w.props, type);
    let props: Record<string, unknown> = { ...carried, ...(op.props ?? {}) };
    let parsed = WIDGET_PROPS[type].safeParse(props);
    if (!parsed.success) {
      // Drop carried props that do not fit, keep what the caller sent, and try again.
      const bad = new Set(parsed.error.issues.map((i) => String(i.path[0])));
      props = Object.fromEntries(Object.entries(props).filter(([k]) => !bad.has(k) || (op.props && k in op.props)));
      parsed = WIDGET_PROPS[type].safeParse(props);
    }
    if (!parsed.success) {
      const messages = zodMessages(parsed.error, `${w.id} (${type}): `, (p) => propKeysOf(type, p));
      throw this.fail('invalid_props', `${messages.join('; ')}. Pass the missing props in change_widget_type's "props".`, w.id);
    }
    const from = w.type;
    w.type = type;
    w.props = parsed.data as Record<string, unknown>;
    const dropped: string[] = [];
    if (!WIDGET_INFO[type].data && w.query) {
      delete w.query;
      dropped.push('its query');
    }
    this.touch(w.id);
    this.say(`Changed ${w.id} from ${from} to ${type}${dropped.length ? ` (dropped ${dropped.join(', ')})` : ''}`);
  }

  private moveWidget(op: OpOf<'move_widget'>): void {
    const w = this.widget(op.id);
    if (op.layout === undefined && op.section_id === undefined) throw this.fail('empty_op', `move_widget ${w.id}: give layout, section_id or both`, w.id);
    if (op.section_id !== undefined) {
      this.checkSection(op.section_id);
      if (op.section_id === null) delete w.section_id;
      else w.section_id = op.section_id;
    }
    if (op.layout && op.layout.x !== undefined && op.layout.y !== undefined) {
      w.layout = this.mergeRect(w, op.layout);
    } else {
      const size = { w: op.layout?.w ?? w.layout.w, h: op.layout?.h ?? w.layout.h };
      const spot = op.section_id !== undefined ? this.place(w.section_id, size, w.id) : { x: w.layout.x, y: w.layout.y };
      w.layout = this.mergeRect(w, { ...spot, ...size, ...op.layout });
    }
    this.touch(w.id);
    const where = op.section_id === undefined ? '' : op.section_id === null ? ' to the top level' : ` to ${op.section_id}`;
    this.say(`Moved ${describeWidget(w)}${where} at x ${w.layout.x}, y ${w.layout.y} (${w.layout.w}×${w.layout.h})`);
  }

  private duplicateWidget(op: OpOf<'duplicate_widget'>): string {
    const source = this.widget(op.id);
    const id = this.freshId('w', op.new_id);
    if (op.section_id !== undefined) this.checkSection(op.section_id);
    const section = op.section_id === undefined ? source.section_id : op.section_id;
    const copy: Widget = { ...clone(source), id };
    if (section) copy.section_id = section;
    else delete copy.section_id;
    copy.layout = this.layoutFor(section, source.type, { w: source.layout.w, h: source.layout.h, ...op.layout });
    this.s.widgets.push(copy);
    this.touch(id);
    this.record('widget', id);
    this.say(`Duplicated ${source.id} as ${describeWidget(copy)}`);
    return id;
  }

  private setText(op: OpOf<'set_text'>): void {
    const w = this.widget(op.id);
    const prop = TEXT_PROP[w.type];
    if (!prop) {
      throw this.fail('not_a_text_widget', `${widgetLabel(w)} has no text; set_text works on text, callout and heading widgets. Use update_widget for its title or props.`, w.id);
    }
    const current = String(w.props[prop] ?? '');
    let next: string;
    if (op.find === undefined) next = op.text;
    else {
      if (op.find === '') throw this.fail('empty_find', `${widgetLabel(w)}: "find" is empty; give the exact text to change, or leave it out to replace all of it`, w.id);
      const at = current.indexOf(op.find);
      if (at < 0) {
        const shown = op.find.length > 60 ? `${op.find.slice(0, 60)}…` : op.find;
        throw this.fail('text_not_found', `${widgetLabel(w)}: "${shown}" is not in its ${prop}; match the text exactly as read_dashboard shows it`, w.id);
      }
      next = current.slice(0, at) + op.text + current.slice(at + op.find.length);
    }
    w.props = this.props(w.id, w.type, { ...w.props, [prop]: next });
    this.touch(w.id);
    this.say(`Changed the text of ${describeWidget(w)}`);
  }

  // --- section ops ---------------------------------------------------------------------------

  private addSection(op: OpOf<'add_section'>): string {
    const id = this.freshId('s', op.id);
    const section = { id, title: op.title, kind: op.kind ?? 'section', ...(op.description ? { description: op.description } : {}) } as DashboardStructure['sections'][number];
    if (op.after === undefined) this.s.sections.push(section);
    else if (op.after === null) this.s.sections.unshift(section);
    else {
      this.section(op.after);
      this.s.sections.splice(this.s.sections.findIndex((x) => x.id === op.after) + 1, 0, section);
    }
    this.touch(id);
    this.record('section', id);
    this.say(`Added ${section.kind} ${id} "${section.title}"`);
    return id;
  }

  private deleteSection(op: OpOf<'delete_section'>): void {
    const section = this.section(op.id);
    const inside = this.s.widgets.filter((w) => w.section_id === op.id);
    this.s.sections = this.s.sections.filter((x) => x.id !== op.id);
    if (op.widgets === 'delete') {
      this.s.widgets = this.s.widgets.filter((w) => w.section_id !== op.id);
      for (const w of inside) if (this.s.mobile_layout) delete this.s.mobile_layout[w.id];
    } else {
      // Keep their arrangement, below what is already at the top level.
      const top = this.s.widgets.filter((w) => !w.section_id);
      const offset = top.reduce((m, w) => Math.max(m, w.layout.y + w.layout.h), 0);
      for (const w of inside) {
        delete w.section_id;
        w.layout = { ...w.layout, y: w.layout.y + offset };
        this.touch(w.id);
      }
    }
    this.touch('dashboard');
    this.say(`Deleted section ${section.id} "${section.title}"${inside.length ? ` and ${op.widgets === 'delete' ? 'deleted' : 'moved out'} its ${inside.length} widget${inside.length > 1 ? 's' : ''}` : ''}`);
  }

  // --- filter ops ---------------------------------------------------------------------------

  private checkFilterValue(type: z.infer<typeof FilterType>, value: unknown, id: string): void {
    if (!FILTER_VALUE_SCHEMAS[type].safeParse(value).success) {
      throw this.fail('invalid_filter_value', `${id}: ${filterValueHint(type)}`, id);
    }
  }

  private addFilter(op: OpOf<'add_filter'>): string {
    const id = this.freshId('f', op.id);
    if (op.default !== undefined && op.default !== null) this.checkFilterValue(op.type, op.default, id);
    const raw = {
      id,
      type: op.type,
      label: op.label,
      column: op.column,
      ...(op.targets ? { targets: op.targets } : {}),
      ...(op.default !== undefined && op.default !== null ? { default: op.default } : {}),
      ...(op.options ? { options: op.options } : {}),
      placement: op.placement ?? 'top',
    };
    const parsed = Filter.safeParse(raw);
    if (!parsed.success) throw this.fail('invalid_filter', zodMessages(parsed.error, `${id}: `).join('; '), id);
    this.s.filters.push(parsed.data);
    this.touch(id);
    this.record('filter', id);
    this.say(`Added ${op.type} filter ${id} "${op.label}" on ${op.column}`);
    return id;
  }

  private updateFilter(op: OpOf<'update_filter'>): void {
    const filter = this.filter(op.id);
    const next: Record<string, unknown> = { ...filter };
    const changed: string[] = [];
    for (const key of ['type', 'label', 'column', 'targets', 'default', 'options', 'placement'] as const) {
      if (!(key in op) || op[key] === undefined) continue;
      if (op[key] === null) delete next[key];
      else next[key] = op[key];
      changed.push(key);
    }
    if (!changed.length) throw this.fail('empty_op', `update_filter ${filter.id}: give at least one field to change`, filter.id);
    if (next.default !== undefined) this.checkFilterValue(next.type as z.infer<typeof FilterType>, next.default, filter.id);
    const parsed = Filter.safeParse(next);
    if (!parsed.success) throw this.fail('invalid_filter', zodMessages(parsed.error, `${filter.id}: `).join('; '), filter.id);
    this.s.filters = this.s.filters.map((f) => (f.id === filter.id ? parsed.data : f));
    this.touch(filter.id);
    this.say(`Updated filter ${filter.id}: ${changed.join(', ')}`);
  }

  private deleteFilter(id: string): void {
    const filter = this.filter(id);
    this.s.filters = this.s.filters.filter((f) => f.id !== id);
    const controls = this.s.widgets.filter((w) => w.type === 'filter' && (w.props as { filter_id?: string }).filter_id === id);
    this.s.widgets = this.s.widgets.filter((w) => !controls.includes(w));
    for (const w of this.s.widgets) {
      if (w.ignore_filters?.includes(id)) {
        w.ignore_filters = w.ignore_filters.filter((x) => x !== id);
        if (!w.ignore_filters.length) delete w.ignore_filters;
      }
    }
    this.touch('dashboard');
    this.say(`Deleted filter ${id} "${filter.label}"${controls.length ? ` and its control ${controls.map((c) => c.id).join(', ')}` : ''}`);
  }

  // --- data ops ---------------------------------------------------------------------------------

  private work(ref: DatasetRef, needRows: boolean): WorkingData {
    let work = this.data.get(ref.id);
    if (!work) {
      let rows: Row[] | null = null;
      if (needRows) {
        const loaded = this.options.datasets?.[ref.id];
        if (!loaded && ref.version > 0 && ref.row_count > 0) {
          throw this.fail('rows_not_loaded', `The current rows of ${ref.id} were not loaded; the server must pass them in options.datasets (see datasetsNeeded)`, ref.id);
        }
        rows = loaded ? [...loaded.rows] : [];
      }
      work = { ref, rows, dirty: false, before: clone(ref.schema), bytes: 0 };
      this.data.set(ref.id, work);
    } else if (needRows && work.rows === null) {
      const loaded = this.options.datasets?.[ref.id];
      if (!loaded && ref.row_count > 0) throw this.fail('rows_not_loaded', `The current rows of ${ref.id} were not loaded; the server must pass them in options.datasets`, ref.id);
      work.rows = loaded ? [...loaded.rows] : [];
    }
    return work;
  }

  /** Marks a dataset changed in this batch: one new version per batch, however many ops touch it. */
  private bump(work: WorkingData): void {
    if (!work.dirty) {
      work.ref.version += 1;
      work.dirty = true;
    }
  }

  private putDataset(op: OpOf<'put_dataset'>): string {
    let ref = op.dataset ? this.s.datasets.find((d) => d.id === op.dataset) : undefined;
    const isNew = !ref;
    const id = ref ? ref.id : this.freshId('d', op.dataset);
    if (ref && op.access && op.access !== ref.access) {
      throw this.fail('use_set_dataset_access', `${id} is ${ref.access}; change that with set_dataset_access, which also drops stored rows when going per_viewer`, id);
    }
    const access = op.access ?? ref?.access ?? 'shared';
    const label = id;
    if (access === 'per_viewer' && op.rows !== undefined) {
      throw this.fail(
        'per_viewer_rows',
        `${id} is per_viewer: its rows are fetched for each viewer from its source and never stored, not even the creator's. Send schema and source only, or set_dataset_access to "shared" first.`,
        id,
      );
    }
    const source = op.source ?? ref?.source;
    if (access === 'per_viewer' && !source) {
      throw this.fail('missing_source', `${id}: a per_viewer dataset needs a source ({"host_id", "dataset", "params"}) to fetch each viewer's rows from`, id);
    }
    if (op.rows === undefined && !op.schema && isNew) {
      throw this.fail('missing_data', `${id}: give rows (the schema is read from them), or a schema for data that arrives later`, id);
    }
    let schema: Column[] | undefined = op.schema;
    let rows: Row[] | null = null;
    let bytes = 0;
    if (op.rows !== undefined) {
      // Without a schema, read one from the rows, keeping labels and formats of columns that still match.
      const prepared = prepareDataset({ schema, rows: op.rows }, { limits: this.options.limits, label });
      if (!prepared.ok || !prepared.dataset) throw this.fail('invalid_rows', prepared.errors.join('; '), id);
      schema = op.schema ?? mergeColumnMeta(ref?.schema, prepared.dataset.schema);
      rows = prepared.dataset.rows;
      bytes = prepared.dataset.bytes;
    }
    if (!ref) {
      ref = {
        id,
        name: op.name ?? id,
        version: 0,
        schema: schema!,
        access,
        row_count: 0,
      };
      this.s.datasets.push(ref);
      this.record('dataset', id);
    }
    const work = this.work(ref, false);
    if (isNew) work.before = undefined;
    const metadataOnly = !isNew && op.rows === undefined && !op.schema;
    if (!metadataOnly) this.bump(work);
    const removed = schema ? removedColumns(ref.schema, schema) : [];
    if (schema) ref.schema = schema;
    if (op.name) ref.name = op.name;
    ref.access = access;
    if (source) ref.source = source;
    if (op.key) ref.key = op.key;
    if (rows) {
      work.rows = rows;
      work.bytes = bytes;
      ref.row_count = rows.length;
    } else if (access === 'per_viewer') {
      work.rows = [];
      ref.row_count = 0;
    } else if (op.schema && !isNew) {
      // A new schema without rows: the old rows may not fit it, so the dataset waits for a push.
      work.rows = [];
      ref.row_count = 0;
    }
    if (!metadataOnly || op.as_of) ref.as_of = op.as_of ?? this.now.toISOString();
    this.touchData(id);
    if (metadataOnly) {
      this.say(`Updated dataset ${id} "${ref.name}"`);
      return id;
    }
    const what = rows ? `${rows.length} row${rows.length === 1 ? '' : 's'}` : 'schema only';
    this.say(`${isNew ? 'Added' : 'Refreshed'} dataset ${id} "${ref.name}" (v${ref.version}, ${what}${removed.length ? `; dropped columns ${removed.join(', ')}` : ''})`);
    return id;
  }

  private rowsDataset(id: string, opName: string): { ref: DatasetRef; work: WorkingData } {
    const ref = this.dataset(id);
    if (ref.access === 'per_viewer') {
      throw this.fail('per_viewer_rows', `${id} is per_viewer: its rows are fetched for each viewer and never stored, so ${opName} cannot change them`, id);
    }
    return { ref, work: this.work(ref, true) };
  }

  private appendRows(op: OpOf<'append_rows'>): void {
    const { ref, work } = this.rowsDataset(op.dataset, 'append_rows');
    const prepared = prepareDataset({ schema: ref.schema, rows: op.rows }, { limits: this.options.limits, label: ref.id });
    if (!prepared.ok || !prepared.dataset) throw this.fail('invalid_rows', prepared.errors.join('; '), ref.id);
    const rows = [...(work.rows ?? []), ...prepared.dataset.rows];
    this.finishRows(ref, work, rows, op.as_of);
    this.say(`Appended ${prepared.dataset.rows.length} row${prepared.dataset.rows.length === 1 ? '' : 's'} to ${ref.id} (v${ref.version}, ${rows.length} rows)`);
  }

  private patchRows(op: OpOf<'patch_rows'>): void {
    const { ref, work } = this.rowsDataset(op.dataset, 'patch_rows');
    const key = op.key ?? ref.key;
    const columns = ref.schema.map((c) => c.key);
    if (!key) throw this.fail('missing_key', `${ref.id}: patch_rows needs "key", the column that identifies rows (or set the dataset's key with put_dataset)`, ref.id);
    const keyCol = ref.schema.find((c) => c.key === key);
    if (!keyCol) throw this.fail('unknown_column', `${ref.id}: key "${key}" is not a column${didYouMean(key, columns)}`, ref.id);
    const rows = [...(work.rows ?? [])];
    const index = new Map<string, number>();
    rows.forEach((r, i) => index.set(String(r[key]), i));
    let changed = 0;
    let added = 0;
    for (const [i, patch] of op.rows.entries()) {
      if (patch[key] === undefined || patch[key] === null) {
        throw this.fail('missing_key', `${ref.id}: rows[${i}] has no "${key}"; each patch names the row it changes by its key`, ref.id);
      }
      for (const field of Object.keys(patch)) {
        if (!columns.includes(field)) throw this.fail('unknown_column', `${ref.id}: rows[${i}].${field} is not a column${didYouMean(field, columns)}`, ref.id);
      }
      const at = index.get(String(patch[key]));
      const base = at === undefined ? Object.fromEntries(columns.map((c) => [c, null])) : rows[at]!;
      if (at === undefined && !op.upsert) {
        throw this.fail('row_not_found', `${ref.id}: no row with ${key} = ${JSON.stringify(patch[key])}; pass "upsert": true to add it`, ref.id);
      }
      const prepared = prepareDataset({ schema: ref.schema, rows: [{ ...base, ...patch }] }, { limits: this.options.limits, label: `${ref.id} rows[${i}]` });
      if (!prepared.ok || !prepared.dataset) throw this.fail('invalid_rows', prepared.errors.join('; '), ref.id);
      const merged = prepared.dataset.rows[0]!;
      if (at === undefined) {
        index.set(String(patch[key]), rows.length);
        rows.push(merged);
        added += 1;
      } else {
        rows[at] = merged;
        changed += 1;
      }
    }
    this.finishRows(ref, work, rows, op.as_of);
    this.say(`Patched ${ref.id} by ${key}: ${changed} changed${added ? `, ${added} added` : ''} (v${ref.version})`);
  }

  private finishRows(ref: DatasetRef, work: WorkingData, rows: Row[], asOf: string | undefined): void {
    const limits = { maxRows: 100_000, ...this.options.limits };
    if (rows.length > limits.maxRows) {
      throw this.fail('too_many_rows', `${ref.id}: ${rows.length} rows is over the limit of ${limits.maxRows}; aggregate before sending`, ref.id);
    }
    const sized = prepareDataset({ schema: ref.schema, rows }, { limits: this.options.limits, label: ref.id });
    if (!sized.ok || !sized.dataset) throw this.fail('invalid_rows', sized.errors.join('; '), ref.id);
    this.bump(work);
    work.rows = sized.dataset.rows;
    work.bytes = sized.dataset.bytes;
    ref.row_count = rows.length;
    ref.as_of = asOf ?? this.now.toISOString();
    this.touchData(ref.id);
  }

  private deleteDataset(id: string): void {
    const ref = this.dataset(id);
    const users = this.s.widgets.filter((w) => w.query?.dataset === id).map((w) => w.id);
    if (users.length) {
      throw this.fail('dataset_in_use', `${id} is used by ${users.join(', ')}; delete those widgets or point their queries at another dataset first (earlier in the same batch)`, id);
    }
    const targeting = this.s.filters.filter((f) => f.targets?.some((t) => t.dataset === id));
    for (const f of targeting) {
      f.targets = f.targets!.filter((t) => t.dataset !== id);
      if (!f.targets.length) delete f.targets;
      this.touch(f.id);
    }
    this.s.datasets = this.s.datasets.filter((d) => d.id !== id);
    this.data.delete(id);
    this.deletes.push(id);
    this.touch('dashboard');
    this.say(`Deleted dataset ${id} "${ref.name}"`);
  }

  private setAccess(op: OpOf<'set_dataset_access'>): void {
    const ref = this.dataset(op.dataset);
    if (ref.access === op.access) throw this.fail('empty_op', `${ref.id} is already ${op.access}`, ref.id);
    if (op.access === 'per_viewer' && (!ref.source || !isHostDataSource(ref.source))) {
      throw this.fail('missing_source', `${ref.id}: set a host app source first (set_data_source, earlier in the batch); a per_viewer dataset is fetched for each viewer from it`, ref.id);
    }
    const work = this.work(ref, false);
    this.bump(work);
    ref.access = op.access;
    ref.row_count = 0;
    work.rows = [];
    this.accessChanges.push({ dataset: ref.id, access: op.access, drop_stored_rows: op.access === 'per_viewer' });
    this.touchData(ref.id);
    this.say(
      op.access === 'per_viewer'
        ? `Made ${ref.id} per_viewer: stored rows are dropped from every retained version; each viewer's rows are fetched from ${describeDataSource(ref.source!)}`
        : `Made ${ref.id} shared: push rows with put_dataset (or refresh) to fill it`,
    );
  }

  // --- suggestions ------------------------------------------------------------------------------

  private decide(id: string, decision: 'accept' | 'reject'): void {
    const suggestion = this.s.suggestions.find((x) => x.id === id);
    if (!suggestion) {
      throw this.notFound('suggestion', id, this.s.suggestions.map((x) => x.id), 'read_dashboard lists pending suggestions.');
    }
    this.s.suggestions = this.s.suggestions.filter((x) => x.id !== id);
    this.touch('dashboard');
    if (decision === 'reject') {
      this.say(`Rejected suggestion ${id} by ${suggestion.author.name}`);
      return;
    }
    const { ops, errors } = parseOps(suggestion.ops);
    if (errors.length) throw this.fail('suggestion_invalid', `Suggestion ${id} no longer reads as valid ops (${errors[0]!.message}); reject it`);
    const outer = this.index;
    for (const op of ops) {
      try {
        this.apply(op, outer);
        this.fixedOps.pop();
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        throw this.fail('suggestion_conflict', `Suggestion ${id} no longer applies: ${message}. Reject it, or ask for a fresh one.`);
      }
    }
    this.index = outer;
    this.say(`Accepted suggestion ${id} by ${suggestion.author.name}`);
  }
}

function describeWidget(w: Pick<Widget, 'id' | 'type' | 'title'>): string {
  return `${w.type} ${w.id}${w.title ? ` "${w.title}"` : ''}`;
}

/** Keeps a column's label, format, unit and currency when a refresh re-reads the schema. */
function mergeColumnMeta(before: Column[] | undefined, after: Column[]): Column[] {
  if (!before) return after;
  const old = new Map(before.map((c) => [c.key, c]));
  return after.map((c) => {
    const prev = old.get(c.key);
    if (!prev) return c;
    // Integers that now hold fractions widen to number; otherwise a changed type is the new truth.
    const sameKind = prev.type === c.type || (prev.type === 'number' && c.type === 'integer');
    return sameKind ? { ...prev, type: prev.type === 'number' ? 'number' : c.type } : c;
  });
}

/**
 * The props that still fit when a widget changes type: same-named props, plus
 * the roles they play: the category (x_key, label_key, stage_key), the
 * measures (y_keys, value_key, bar_keys, kpi_row items) and the series.
 */
export function carryProps(props: Record<string, unknown>, to: WidgetType): Record<string, unknown> {
  const shape = (WIDGET_PROPS[to] as unknown as { shape: Record<string, unknown> }).shape;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(props)) if (k in shape) out[k] = v;

  const category = (props.x_key ?? props.label_key ?? props.stage_key) as string | undefined;
  const items = Array.isArray(props.items) ? (props.items as Array<{ value_key?: string }>).map((i) => i.value_key).filter((v): v is string => !!v) : undefined;
  const values = (props.y_keys ?? props.bar_keys ?? (props.value_key ? [props.value_key] : undefined) ?? items) as string[] | undefined;

  const fill = (key: string, value: unknown) => {
    if (key in shape && out[key] === undefined && value !== undefined) out[key] = value;
  };
  fill('x_key', category);
  fill('label_key', category);
  fill('stage_key', category);
  fill('y_keys', values);
  fill('bar_keys', values);
  fill('value_key', values?.[0]);
  fill('series_key', props.series_key);
  if ('items' in shape && out.items === undefined && values?.length) {
    out.items = values.slice(0, 8).map((v) => ({ label: v, value_key: v }));
  }
  if (to === 'combo' && out.line_keys === undefined && values && values.length > 1) {
    out.bar_keys = values.slice(0, 1);
    out.line_keys = values.slice(1);
  }
  return out;
}

export type { OpAuthor };
