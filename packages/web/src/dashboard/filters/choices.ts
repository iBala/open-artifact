/** The choices a select filter offers: its fixed options, else the distinct values in the data. */

import { filterColumnFor, filterOptions, type DataMap } from '@open-artifact/dashboard/engine';
import type { DatasetRef, Scalar, StoredFilter } from '@open-artifact/dashboard';

export function choicesFor(filter: StoredFilter, datasets: DatasetRef[], data: DataMap, max = 500): Scalar[] {
  if (filter.options?.length) return filter.options;
  const seen = new Map<string, Scalar>();
  for (const ref of datasets) {
    const column = filterColumnFor(filter, ref);
    const rows = data[ref.id];
    if (!column || !rows) continue;
    for (const v of filterOptions(rows, column, max)) {
      const k = `${typeof v}:${String(v)}`;
      if (!seen.has(k)) seen.set(k, v);
      if (seen.size >= max) break;
    }
  }
  return [...seen.values()].sort((a, b) => (typeof a === 'number' && typeof b === 'number' ? a - b : String(a).localeCompare(String(b))));
}
