/**
 * A dashboard's structure: what lives in its Y.Doc. Meta, theme, settings,
 * sections, widgets, filters and references to datasets. Never dataset rows:
 * those are immutable blobs the server stores, pointed at by {id, version}.
 */

import { z } from 'zod';
import {
  Column,
  ColumnKey,
  DataSource,
  DatasetAccess,
  DatasetId,
  Filter,
  MobileRect,
  SectionId,
  ThemeOverride,
  WidgetId,
} from './schema.js';
import { Widget } from './widgets.js';

export const STRUCTURE_VERSION = 1;

export const Meta = z.strictObject({
  description: z.string().max(5_000).default(''),
  tags: z.array(z.string().min(1).max(60)).max(30).default([]),
  /** What it measures, e.g. "open_po_value". Used by find_dashboards. */
  metrics: z.array(z.string().min(1).max(80)).max(50).default([]),
  /** What it slices by, e.g. "supplier", "region". */
  dimensions: z.array(z.string().min(1).max(80)).max(50).default([]),
  /** Sensitive dashboards cannot be made public, and webhooks leave quoted text out. */
  sensitive: z.boolean().default(false),
});
export type Meta = z.infer<typeof Meta>;

export const AI_MODES = ['off', 'suggest', 'direct'] as const;

export const RefreshPolicy = z.strictObject({
  /** 'manual': someone pushes data. 'push': a host pushes on its schedule. 'pull': viewers may refresh from the source. */
  mode: z.enum(['manual', 'push', 'pull']).default('manual'),
  /** For pull: how old data may be before a viewer's refresh calls the host again. */
  max_age_seconds: z.number().int().min(0).max(86_400 * 30).optional(),
  /** Whether viewers see a Refresh button. */
  viewer_refresh: z.boolean().default(false),
});

export const Settings = z.strictObject({
  /** Whether viewers may export data (CSV). */
  export_allowed: z.boolean().default(true),
  /** How AI changes arrive: not at all, as suggestions for a person to accept, or directly. */
  ai_mode: z.enum(AI_MODES).default('suggest'),
  refresh_policy: RefreshPolicy.default({ mode: 'manual', viewer_refresh: false }),
});
export type Settings = z.infer<typeof Settings>;

export const Section = z.strictObject({
  id: SectionId,
  title: z.string().min(1).max(200),
  /** Sections stack down the page; consecutive tabs form one tab strip. */
  kind: z.enum(['section', 'tab']).default('section'),
  description: z.string().max(1_000).optional(),
  collapsed: z.boolean().optional(),
});
export type Section = z.infer<typeof Section>;

/**
 * A dataset as the structure knows it: its schema, where its rows are, and
 * how fresh they are. The rows themselves are a blob at {id, version}.
 */
export const DatasetRef = z.strictObject({
  id: DatasetId,
  name: z.string().min(1).max(200),
  /** The version whose rows are current. 0: none yet (per-viewer datasets, or awaiting a push). */
  version: z.number().int().min(0),
  schema: z.array(Column).min(1).max(500),
  access: DatasetAccess.default('shared'),
  source: DataSource.optional(),
  /** The column that identifies a row, for patch_rows. */
  key: ColumnKey.optional(),
  row_count: z.number().int().min(0).default(0),
  /** ISO time the current rows describe. */
  as_of: z.string().max(40).optional(),
});
export type DatasetRef = z.infer<typeof DatasetRef>;

export const OpAuthor = z.strictObject({
  id: z.string().min(1).max(200),
  kind: z.enum(['user', 'ai', 'agent']),
  name: z.string().max(200),
});
export type OpAuthor = z.infer<typeof OpAuthor>;

/**
 * A batch sent in suggest mode: validated, but held for a person to accept or
 * reject as a whole. The ops are the ones the author sent, with every id they
 * create fixed in advance, so accepting creates exactly what was previewed.
 */
export const Suggestion = z.strictObject({
  id: z.string().regex(/^sg:[0-9a-z]{4,32}$/),
  author: OpAuthor,
  created_at: z.string(),
  thread_id: z.string().max(200).nullable().optional(),
  /** The revision it was checked against. */
  base_revision: z.string(),
  ops: z.array(z.unknown()),
  summary: z.array(z.string()),
  /** Widgets, filters, sections and datasets it would change, so the editor can mark them. */
  touches: z.array(z.string()),
});
export type Suggestion = z.infer<typeof Suggestion>;

export const DashboardStructure = z.strictObject({
  schema_version: z.literal(STRUCTURE_VERSION).default(STRUCTURE_VERSION),
  title: z.string().min(1).max(300),
  meta: Meta.default({ description: '', tags: [], metrics: [], dimensions: [], sensitive: false }),
  theme: ThemeOverride.default({}),
  settings: Settings.default({
    export_allowed: true,
    ai_mode: 'suggest',
    refresh_policy: { mode: 'manual', viewer_refresh: false },
  }),
  sections: z.array(Section).max(50).default([]),
  widgets: z.array(Widget).max(200).default([]),
  filters: z.array(Filter).max(30).default([]),
  datasets: z.array(DatasetRef).max(30).default([]),
  /** The small-screen layout on a 4-column grid. Widgets left out stack after the rest, in reading order. */
  mobile_layout: z.record(WidgetId, MobileRect).nullable().default(null),
  suggestions: z.array(Suggestion).max(200).default([]),
});

/** A dashboard's structure, defaults filled in. */
export interface DashboardStructure {
  schema_version: 1;
  title: string;
  meta: Meta;
  theme: ThemeOverride;
  settings: Settings;
  sections: Section[];
  widgets: Widget[];
  filters: z.output<typeof Filter>[];
  datasets: DatasetRef[];
  mobile_layout: Record<string, z.output<typeof MobileRect>> | null;
  suggestions: Suggestion[];
}
export type StoredFilter = z.output<typeof Filter>;

/** Limits on the structure, so one dashboard's Y.Doc stays small (§8: typically under 100 KB). */
export const STRUCTURE_LIMITS = { widgets: 200, filters: 30, sections: 50, datasets: 30, suggestions: 200 } as const;

export function emptyDashboard(title: string): DashboardStructure {
  return DashboardStructure.parse({ title }) as DashboardStructure;
}

/** Parses and fills defaults; throws a ZodError when the input is not a dashboard. */
export function parseStructure(input: unknown): DashboardStructure {
  return DashboardStructure.parse(input) as DashboardStructure;
}

export { readingOrder } from './layout.js';
