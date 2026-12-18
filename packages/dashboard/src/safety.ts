/**
 * The validation gate. Every structure an operation produces passes through
 * here: each widget's props fit its type, its dataset exists, every column it
 * names exists, links and images are safe, and filters point at real columns.
 *
 * Every message names the item and the field, and suggests the fix when there
 * is one, e.g.
 *   w:k3 (bar): y_keys[1] "total_valu" is not a column of d:po; did you mean "total_value"?
 *
 * Markdown in text and callout widgets goes through @open-artifact/doc's
 * parser, the same one docs use, so the two types accept exactly the same
 * links and images.
 */

import { parseMarkdown } from '@open-artifact/doc';
import type { ZodError } from 'zod';
import { widgetLabel } from './compute.js';
import { didYouMean } from './didyoumean.js';
import { analyzeQuery } from './query.js';
import { isSafeImageSrc } from './safety-patterns.js';
import type { Column } from './schema.js';
import type { DashboardStructure } from './structure.js';
import { WIDGET_INFO, WIDGET_PROPS, type Widget } from './widgets.js';

export { isSafeLink, safeLink, isSafeImageSrc, SAFE_LINK_PROTOCOLS, ARTIFACT_ID_PATTERN } from './safety-patterns.js';

export interface Issue {
  /** The widget, filter, section or dataset at fault; "dashboard" for the whole. */
  id: string;
  rule: string;
  message: string;
  severity: 'error' | 'warning';
}

/** Fields of a widget's props that name result columns: `key`, `*_key`, `*_keys`. */
export function columnRefs(props: unknown, path = ''): Array<{ path: string; key: string }> {
  const out: Array<{ path: string; key: string }> = [];
  const walk = (value: unknown, at: string) => {
    if (Array.isArray(value)) {
      value.forEach((v, i) => {
        if (typeof v === 'object' && v !== null) walk(v, `${at}[${i}]`);
      });
      return;
    }
    if (typeof value !== 'object' || value === null) return;
    for (const [k, v] of Object.entries(value)) {
      const here = at ? `${at}.${k}` : k;
      if ((k === 'key' || k.endsWith('_key')) && typeof v === 'string') out.push({ path: here, key: v });
      else if (k.endsWith('_keys') && Array.isArray(v)) {
        v.forEach((item, i) => {
          if (typeof item === 'string') out.push({ path: `${here}[${i}]`, key: item });
        });
      } else if (typeof v === 'object' && v !== null && !k.endsWith('_colors')) walk(v, here);
    }
  };
  walk(props, path);
  return out;
}

/** Zod issues as teaching messages, prefixed with what they belong to. */
export function zodMessages(error: ZodError, prefix: string, knownKeys?: (path: PropertyKey[]) => string[] | undefined): string[] {
  return error.issues.map((issue) => {
    const path = formatPath(issue.path);
    if (issue.code === 'unrecognized_keys') {
      const keys = (issue as { keys: string[] }).keys;
      const known = knownKeys?.(issue.path) ?? [];
      const hints = keys.map((k) => `"${k}"${known.length ? didYouMean(k, known, 12).replace(/^; it has/, ', which is not a field; it takes') : ''}`);
      return `${prefix}${path ? `${path}: ` : ''}unknown field ${hints.join(', ')}`;
    }
    if (issue.code === 'invalid_union' && path.endsWith('value')) return `${prefix}${path}: ${issue.message}`;
    return `${prefix}${path ? `${path}: ` : ''}${issue.message}`;
  });
}

export function formatPath(path: PropertyKey[]): string {
  let out = '';
  for (const p of path) {
    if (typeof p === 'number') out += `[${p}]`;
    else out += out ? `.${String(p)}` : String(p);
  }
  return out;
}

/** The keys a props schema takes, for did-you-mean on a misspelt prop. */
export function propKeysOf(type: string, path: PropertyKey[]): string[] | undefined {
  const schema = (WIDGET_PROPS as Record<string, { shape?: Record<string, unknown> }>)[type];
  if (!schema?.shape) return undefined;
  if (path.length === 0) return Object.keys(schema.shape);
  return undefined;
}

export interface ValidateOptions {
  /** Check Markdown in text and callout widgets. Default true. */
  checkMarkdown?: boolean;
  /** Only check the Markdown of these widgets (e.g. the ones a batch changed). Default: all. */
  markdownOnly?: ReadonlySet<string>;
}

