/**
 * What each widget currently shows, given the datasets' rows and the filters.
 * The browser uses this to render; read_dashboard and headline_summary use it
 * on the server so an agent can check its work without downloading rows.
 */

import { conditionsForDataset, type FilterLike } from './filters.js';
import { formatChange, formatFor, formatValue } from './format.js';
import { QueryError, runQuery, type QueryResult } from './query.js';
import type { Column, Format, FilterValues, Row } from './schema.js';
import type { DatasetAccess } from './schema.js';
import type { Widget, WidgetType } from './widgets.js';

/** Rows for each dataset, as loaded for the current viewer. Missing: not loaded. */
export type DataMap = Record<string, Row[] | undefined>;

export interface DatasetRefLike {
  id: string;
  name?: string;
  schema: Column[];
  access?: DatasetAccess;
  version?: number;
}

export interface ComputeOptions {
  /** What the viewer has chosen in each filter. Missing: the filter's default. */
  filterValues?: FilterValues;
  now?: Date;
  maxGroups?: number;
  /** The server passes 50 ms. */
  budgetMs?: number;
  clock?: () => number;
}

export interface KpiValue {
  kind: 'kpi';
  value: number | null;
  /** The value compared against, when worked out from the rows. */
  previous: number | null;
  /** Absolute change (value − previous), or the change field's value. */
  change: number | null;
  /** Relative change as a fraction (0.12 = +12%), when it can be worked out. */
  change_pct: number | null;
  trend: 'up' | 'down' | 'flat' | null;
  /** Whether the change is good news, given positive_is. */
  good: boolean | null;
  sparkline: Array<number | null>;
  text: string;
  change_text: string | null;
}

export interface KpiRowItemValue {
  label: string;
  value: number | null;
  change: number | null;
  text: string;
  change_text: string | null;
  good: boolean | null;
}

export type WidgetValue =
  | { kind: 'static' }
  | { kind: 'error'; code: string; message: string }
  | { kind: 'no_data'; message: string }
  | KpiValue
  | { kind: 'kpi_row'; items: KpiRowItemValue[] }
  | { kind: 'progress'; value: number | null; target: number | null; ratio: number | null; text: string }
  | { kind: 'rows'; columns: Column[]; rows: Row[]; row_count: number; truncated: boolean };

export function widgetLabel(widget: Pick<Widget, 'id' | 'type'>): string {
  return `${widget.id} (${widget.type})`;
}

const num = (v: unknown): number | null => {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v))) return Number(v);
  return null;
};

/** Runs a widget's query for the current filters. Throws QueryError. */
export function runWidgetQuery(
  widget: Widget,
  datasets: DatasetRefLike[],
  filters: FilterLike[],
  data: DataMap,
  options: ComputeOptions = {},
): QueryResult | null {
  if (!widget.query) return null;
  const ref = datasets.find((d) => d.id === widget.query!.dataset);
  const label = widgetLabel(widget);
  if (!ref) throw new QueryError('invalid_query', `dataset ${widget.query.dataset} is not in this dashboard`, label);
  const rows = data[ref.id];
  if (!rows) return null;
  const conditions = conditionsForDataset(filters, options.filterValues, ref, { ignore: widget.ignore_filters, now: options.now });
  return runQuery(widget.query, { schema: ref.schema, rows }, {
    conditions,
    label,
    maxGroups: options.maxGroups,
    budgetMs: options.budgetMs,
    clock: options.clock,
  });
}

function kpiValue(widget: Widget, result: QueryResult): KpiValue {
  const p = widget.props as {
    value_key: string;
    change_key?: string;
    compare?: 'previous_row' | 'first_row' | 'none';
    change_format?: 'percent' | 'absolute';
    positive_is?: 'up' | 'down';
  };
  const column = result.columns.find((c) => c.key === p.value_key);
  const format = formatFor(column, widget.style?.number_format) ?? { style: 'number', compact: true };
  const kpiFormat: Format = format.style === 'number' || format.style === 'currency' ? { compact: true, ...format } : format;
  const rows = result.rows;
  const last = rows[rows.length - 1];
  const value = last ? num(last[p.value_key]) : null;
  let previous: number | null = null;
  let change: number | null = null;
  let change_pct: number | null = null;
  const changeFormat = p.change_format ?? 'percent';
  if (p.change_key && last) {
    const given = num(last[p.change_key]);
    if (changeFormat === 'percent') change_pct = given;
    else change = given;
  } else if (rows.length >= 2 && (p.compare ?? 'previous_row') !== 'none') {
    const base = p.compare === 'first_row' ? rows[0] : rows[rows.length - 2];
    previous = base ? num(base[p.value_key]) : null;
    if (value !== null && previous !== null) {
      change = value - previous;
      change_pct = previous !== 0 ? change / Math.abs(previous) : null;
    }
  }
  const direction = change_pct ?? change;
  const trend = direction === null ? null : direction > 0 ? 'up' : direction < 0 ? 'down' : 'flat';
  const good = trend === null || trend === 'flat' ? null : (trend === 'up') === ((p.positive_is ?? 'up') === 'up');
  const change_text =
    changeFormat === 'percent' ? formatChange(change_pct, 'percent') : formatChange(change, 'absolute', kpiFormat);
  return {
    kind: 'kpi',
    value,
    previous,
    change,
    change_pct,
    trend,
    good,
    sparkline: rows.length >= 2 ? rows.map((r) => num(r[p.value_key])) : [],
    text: formatValue(value, kpiFormat),
    change_text,
  };
}

