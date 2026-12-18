/**
 * Every widget's value for one set of filter values: the work the query
 * Web Worker does, and what the sync fallback does on the main thread.
 * Engine only, so the worker stays small.
 */

import { computeWidget, type DataMap, type DatasetRefLike, type FilterLike, type FilterValues, type WidgetValue } from '@open-artifact/dashboard/engine';
import type { Widget } from '@open-artifact/dashboard';

export interface ComputeRequest {
  widgets: Widget[];
  datasets: DatasetRefLike[];
  filters: FilterLike[];
  values: FilterValues;
  /** ISO time for relative date presets. Default: now. */
  now?: string;
}

export interface ComputeResponse {
  values: Record<string, WidgetValue>;
  /** Time spent computing, in ms. */
  ms: number;
}

export function computeAll(request: ComputeRequest, data: DataMap): ComputeResponse {
  const started = performance.now();
  const now = request.now ? new Date(request.now) : new Date();
  const values: Record<string, WidgetValue> = {};
  for (const widget of request.widgets) {
    values[widget.id] = computeWidget(widget, request.datasets, request.filters, data, { filterValues: request.values, now });
  }
  return { values, ms: performance.now() - started };
}