/** Checks a whole structure. Returns every problem found; an empty list means it is sound. */
export function validateDashboard(structure: DashboardStructure, options: ValidateOptions = {}): Issue[] {
  const issues: Issue[] = [];
  const add = (id: string, rule: string, message: string, severity: Issue['severity'] = 'error') =>
    issues.push({ id, rule, message, severity });

  const datasets = new Map(structure.datasets.map((d) => [d.id, d]));
  const datasetIds = [...datasets.keys()];
  const sections = new Set(structure.sections.map((s) => s.id));
  const filters = new Map(structure.filters.map((f) => [f.id, f]));

  // Unique ids across the whole dashboard.
  const seen = new Set<string>();
  for (const id of [...structure.widgets.map((w) => w.id), ...structure.sections.map((s) => s.id), ...structure.filters.map((f) => f.id), ...datasetIds]) {
    if (seen.has(id)) add(id, 'duplicate_id', `${id} is used twice; every widget, filter, section and dataset needs its own id`);
    seen.add(id);
  }

  for (const widget of structure.widgets) issues.push(...validateWidget(widget, structure, { datasets, sections, filters }, options));

  for (const filter of structure.filters) {
    const label = `${filter.id} (${filter.type} filter "${filter.label}")`;
    if (filter.targets) {
      filter.targets.forEach((t, i) => {
        const ds = datasets.get(t.dataset);
        if (!ds) {
          add(filter.id, 'unknown_dataset', `${label}: targets[${i}].dataset ${t.dataset} is not in this dashboard${didYouMean(t.dataset, datasetIds)}`);
        } else if (!ds.schema.some((c) => c.key === t.column)) {
          add(filter.id, 'unknown_column', `${label}: targets[${i}].column "${t.column}" is not a column of ${t.dataset}${didYouMean(t.column, ds.schema.map((c) => c.key))}`);
        }
      });
    } else if (structure.datasets.length > 0 && !structure.datasets.some((d) => d.schema.some((c) => c.key === filter.column))) {
      const all = [...new Set(structure.datasets.flatMap((d) => d.schema.map((c) => c.key)))];
      add(filter.id, 'unknown_column', `${label}: column "${filter.column}" is in none of this dashboard's datasets${didYouMean(filter.column, all)}`);
    }
  }

  for (const ds of structure.datasets) {
    if (ds.access === 'per_viewer' && !ds.source) {
      add(ds.id, 'missing_source', `${ds.id}: a per_viewer dataset is fetched for each viewer from its source; set one with set_data_source`);
    }
    if (ds.key && !ds.schema.some((c) => c.key === ds.key)) {
      add(ds.id, 'unknown_column', `${ds.id}: key "${ds.key}" is not a column${didYouMean(ds.key, ds.schema.map((c) => c.key))}`);
    }
  }

  if (structure.mobile_layout) {
    const widgets = new Set(structure.widgets.map((w) => w.id));
    for (const id of Object.keys(structure.mobile_layout)) {
      if (!widgets.has(id)) add(id, 'unknown_widget', `mobile_layout: ${id} is not a widget in this dashboard`);
    }
  }

  issues.push(...overlaps(structure));
  return issues;
}

interface Lookup {
  datasets: Map<string, DashboardStructure['datasets'][number]>;
  sections: Set<string>;
  filters: Map<string, DashboardStructure['filters'][number]>;
}

