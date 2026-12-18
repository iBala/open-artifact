/**
 * headline_summary: one line built from a template, never by a model. It is
 * made of the KPI widgets' current values and changes, in reading order, e.g.
 * "Open POs 128 (+12%), Value ₹4.2 Cr". A dashboard with no KPIs falls back
 * to its description, then its title.
 */

import { computeWidget, type ComputeOptions, type DataMap, type WidgetValue } from './compute.js';
import { readingOrder, type DashboardStructure } from './structure.js';
import type { Widget } from './widgets.js';

export interface HeadlineOptions extends ComputeOptions {
  /** The most figures in the line. Default 4. */
  maxItems?: number;
}

function kpiTitle(widget: Widget): string {
  return widget.title?.trim() || String((widget.props as { value_key?: string }).value_key ?? widget.id);
}

/** The headline from values already computed (e.g. by the renderer), by widget id. */
export function headlineFromValues(structure: DashboardStructure, values: Map<string, WidgetValue>, maxItems = 4): string {
  const parts: string[] = [];
  for (const widget of readingOrder(structure)) {
    if (parts.length >= maxItems) break;
    const value = values.get(widget.id);
    if (!value) continue;
    if (value.kind === 'kpi' && value.value !== null) {
      parts.push(`${kpiTitle(widget)} ${value.text}${value.change_text ? ` (${value.change_text})` : ''}`);
    } else if (value.kind === 'kpi_row') {
      for (const item of value.items) {
        if (parts.length >= maxItems) break;
        if (item.value === null) continue;
        parts.push(`${item.label} ${item.text}${item.change !== null && item.change_text ? ` (${item.change_text})` : ''}`);
      }
    }
  }
  if (parts.length) return parts.join(', ');
  const description = structure.meta.description.trim();
  if (description) {
    const first = description.split(/\n\s*\n/)[0]!.replace(/\s+/g, ' ').trim();
    return first.length > 280 ? `${first.slice(0, 279)}…` : first;
  }
  return structure.title;
}

/** Computes the KPI widgets for the given rows and filters, then builds the headline. */
export function headlineSummary(structure: DashboardStructure, data: DataMap, options: HeadlineOptions = {}): string {
  const values = new Map<string, WidgetValue>();
  for (const widget of structure.widgets) {
    if (widget.type !== 'kpi' && widget.type !== 'kpi_row') continue;
    values.set(widget.id, computeWidget(widget, structure.datasets, structure.filters, data, options));
  }
  return headlineFromValues(structure, values, options.maxItems ?? 4);
}
