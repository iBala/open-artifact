/**
 * A sensible first version of a new widget, from the dashboard's first
 * dataset: a KPI sums the first number, a bar groups the first text column,
 * a line buckets the first date by month. The person adjusts it afterwards
 * in the settings panel.
 */

import type { Column, DashboardOp, DashboardStructure, Query, WidgetType } from '@open-artifact/dashboard';
import { WIDGET_INFO } from '@open-artifact/dashboard';

type AddWidget = Extract<DashboardOp, { op: 'add_widget' }>;

const isNumber = (c: Column) => c.type === 'number' || c.type === 'integer';
const isDate = (c: Column) => c.type === 'date' || c.type === 'datetime';
const isText = (c: Column) => c.type === 'string' || c.type === 'boolean';

const TITLES: Partial<Record<WidgetType, string>> = {
  kpi: 'New number',
  kpi_row: 'Key numbers',
  bar: 'New bar chart',
  line: 'New line chart',
  area: 'New area chart',
  donut: 'New donut',
  table: 'New table',
};

export interface DefaultWidgetInput {
  id: string;
  type: WidgetType;
  sectionId?: string | null;
  /** For an embed. */
  artifactId?: string;
  /** For a filter control. */
  filterId?: string;
  /** The dataset's rows, if loaded: picks a category with few distinct values. */
  rows?: Array<Record<string, unknown>>;
}

/** The text column best for grouping: few distinct values, not an id. */
function category(cols: Column[], key: string | undefined, rows: Array<Record<string, unknown>> | undefined): Column | undefined {
  const candidates = cols.filter((c) => isText(c) && c.key !== key && !/(^|_)id$/i.test(c.key));
  if (!rows?.length || candidates.length < 2) return candidates[0] ?? cols.find(isText);
  const sample = rows.slice(0, 2000);
  const distinct = (k: string) => new Set(sample.map((r) => r[k])).size;
  const scored = candidates.map((c) => ({ c, n: distinct(c.key) })).filter((x) => x.n > 1);
  scored.sort((a, b) => a.n - b.n);
  return (scored.find((x) => x.n <= 50) ?? scored[0])?.c ?? candidates[0];
}

export function defaultWidget(structure: DashboardStructure, input: DefaultWidgetInput): AddWidget | { error: string } {
  const { id, type } = input;
  const base = { op: 'add_widget' as const, id, type, ...(input.sectionId ? { section_id: input.sectionId } : {}) };
  switch (type) {
    case 'text':
      return { ...base, props: { markdown: 'Write a note about this data.' } };
    case 'callout':
      return { ...base, props: { text: 'Something worth noticing.', tone: 'info' } };
    case 'heading':
      return { ...base, props: { text: 'Heading', level: 2 } };
    case 'divider':
      return { ...base, props: {} };
    case 'embed':
      if (!input.artifactId) return { error: 'An embed needs the id of the artifact to show, such as art_abc123.' };
      return { ...base, props: { artifact_id: input.artifactId } };
    case 'filter': {
      const filterId = input.filterId ?? structure.filters[0]?.id;
      if (!filterId) return { error: 'Add a filter first: a filter control sets one of the dashboard’s filters.' };
      return { ...base, props: { filter_id: filterId } };
    }
  }
  if (!WIDGET_INFO[type].data) return { ...base, props: {} };
  const dataset = structure.datasets[0];
  if (!dataset) return { error: 'Add a dataset first: this widget shows data. An agent or the API can add one with put_dataset.' };
  const cols = dataset.schema;
  const numbers = cols.filter(isNumber);
  const firstNumber = numbers[0];
  const text = category(cols, dataset.key, input.rows);
  const date = cols.find(isDate);
  const measure = firstNumber ? { key: firstNumber.key, agg: 'sum' as const } : { key: '*', agg: 'count' as const };
  const measureName = firstNumber ? firstNumber.key : 'count';
  const title = TITLES[type];
  const titled = title ? { title } : {};
  let query: Query;
  let props: Record<string, unknown>;
  switch (type) {
    case 'kpi':
      query = { dataset: dataset.id, measures: [measure] };
      props = { value_key: measureName };
      break;
    case 'kpi_row': {
      const ms = numbers.slice(0, 3).map((c) => ({ key: c.key, agg: 'sum' as const }));
      query = { dataset: dataset.id, measures: [...ms, { key: '*', agg: 'count' as const }] };
      props = { items: [...ms.map((m) => ({ label: cols.find((c) => c.key === m.key)?.label ?? m.key, value_key: m.key })), { label: 'Rows', value_key: 'count' }] };
      break;
    }
    case 'line':
    case 'area': {
      const x = date ?? text ?? cols[0]!;
      const group = date ? `${x.key}:month` : x.key;
      query = { dataset: dataset.id, groupBy: [group], measures: [measure], sort: [{ key: x.key, dir: 'asc' }] };
      props = { x_key: x.key, y_keys: [measureName] };
      break;
    }
    case 'bar':
    case 'donut': {
      const x = text ?? date ?? cols[0]!;
      query = { dataset: dataset.id, groupBy: [x.key], measures: [measure], sort: [{ key: measureName, dir: 'desc' }], limit: 20 };
      props = type === 'bar' ? { x_key: x.key, y_keys: [measureName] } : { label_key: x.key, value_key: measureName };
      break;
    }
    case 'table':
      query = { dataset: dataset.id };
      props = {};
      break;
    default:
      // v1.1 types: the core validates; the person fills in the rest.
      query = { dataset: dataset.id };
      props = {};
  }
  return { ...base, ...titled, query, props };
}