function kpiRowValue(widget: Widget, result: QueryResult): WidgetValue {
  const items = (widget.props.items ?? []) as Array<{ label: string; value_key: string; change_key?: string; format?: Format; positive_is?: 'up' | 'down' }>;
  const row = result.rows[result.rows.length - 1];
  return {
    kind: 'kpi_row',
    items: items.map((item) => {
      const column = result.columns.find((c) => c.key === item.value_key);
      const base = formatFor(column, item.format ?? widget.style?.number_format) ?? { style: 'number' };
      const format: Format = base.style === 'number' || base.style === 'currency' ? { compact: true, ...base } : base;
      const value = row ? num(row[item.value_key]) : null;
      const change = row && item.change_key ? num(row[item.change_key]) : null;
      const good = change === null || change === 0 ? null : (change > 0) === ((item.positive_is ?? 'up') === 'up');
      return { label: item.label, value, change, text: formatValue(value, format), change_text: formatChange(change, 'percent'), good };
    }),
  };
}

function progressValue(widget: Widget, result: QueryResult): WidgetValue {
  const p = widget.props as { value_key: string; target?: number; target_key?: string; max?: number; max_key?: string };
  const row = result.rows[result.rows.length - 1];
  const value = row ? num(row[p.value_key]) : null;
  const targetKey = p.target_key ?? p.max_key;
  const target = (targetKey && row ? num(row[targetKey]) : null) ?? p.target ?? p.max ?? null;
  const column = result.columns.find((c) => c.key === p.value_key);
  return {
    kind: 'progress',
    value,
    target,
    ratio: value !== null && target ? value / target : null,
    text: formatValue(value, formatFor(column, widget.style?.number_format)),
  };
}

const ROWS_KINDS: ReadonlySet<WidgetType> = new Set(['bar', 'line', 'area', 'donut', 'table', 'combo', 'scatter', 'funnel', 'heatmap', 'pivot']);

/** What a widget shows now. Never throws: problems come back as { kind: 'error' }. */
export function computeWidget(
  widget: Widget,
  datasets: DatasetRefLike[],
  filters: FilterLike[],
  data: DataMap,
  options: ComputeOptions = {},
): WidgetValue {
  if (!widget.query) {
    if (widget.type === 'kpi' || ROWS_KINDS.has(widget.type) || widget.type === 'kpi_row' || widget.type === 'progress' || widget.type === 'gauge') {
      return { kind: 'error', code: 'no_query', message: `${widgetLabel(widget)}: this widget shows data and needs a query` };
    }
    return { kind: 'static' };
  }
  let result: QueryResult | null;
  try {
    result = runWidgetQuery(widget, datasets, filters, data, options);
  } catch (error) {
    if (error instanceof QueryError) return { kind: 'error', code: error.code, message: error.message };
    return { kind: 'error', code: 'failed', message: `${widgetLabel(widget)}: ${error instanceof Error ? error.message : String(error)}` };
  }
  if (!result) {
    const ref = datasets.find((d) => d.id === widget.query!.dataset);
    const message =
      ref?.access === 'per_viewer'
        ? `${ref.id} is fetched per viewer; refresh to load your rows`
        : `${widget.query.dataset} has no rows loaded yet`;
    return { kind: 'no_data', message };
  }
  switch (widget.type) {
    case 'kpi':
      return kpiValue(widget, result);
    case 'kpi_row':
      return kpiRowValue(widget, result);
    case 'progress':
    case 'gauge':
      return progressValue(widget, result);
    default:
      return { kind: 'rows', columns: result.columns, rows: result.rows, row_count: result.total, truncated: result.truncated };
  }
}
