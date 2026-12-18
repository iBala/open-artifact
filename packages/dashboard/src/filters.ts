/**
 * How dashboard filters narrow datasets. A filter names a column; it applies
 * to every dataset that has a column with that key, or, when it lists
 * targets, to exactly those datasets and columns. A widget can opt out of a
 * filter with ignore_filters.
 */

import type { Column, Condition, DatePreset, FilterValue, FilterValues, FilterTarget, FilterType, Scalar } from './schema.js';

/** The filter fields this module reads. */
export interface FilterLike {
  id: string;
  type: FilterType;
  column: string;
  targets?: FilterTarget[];
  default?: unknown;
}

export interface DatasetLike {
  id: string;
  schema: Column[];
}

/** The column a filter narrows in a dataset, or null when it does not apply there. */
export function filterColumnFor(filter: FilterLike, dataset: DatasetLike): string | null {
  if (filter.targets) {
    const target = filter.targets.find((t) => t.dataset === dataset.id);
    return target ? target.column : null;
  }
  return dataset.schema.some((c) => c.key === filter.column) ? filter.column : null;
}

/** The value in force: what the viewer chose, else the filter's default. null: no filter. */
export function effectiveFilterValue(filter: FilterLike, values: FilterValues | undefined): FilterValue | null {
  const chosen = values && Object.prototype.hasOwnProperty.call(values, filter.id) ? values[filter.id] : undefined;
  const value = chosen === undefined ? (filter.default as FilterValue | undefined) : chosen;
  if (value === undefined || value === null) return null;
  if (Array.isArray(value) && value.length === 0) return null;
  if (typeof value === 'string' && filter.type === 'search' && value.trim() === '') return null;
  return value;
}

const pad = (n: number) => String(n).padStart(2, '0');
const ymd = (d: Date) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
const utc = (y: number, m: number, d: number) => new Date(Date.UTC(y, m, d));

/** A preset as inclusive dates, in UTC, relative to now. */
export function resolveDatePreset(preset: DatePreset, now: Date): { from: string; to: string } {
  const y = now.getUTCFullYear();
  const m = now.getUTCMonth();
  const d = now.getUTCDate();
  const today = utc(y, m, d);
  const daysBack = (n: number) => ({ from: ymd(utc(y, m, d - (n - 1))), to: ymd(today) });
  const q = Math.floor(m / 3) * 3;
  switch (preset) {
    case 'today':
      return { from: ymd(today), to: ymd(today) };
    case 'last_7_days':
      return daysBack(7);
    case 'last_30_days':
      return daysBack(30);
    case 'last_90_days':
      return daysBack(90);
    case 'this_month':
      return { from: ymd(utc(y, m, 1)), to: ymd(utc(y, m + 1, 0)) };
    case 'last_month':
      return { from: ymd(utc(y, m - 1, 1)), to: ymd(utc(y, m, 0)) };
    case 'this_quarter':
      return { from: ymd(utc(y, q, 1)), to: ymd(utc(y, q + 3, 0)) };
    case 'last_quarter':
      return { from: ymd(utc(y, q - 3, 1)), to: ymd(utc(y, q, 0)) };
    case 'this_year':
      return { from: `${y}-01-01`, to: `${y}-12-31` };
    case 'last_year':
      return { from: `${y - 1}-01-01`, to: `${y - 1}-12-31` };
    case 'year_to_date':
      return { from: `${y}-01-01`, to: ymd(today) };
  }
}

function nextDay(date: string): string {
  const [y, m, d] = date.slice(0, 10).split('-').map(Number);
  return ymd(utc(y!, m! - 1, d! + 1));
}

/** The conditions one filter value puts on a column. */
export function filterToConditions(type: FilterType, column: string, value: FilterValue, now: Date = new Date()): Condition[] {
  switch (type) {
    case 'select':
      return [{ key: column, op: 'eq', value: value as Scalar }];
    case 'multi_select':
      return [{ key: column, op: 'in', value: (Array.isArray(value) ? value : [value]) as Scalar[] }];
    case 'search':
      return [{ key: column, op: 'contains', value: String(value) }];
    case 'number_range': {
      const v = value as { min?: number; max?: number };
      const out: Condition[] = [];
      if (typeof v.min === 'number') out.push({ key: column, op: 'gte', value: v.min });
      if (typeof v.max === 'number') out.push({ key: column, op: 'lte', value: v.max });
      return out;
    }
    case 'date_range': {
      const v = value as { from?: string; to?: string; preset?: DatePreset };
      const range = v.preset ? resolveDatePreset(v.preset, now) : { from: v.from, to: v.to };
      const out: Condition[] = [];
      if (range.from) out.push({ key: column, op: 'gte', value: range.from.slice(0, 10) });
      // "to" is a whole day: everything before the next midnight.
      if (range.to) out.push({ key: column, op: 'lt', value: nextDay(range.to) });
      return out;
    }
  }
}

/**
 * The conditions a dashboard's filters put on one dataset, for one widget
 * (which may ignore some filters).
 */
export function conditionsForDataset(
  filters: FilterLike[],
  values: FilterValues | undefined,
  dataset: DatasetLike,
  options: { ignore?: string[]; now?: Date } = {},
): Condition[] {
  const out: Condition[] = [];
  for (const filter of filters) {
    if (options.ignore?.includes(filter.id)) continue;
    const column = filterColumnFor(filter, dataset);
    if (!column) continue;
    const value = effectiveFilterValue(filter, values);
    if (value === null) continue;
    out.push(...filterToConditions(filter.type, column, value, options.now));
  }
  return out;
}

/** The distinct values of a column, sorted, for a select filter's choices. */
export function filterOptions(rows: Array<Record<string, unknown>>, column: string, max = 500): Scalar[] {
  const seen = new Set<string>();
  const out: Scalar[] = [];
  for (const row of rows) {
    const v = row[column];
    if (v === null || v === undefined || v === '' || typeof v === 'object') continue;
    const k = `${typeof v}:${String(v)}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(v as Scalar);
    if (out.length >= max) break;
  }
  return out.sort((a, b) => (typeof a === 'number' && typeof b === 'number' ? a - b : String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0));
}
