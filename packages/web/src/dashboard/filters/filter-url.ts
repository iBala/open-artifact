/**
 * Filter values in the address, so a filtered view can be shared as a link
 * and survives a reload. One parameter per filter, named after its id with
 * the colon swapped for a dot ("f:region" → "f.region"):
 *
 *   select        f.region=North
 *   multi_select  f.region=North&f.region=South
 *   search        f.q=acme
 *   date_range    f.when=last_30_days    or  f.when=2026-01-01..2026-03-31  (either end may be empty)
 *   number_range  f.value=100..5000      (either end may be empty)
 *
 * An empty parameter ("f.region=") means "no filter", even where the filter
 * has a default. A missing parameter means "the default".
 */

import type { DateRangeValue, FilterType, FilterValue, FilterValues, NumberRangeValue } from '@open-artifact/dashboard';

const DATE_PRESETS = new Set([
  'today',
  'last_7_days',
  'last_30_days',
  'last_90_days',
  'this_month',
  'last_month',
  'this_quarter',
  'last_quarter',
  'this_year',
  'last_year',
  'year_to_date',
]);

export interface UrlFilter {
  id: string;
  type: FilterType;
}

export const paramName = (filterId: string) => filterId.replace(/^f:/, 'f.');

const ISO = /^\d{4}-\d{2}-\d{2}$/;

function decodeOne(type: FilterType, raw: string[]): FilterValue | null | undefined {
  if (raw.length === 0) return undefined;
  if (raw.length === 1 && raw[0] === '') return null;
  const first = raw[0]!;
  switch (type) {
    case 'select':
      return first;
    case 'multi_select':
      return raw.filter((v) => v !== '');
    case 'search':
      return first;
    case 'date_range': {
      if (DATE_PRESETS.has(first)) return { preset: first } as DateRangeValue;
      const [from, to] = first.split('..');
      const value: { from?: string; to?: string } = {};
      if (from && ISO.test(from)) value.from = from;
      if (to && ISO.test(to)) value.to = to;
      return value.from || value.to ? value : undefined;
    }
    case 'number_range': {
      const [min, max] = first.split('..');
      const value: NumberRangeValue = {};
      if (min !== undefined && min !== '' && Number.isFinite(Number(min))) value.min = Number(min);
      if (max !== undefined && max !== '' && Number.isFinite(Number(max))) value.max = Number(max);
      return value.min !== undefined || value.max !== undefined ? value : undefined;
    }
  }
}

/** The filter values an address carries. Filters it does not mention are left out (their defaults apply). */
export function readFilterParams(search: string | URLSearchParams, filters: UrlFilter[]): FilterValues {
  const params = typeof search === 'string' ? new URLSearchParams(search) : search;
  const out: FilterValues = {};
  for (const filter of filters) {
    const value = decodeOne(filter.type, params.getAll(paramName(filter.id)));
    if (value !== undefined) out[filter.id] = value;
  }
  return out;
}

function encodeOne(type: FilterType, value: FilterValue | null): string[] {
  if (value === null || value === undefined) return [''];
  switch (type) {
    case 'select':
    case 'search':
      return [String(value)];
    case 'multi_select': {
      const list = (Array.isArray(value) ? value : [value]).map((v) => String(v));
      return list.length ? list : [''];
    }
    case 'date_range': {
      const v = value as { preset?: string; from?: string; to?: string };
      if (v.preset) return [v.preset];
      return [`${v.from ?? ''}..${v.to ?? ''}`];
    }
    case 'number_range': {
      const v = value as NumberRangeValue;
      return [`${v.min ?? ''}..${v.max ?? ''}`];
    }
  }
}

/**
 * The address's parameters with these filter values written in. Values that
 * are undefined (the default) are removed; parameters that are not filters
 * are kept as they were.
 */
export function writeFilterParams(search: string | URLSearchParams, filters: UrlFilter[], values: FilterValues): URLSearchParams {
  const params = new URLSearchParams(typeof search === 'string' ? search : search.toString());
  for (const filter of filters) {
    const name = paramName(filter.id);
    params.delete(name);
    if (!Object.prototype.hasOwnProperty.call(values, filter.id)) continue;
    const value = values[filter.id];
    if (value === undefined) continue;
    for (const part of encodeOne(filter.type, value)) params.append(name, part);
  }
  return params;
}