function validateWidget(widget: Widget, structure: DashboardStructure, lookup: Lookup, options: ValidateOptions): Issue[] {
  const issues: Issue[] = [];
  const label = widgetLabel(widget);
  const add = (rule: string, message: string, severity: Issue['severity'] = 'error') =>
    issues.push({ id: widget.id, rule, message: `${label}: ${message}`, severity });

  const schema = WIDGET_PROPS[widget.type];
  if (!schema) {
    add('unknown_type', `"${String(widget.type)}" is not a widget type`);
    return issues;
  }
  const parsed = schema.safeParse(widget.props);
  if (!parsed.success) {
    for (const message of zodMessages(parsed.error, '', (p) => propKeysOf(widget.type, p))) add('invalid_props', message);
    return issues;
  }

  if (widget.section_id && !lookup.sections.has(widget.section_id)) {
    add('unknown_section', `section_id ${widget.section_id} is not a section of this dashboard${didYouMean(widget.section_id, [...lookup.sections])}`);
  }
  for (const id of widget.ignore_filters ?? []) {
    if (!lookup.filters.has(id)) add('unknown_filter', `ignore_filters: ${id} is not a filter of this dashboard`);
  }

  const info = WIDGET_INFO[widget.type];
  if (!info.data) {
    if (widget.query) add('unexpected_query', `a ${widget.type} widget shows no data; remove its query`);
  } else if (!widget.query) {
    add('missing_query', `a ${widget.type} widget shows data and needs a query, e.g. {"dataset": "d:…", "groupBy": [...], "measures": [...]}`);
  } else {
    const ds = lookup.datasets.get(widget.query.dataset);
    if (!ds) {
      const ids = [...lookup.datasets.keys()];
      add('unknown_dataset', `query.dataset ${widget.query.dataset} is not in this dashboard${didYouMean(widget.query.dataset, ids)}${ids.length === 0 ? '; add one with put_dataset first' : ''}`);
    } else {
      const { columns, issues: queryIssues } = analyzeQuery(widget.query, ds.schema, ds.id);
      for (const qi of queryIssues) add('invalid_query', `${qi.path} ${qi.message}`);
      if (queryIssues.length === 0) checkColumnRefs(widget, columns, ds.id, add);
    }
  }

  if (widget.type === 'filter') {
    const filterId = (widget.props as { filter_id: string }).filter_id;
    if (!lookup.filters.has(filterId)) add('unknown_filter', `filter_id ${filterId} is not a filter of this dashboard${didYouMean(filterId, [...lookup.filters.keys()])}`);
  }
  if (widget.type === 'image' && !isSafeImageSrc((widget.props as { src: string }).src)) {
    add('unsafe_src', `src must be a stored asset (/api/assets/…) or an http(s) URL`);
  }
  if ((widget.type === 'text' || widget.type === 'callout') && options.checkMarkdown !== false && (!options.markdownOnly || options.markdownOnly.has(widget.id))) {
    const prop = widget.type === 'text' ? 'markdown' : 'text';
    const source = String((widget.props as Record<string, unknown>)[prop] ?? '');
    const problem = markdownProblem(source);
    if (problem) add('unsafe_markdown', `${prop}: ${problem}`);
  }
  return issues;
}

function checkColumnRefs(widget: Widget, columns: Column[], datasetId: string, add: (rule: string, message: string) => void): void {
  const keys = columns.map((c) => c.key);
  const aggregated = (widget.query?.groupBy?.length ?? 0) > 0 || (widget.query?.measures?.length ?? 0) > 0;
  const where = aggregated || (widget.query?.computed?.length ?? 0) > 0 ? `a field of this widget's query result (from ${datasetId})` : `a column of ${datasetId}`;
  for (const ref of columnRefs(widget.props)) {
    if (!keys.includes(ref.key)) add('unknown_column', `${ref.path} "${ref.key}" is not ${where}${didYouMean(ref.key, keys)}`);
  }
}

/** Why a piece of Markdown is unsafe, or null when it is fine. */
export function markdownProblem(source: string): string | null {
  if (!source.trim()) return null;
  try {
    // A trailing paragraph keeps the doc non-empty when everything else is dropped.
    const { droppedLinks, droppedImages } = parseMarkdown(`${source}\n\n.`);
    const parts: string[] = [];
    if (droppedLinks) parts.push(`${droppedLinks} link${droppedLinks > 1 ? 's' : ''} with an unsafe target (links must be http, https, mailto or tel)`);
    if (droppedImages) parts.push(`${droppedImages} image${droppedImages > 1 ? 's' : ''} with an unsafe source (images must be http(s) or /api/assets/…)`);
    return parts.length ? `has ${parts.join(' and ')}` : null;
  } catch (error) {
    return `could not be read as Markdown (${error instanceof Error ? error.message : String(error)})`;
  }
}

/** Widgets that overlap in the same section. A warning: renderers push them apart. */
function overlaps(structure: DashboardStructure): Issue[] {
  const issues: Issue[] = [];
  const bySection = new Map<string, Widget[]>();
  for (const w of structure.widgets) {
    const key = w.section_id ?? '';
    bySection.set(key, [...(bySection.get(key) ?? []), w]);
  }
  for (const list of bySection.values()) {
    for (let i = 0; i < list.length; i += 1) {
      for (let j = i + 1; j < list.length; j += 1) {
        const a = list[i]!.layout;
        const b = list[j]!.layout;
        if (a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h) {
          issues.push({
            id: list[j]!.id,
            rule: 'overlap',
            message: `${widgetLabel(list[j]!)}: layout overlaps ${list[i]!.id}; move one of them (or leave layout out and it is placed in the first free spot)`,
            severity: 'warning',
          });
        }
      }
    }
  }
  return issues;
}
