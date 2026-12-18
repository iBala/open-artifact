/**
 * Grid sizes, reading order and the v1 renderer set. Plain TypeScript with no
 * Zod, so the engine entry (and the viewer) can use it.
 */

import type { DashboardStructure } from './structure.js';
import type { Widget, WidgetType } from './widgets.js';

/** Columns in the desktop grid. */
export const GRID_COLUMNS = 12;
/** Columns in the optional small-screen layout. */
export const MOBILE_COLUMNS = 4;

/**
 * Widget types with a v1 renderer: the catalogue's "core" tier. The model
 * accepts the v1.1 types too; renderers show those as "not supported yet".
 */
export const CORE_WIDGET_TYPES: readonly WidgetType[] = [
  'kpi',
  'kpi_row',
  'bar',
  'line',
  'area',
  'donut',
  'table',
  'text',
  'callout',
  'heading',
  'divider',
  'embed',
  'filter',
];

const CORE = new Set<string>(CORE_WIDGET_TYPES);

export function isCoreWidgetType(type: string): type is WidgetType {
  return CORE.has(type);
}

/**
 * Widgets in reading order: by section (unsectioned first, then sections in
 * order), then top to bottom, then left to right. Small screens stack in this
 * order when there is no mobile layout.
 */
export function readingOrder(structure: Pick<DashboardStructure, 'sections' | 'widgets'>): Widget[] {
  const sectionIndex = new Map(structure.sections.map((s, i) => [s.id, i + 1]));
  return [...structure.widgets].sort((a, b) => {
    const sa = a.section_id ? (sectionIndex.get(a.section_id) ?? 0) : 0;
    const sb = b.section_id ? (sectionIndex.get(b.section_id) ?? 0) : 0;
    return sa - sb || a.layout.y - b.layout.y || a.layout.x - b.layout.x || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  });
}
