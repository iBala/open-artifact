/**
 * The compact read agents get from read_dashboard: the outline, each
 * widget's props, the filters, each dataset's schema with its row count and
 * three sample rows, and what each widget currently shows. That last part
 * lets an agent check its own work without downloading any rows.
 */

import { computeWidget, type ComputeOptions, type DataMap, type WidgetValue } from './compute.js';
import { effectiveFilterValue, filterOptions } from './filters.js';
import type { Column, DataSource, FilterValue, Row, Scalar, ThemeOverride } from './schema.js';
import { readingOrder, type DashboardStructure, type Meta, type Settings } from './structure.js';
import type { Widget } from './widgets.js';
import { validateDashboard } from './safety.js';

export interface ReadOptions extends ComputeOptions {
  /** The structure's revision, to pass back as base_revision. */
  revision?: string;
  /** Result rows shown per chart widget. Default 20; tables show 10. */
  maxRows?: number;
  /** Sample rows per dataset. Default 3. */
  sampleRows?: number;
}

/** A widget's current value, trimmed for an agent's context. */
export type ReadValue =
  | Exclude<WidgetValue, { kind: 'rows' }>
  | { kind: 'rows'; fields: string[]; rows: Row[]; row_count: number; shown: number };

export interface ReadWidget {
  id: string;
  type: Widget['type'];
  title?: string;
  description?: string;
  section_id?: string | null;
  layout: Widget['layout'];
  query?: Widget['query'];
  props: Record<string, unknown>;
  style?: Widget['style'];
  ignore_filters?: string[];
  value: ReadValue;
}

export interface ReadFilter {
  id: string;
  type: string;
  label: string;
  column: string;
  targets?: Array<{ dataset: string; column: string }>;
  placement: 'top' | 'grid';
  default?: unknown;
  /** The value the read was computed with. */
  value: FilterValue | null;
  /** The choices of a select filter: its fixed options, or up to 30 values from the data. */
  options?: Scalar[];
}

export interface ReadDataset {
  id: string;
  name: string;
  version: number;
  access: 'shared' | 'per_viewer';
  as_of?: string;
  source?: DataSource;
  key?: string;
  schema: Column[];
  row_count: number;
  sample: Row[];
  note?: string;
}

export interface DashboardRead {
  title: string;
  revision?: string;
  meta: Meta;
  settings: Settings;
  theme: ThemeOverride;
  /** Sections in order, each with its widget ids in reading order. The first entry (section null) is the top level. */
  outline: Array<{ section: { id: string; title: string; kind: 'section' | 'tab' } | null; widgets: string[] }>;
  widgets: ReadWidget[];
  filters: ReadFilter[];
  datasets: ReadDataset[];
  /** Pending suggestions, for a person to accept or reject. */
  suggestions: Array<{ id: string; author: string; created_at: string; summary: string[]; touches: string[] }>;
  /** Widgets that cannot show their data, and why. */
  broken_widgets: Array<{ id: string; message: string }>;
}

function trim(value: WidgetValue, maxRows: number): ReadValue {
  if (value.kind !== 'rows') return value;
  const rows = value.rows.slice(0, maxRows);
  return { kind: 'rows', fields: value.columns.map((c) => c.key), rows, row_count: value.row_count, shown: rows.length };
}

/** Builds the agent read. `data` holds the rows loaded for the caller, by dataset id. */
export function readDashboard(structure: DashboardStructure, data: DataMap, options: ReadOptions = {}): DashboardRead {
  const maxRows = options.maxRows ?? 20;
  const sampleRows = options.sampleRows ?? 3;
  const widgets = readingOrder(structure);

  const outline: DashboardRead['outline'] = [{ section: null, widgets: widgets.filter((w) => !w.section_id).map((w) => w.id) }];
  for (const s of structure.sections) {
    outline.push({ section: { id: s.id, title: s.title, kind: s.kind }, widgets: widgets.filter((w) => w.section_id === s.id).map((w) => w.id) });
  }

  const readWidgets: ReadWidget[] = widgets.map((w) => {
    const value = computeWidget(w, structure.datasets, structure.filters, data, options);
    return { ...w, value: trim(value, w.type === 'table' ? Math.min(10, maxRows) : maxRows) };
  });

  const filters: ReadFilter[] = structure.filters.map((f) => {
    const out: ReadFilter = {
      id: f.id,
      type: f.type,
      label: f.label,
      column: f.column,
      placement: f.placement,
      value: effectiveFilterValue(f, options.filterValues),
      ...(f.targets ? { targets: f.targets } : {}),
      ...(f.default !== undefined ? { default: f.default } : {}),
    };
    if (f.type === 'select' || f.type === 'multi_select') {
      if (f.options) out.options = f.options;
      else {
        const ds = structure.datasets.find((d) => (f.targets ? f.targets[0]!.dataset === d.id : d.schema.some((c) => c.key === f.column)));
        const rows = ds ? data[ds.id] : undefined;
        const column = f.targets?.[0]?.column ?? f.column;
        if (rows) out.options = filterOptions(rows, column, 30);
      }
    }
    return out;
  });

  const datasets: ReadDataset[] = structure.datasets.map((d) => {
    const rows = data[d.id];
    const out: ReadDataset = {
      id: d.id,
      name: d.name,
      version: d.version,
      access: d.access,
      schema: d.schema,
      row_count: rows ? rows.length : d.access === 'per_viewer' ? 0 : d.row_count,
      sample: rows ? rows.slice(0, sampleRows) : [],
      ...(d.as_of ? { as_of: d.as_of } : {}),
      ...(d.source ? { source: d.source } : {}),
      ...(d.key ? { key: d.key } : {}),
    };
    if (d.access === 'per_viewer') out.note = rows ? 'Rows fetched for you from the source; other people see their own.' : 'Rows are fetched per viewer from the source and were not loaded.';
    else if (!rows && d.row_count > 0) out.note = 'Rows were not loaded for this read.';
    return out;
  });

  const broken = new Map<string, string>();
  for (const issue of validateDashboard(structure, { checkMarkdown: false })) {
    if (issue.severity === 'error' && issue.id.startsWith('w:') && !broken.has(issue.id)) broken.set(issue.id, issue.message);
  }
  for (const w of readWidgets) {
    if (w.value.kind === 'error' && !broken.has(w.id)) broken.set(w.id, w.value.message);
  }

  return {
    title: structure.title,
    ...(options.revision ? { revision: options.revision } : {}),
    meta: structure.meta,
    settings: structure.settings,
    theme: structure.theme,
    outline,
    widgets: readWidgets,
    filters,
    datasets,
    suggestions: structure.suggestions.map((s) => ({ id: s.id, author: s.author.name, created_at: s.created_at, summary: s.summary, touches: s.touches })),
    broken_widgets: [...broken].map(([id, message]) => ({ id, message })),
  };
}
