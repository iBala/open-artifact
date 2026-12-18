/**
 * The dashboard structure out of the live Y.Doc, for viewing.
 *
 * The package's yDocToStructure parses every entity with Zod, which would put
 * Zod and every widget schema into the viewer's chunk (§8: under 250 KB). The
 * ops pipeline only ever writes parsed, complete structures, so reading the
 * JSON back as it is gives the same answer; the defaults below cover a doc
 * that is still empty. test/dashboard/read-structure.test.ts checks this
 * against yDocToStructure, so the two cannot drift apart unnoticed. The editor
 * chunk, which loads the package anyway, uses the package's own reader for
 * base_revision.
 */

import type * as Y from 'yjs';
import type { DashboardStructure, DatasetRef, Section, StoredFilter, Suggestion, Widget } from '@open-artifact/dashboard';
import { readingOrder } from '@open-artifact/dashboard/engine';

/** The Y.Doc layout (packages/dashboard/src/ydoc.ts YKEYS). */
export const YKEYS = {
  root: 'dashboard',
  widgets: 'widgets',
  sections: 'sections',
  sectionOrder: 'section_order',
  filters: 'filters',
  filterOrder: 'filter_order',
  datasets: 'datasets',
  datasetOrder: 'dataset_order',
  suggestions: 'suggestions',
} as const;

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json => !!value && typeof value === 'object' && !Array.isArray(value);

function toJson(value: unknown): unknown {
  return value && typeof (value as { toJSON?: unknown }).toJSON === 'function' ? (value as { toJSON: () => unknown }).toJSON() : value;
}

function entities(ydoc: Y.Doc, name: string, orderName?: string): Json[] {
  const byId = new Map<string, Json>();
  ydoc.getMap<unknown>(name).forEach((value, id) => {
    const json = toJson(value);
    if (isObject(json)) byId.set(id, { ...json, id });
  });
  if (!orderName) return [...byId.values()];
  const out: Json[] = [];
  const placed = new Set<string>();
  for (const id of ydoc.getArray<string>(orderName).toArray()) {
    const entity = byId.get(id);
    if (entity && !placed.has(id)) {
      out.push(entity);
      placed.add(id);
    }
  }
  // Entities missing from the order (a concurrent edit) go last, by id, as the package does.
  for (const id of [...byId.keys()].sort()) if (!placed.has(id)) out.push(byId.get(id)!);
  return out;
}

const DEFAULT_META = { description: '', tags: [], metrics: [], dimensions: [], sensitive: false };
const DEFAULT_SETTINGS = { export_allowed: true, ai_mode: 'suggest', refresh_policy: { mode: 'manual', viewer_refresh: false } };

/** Widgets need a type and a layout to be drawn at all; anything less is left out, as the package does. */
function drawable(widget: Json): boolean {
  const layout = widget.layout;
  return typeof widget.type === 'string' && isObject(layout) && ['x', 'y', 'w', 'h'].every((k) => typeof layout[k] === 'number');
}

export function readStructure(ydoc: Y.Doc): DashboardStructure {
  const root = ydoc.getMap<unknown>(YKEYS.root);
  const title = root.get('title');
  const meta = toJson(root.get('meta'));
  const settings = toJson(root.get('settings'));
  const theme = toJson(root.get('theme'));
  const mobile = toJson(root.get('mobile_layout'));
  const structure = {
    schema_version: 1,
    title: typeof title === 'string' && title.trim() ? title : 'Untitled dashboard',
    meta: { ...DEFAULT_META, ...(isObject(meta) ? meta : {}) },
    theme: isObject(theme) ? theme : {},
    settings: { ...DEFAULT_SETTINGS, ...(isObject(settings) ? settings : {}) },
    sections: entities(ydoc, YKEYS.sections, YKEYS.sectionOrder) as unknown as Section[],
    widgets: entities(ydoc, YKEYS.widgets).filter(drawable).map((w) => ({ props: {}, ...w })) as unknown as Widget[],
    filters: entities(ydoc, YKEYS.filters, YKEYS.filterOrder) as unknown as StoredFilter[],
    datasets: entities(ydoc, YKEYS.datasets, YKEYS.datasetOrder).map((d) => ({ access: 'shared', row_count: 0, ...d })) as unknown as DatasetRef[],
    mobile_layout: isObject(mobile) ? mobile : null,
    suggestions: [...ydoc.getMap<unknown>(YKEYS.suggestions).values()]
      .map(toJson)
      .filter(isObject)
      .sort((a, b) => (String(a.created_at) < String(b.created_at) ? -1 : String(a.created_at) > String(b.created_at) ? 1 : 0)) as unknown as Suggestion[],
  } as DashboardStructure;
  structure.widgets = readingOrder(structure);
  return structure;
}

/** True once the server has written anything: an empty doc is still loading. */
export function hasStructure(ydoc: Y.Doc): boolean {
  return ydoc.getMap<unknown>(YKEYS.root).size > 0;
}
