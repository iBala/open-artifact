import { describe, expect, it } from 'vitest';
import {
  computeWidget,
  createDashboard,
  dashboardGuide,
  DASHBOARD_GUIDE,
  GUIDE_EXAMPLE,
  headlineFromValues,
  headlineSummary,
  opJsonSchema,
  OP_NAMES,
  readDashboard,
  WIDGET_TYPES,
  type DashboardStructure,
  type Row,
  type Widget,
} from '../src/index.js';

const author = { id: 'u1', kind: 'agent' as const, name: 'Agent' };
const now = new Date('2026-12-17T00:00:00Z');

const MONTHLY: Row[] = [
  { month: '2026-09', open: 100, value: 30_000_000, cost: 10 },
  { month: '2026-10', open: 110, value: 38_000_000, cost: 12 },
  { month: '2026-11', open: 128, value: 42_000_000, cost: 9 },
];

function dashboard(extra: unknown[] = []): DashboardStructure {
  const r = createDashboard(
    {
      title: 'PO health',
      ops: [
        { op: 'put_dataset', dataset: 'd:m', name: 'Monthly', rows: MONTHLY, schema: [{ key: 'month', type: 'string' }, { key: 'open', type: 'integer' }, { key: 'value', type: 'number', currency: 'INR' }, { key: 'cost', type: 'number' }] },
        { op: 'add_widget', id: 'w:open', type: 'kpi', title: 'Open POs', query: { dataset: 'd:m', sort: [{ key: 'month' }] }, props: { value_key: 'open', x_key: 'month' } },
        { op: 'add_widget', id: 'w:value', type: 'kpi', title: 'Value', query: { dataset: 'd:m', sort: [{ key: 'month' }] }, props: { value_key: 'value', compare: 'none' } },
        ...extra,
      ],
    },
    { author, now },
  );
  expect(r.errors).toEqual([]);
  return r.structure;
}
const data = { 'd:m': MONTHLY };
const w = (s: DashboardStructure, id: string): Widget => s.widgets.find((x) => x.id === id)!;

describe('widget values', () => {
  it('a kpi on a time series: last value, change against the row before, sparkline', () => {
    const s = dashboard();
    expect(computeWidget(w(s, 'w:open'), s.datasets, s.filters, data)).toEqual({
      kind: 'kpi',
      value: 128,
      previous: 110,
      change: 18,
      change_pct: 18 / 110,
      trend: 'up',
      good: true,
      sparkline: [100, 110, 128],
      text: '128',
      change_text: '+16%',
    });
    const v = computeWidget(w(s, 'w:value'), s.datasets, s.filters, data);
    expect(v).toMatchObject({ value: 42_000_000, change: null, text: '₹4.2 Cr' });
  });

  it('a kpi colours a rise as bad when positive_is is down, and reads a change field', () => {
    const s = dashboard([
      { op: 'add_widget', id: 'w:cost', type: 'kpi', query: { dataset: 'd:m', sort: [{ key: 'month' }] }, props: { value_key: 'cost', positive_is: 'down', compare: 'first_row', change_format: 'absolute' } },
      { op: 'add_widget', id: 'w:given', type: 'kpi', query: { dataset: 'd:m', computed: [{ as: 'chg', expr: '0.05' }], limit: 1 }, props: { value_key: 'open', change_key: 'chg' } },
    ]);
    expect(computeWidget(w(s, 'w:cost'), s.datasets, s.filters, data)).toMatchObject({ value: 9, previous: 10, change: -1, trend: 'down', good: true, change_text: '-1' });
    expect(computeWidget(w(s, 'w:given'), s.datasets, s.filters, data)).toMatchObject({ value: 100, change_pct: 0.05, change_text: '+5%', good: true });
  });

  it('kpi_row, progress and rows widgets', () => {
    const s = dashboard([
      { op: 'add_widget', id: 'w:row', type: 'kpi_row', query: { dataset: 'd:m', measures: [{ key: 'open', agg: 'sum' }, { key: 'value', agg: 'max' }] }, props: { items: [{ label: 'Opened', value_key: 'open' }, { label: 'Peak value', value_key: 'value' }] } },
      { op: 'add_widget', id: 'w:prog', type: 'progress', query: { dataset: 'd:m', measures: [{ key: 'open', agg: 'sum' }] }, props: { value_key: 'open', target: 400 } },
      { op: 'add_widget', id: 'w:bar', type: 'bar', query: { dataset: 'd:m', limit: 2 }, props: { x_key: 'month', y_keys: ['open'] } },
    ]);
    expect(computeWidget(w(s, 'w:row'), s.datasets, s.filters, data)).toEqual({
      kind: 'kpi_row',
      items: [
        { label: 'Opened', value: 338, change: null, text: '338', change_text: null, good: null },
        { label: 'Peak value', value: 42_000_000, change: null, text: '₹4.2 Cr', change_text: null, good: null },
      ],
    });
    expect(computeWidget(w(s, 'w:prog'), s.datasets, s.filters, data)).toEqual({ kind: 'progress', value: 338, target: 400, ratio: 338 / 400, text: '338' });
    expect(computeWidget(w(s, 'w:bar'), s.datasets, s.filters, data)).toMatchObject({ kind: 'rows', row_count: 3, truncated: true, rows: MONTHLY.slice(0, 2) });
  });

  it('reports missing rows, per-viewer data and query errors without throwing', () => {
    const s = dashboard([
      { op: 'put_dataset', dataset: 'd:pv', access: 'per_viewer', source: { host_id: 'erp', dataset: 'prices' }, schema: [{ key: 'p', type: 'number' }] },
      { op: 'add_widget', id: 'w:pv', type: 'kpi', query: { dataset: 'd:pv', measures: [{ key: 'p', agg: 'avg' }] }, props: { value_key: 'p' } },
      { op: 'add_widget', id: 'w:static', type: 'divider' },
    ]);
    expect(computeWidget(w(s, 'w:open'), s.datasets, s.filters, {})).toEqual({ kind: 'no_data', message: 'd:m has no rows loaded yet' });
    expect(computeWidget(w(s, 'w:pv'), s.datasets, s.filters, data)).toEqual({ kind: 'no_data', message: 'd:pv is fetched per viewer; refresh to load your rows' });
    expect(computeWidget(w(s, 'w:pv'), s.datasets, s.filters, { 'd:pv': [{ p: 2 }, { p: 4 }] })).toMatchObject({ kind: 'kpi', value: 3 });
    expect(computeWidget(w(s, 'w:static'), s.datasets, s.filters, data)).toEqual({ kind: 'static' });
    const many = { 'd:m': Array.from({ length: 30 }, (_, i) => ({ month: String(i), open: i, value: i, cost: i })) };
    const grouped: Widget = { ...w(s, 'w:open'), query: { dataset: 'd:m', groupBy: ['month'] } };
    expect(computeWidget(grouped, s.datasets, s.filters, many, { maxGroups: 10 })).toMatchObject({ kind: 'error', code: 'too_many_groups', message: expect.stringMatching(/^w:open \(kpi\): /) });
  });

  it('applies dashboard filters, respecting ignore_filters', () => {
    const s = dashboard([
      { op: 'add_filter', id: 'f:month', type: 'select', label: 'Month', column: 'month' },
      { op: 'add_widget', id: 'w:all', type: 'kpi', query: { dataset: 'd:m', measures: [{ key: 'open', agg: 'sum' }] }, props: { value_key: 'open' }, ignore_filters: ['f:month'] },
      { op: 'add_widget', id: 'w:sum', type: 'kpi', query: { dataset: 'd:m', measures: [{ key: 'open', agg: 'sum' }] }, props: { value_key: 'open' } },
    ]);
    const values = { filterValues: { 'f:month': '2026-10' } };
    expect(computeWidget(w(s, 'w:sum'), s.datasets, s.filters, data, values)).toMatchObject({ value: 110 });
    expect(computeWidget(w(s, 'w:all'), s.datasets, s.filters, data, values)).toMatchObject({ value: 338 });
  });
});

describe('read_dashboard', () => {
  it('gives the outline, props, filters, datasets with samples, and computed values', () => {
    const s = dashboard([
      { op: 'add_section', id: 's:detail', title: 'Detail' },
      { op: 'add_widget', id: 'w:table', type: 'table', section_id: 's:detail', query: { dataset: 'd:m' }, props: {} },
      { op: 'add_filter', id: 'f:month', type: 'multi_select', label: 'Month', column: 'month' },
    ]);
    const read = readDashboard(s, data, { revision: 'rev123', filterValues: { 'f:month': ['2026-10', '2026-11'] } });
    expect(read.revision).toBe('rev123');
    expect(read.outline).toEqual([
      { section: null, widgets: ['w:open', 'w:value'] },
      { section: { id: 's:detail', title: 'Detail', kind: 'section' }, widgets: ['w:table'] },
    ]);
    expect(read.filters).toEqual([
      { id: 'f:month', type: 'multi_select', label: 'Month', column: 'month', placement: 'top', value: ['2026-10', '2026-11'], options: ['2026-09', '2026-10', '2026-11'] },
    ]);
    expect(read.datasets).toEqual([
      {
        id: 'd:m',
        name: 'Monthly',
        version: 1,
        access: 'shared',
        as_of: now.toISOString(),
        schema: s.datasets[0]!.schema,
        row_count: 3,
        sample: MONTHLY,
      },
    ]);
    const table = read.widgets.find((x) => x.id === 'w:table')!;
    expect(table.value).toEqual({ kind: 'rows', fields: ['month', 'open', 'value', 'cost'], rows: MONTHLY.slice(1), row_count: 2, shown: 2 });
    expect(table.props).toMatchObject({ page_size: 25, csv_export: true });
    expect(read.widgets.find((x) => x.id === 'w:open')!.value).toMatchObject({ kind: 'kpi', value: 128, change_text: '+16%' });
    expect(read.broken_widgets).toEqual([]);
  });

  it('trims rows for an agent’s context: 20 per chart, 10 per table, 3 samples', () => {
    const big = Array.from({ length: 50 }, (_, i) => ({ month: `m${String(i).padStart(2, '0')}`, open: i, value: i, cost: i }));
    const s = dashboard([
      { op: 'add_widget', id: 'w:t', type: 'table', query: { dataset: 'd:m' }, props: {} },
      { op: 'add_widget', id: 'w:l', type: 'line', query: { dataset: 'd:m' }, props: { x_key: 'month', y_keys: ['open'] } },
    ]);
    const read = readDashboard(s, { 'd:m': big });
    expect(read.widgets.find((x) => x.id === 'w:t')!.value).toMatchObject({ row_count: 50, shown: 10 });
    expect(read.widgets.find((x) => x.id === 'w:l')!.value).toMatchObject({ row_count: 50, shown: 20 });
    expect(read.datasets[0]!.sample).toHaveLength(3);
  });

  it('notes per-viewer and unloaded data, and lists broken widgets', () => {
    const s = dashboard([{ op: 'put_dataset', dataset: 'd:pv', access: 'per_viewer', source: { host_id: 'erp', dataset: 'prices' }, schema: [{ key: 'p', type: 'number' }] }]);
    s.widgets[0]!.props = { ...s.widgets[0]!.props, value_key: 'gone' };
    const read = readDashboard(s, {});
    expect(read.datasets.map((d) => d.note)).toEqual(['Rows were not loaded for this read.', 'Rows are fetched per viewer from the source and were not loaded.']);
    expect(read.datasets[1]!.row_count).toBe(0);
    expect(read.broken_widgets).toEqual([{ id: 'w:open', message: expect.stringContaining('value_key "gone" is not a column of d:m') }]);
  });

  it('lists pending suggestions', () => {
    const s = dashboard();
    s.suggestions.push({ id: 'sg:abcd', author, created_at: now.toISOString(), base_revision: 'x', ops: [], summary: ['Renamed'], touches: [] });
    expect(readDashboard(s, data).suggestions).toEqual([{ id: 'sg:abcd', author: 'Agent', created_at: now.toISOString(), summary: ['Renamed'], touches: [] }]);
  });
});

describe('headline_summary', () => {
  it('is built from the KPIs in reading order', () => {
    expect(headlineSummary(dashboard(), data)).toBe('Open POs 128 (+16%), Value ₹4.2 Cr');
  });

  it('includes kpi_row items, skips empty values, and stops at four', () => {
    const s = dashboard([
      { op: 'add_widget', id: 'w:row', type: 'kpi_row', layout: { x: 0, y: 5, w: 12, h: 2 }, query: { dataset: 'd:m', measures: [{ key: 'cost', agg: 'sum' }, { key: 'open', agg: 'max' }, { key: 'value', agg: 'min' }] }, props: { items: [{ label: 'Cost', value_key: 'cost' }, { label: 'Peak', value_key: 'open' }, { label: 'Low', value_key: 'value' }] } },
    ]);
    expect(headlineSummary(s, data)).toBe('Open POs 128 (+16%), Value ₹4.2 Cr, Cost 31, Peak 128');
    expect(headlineSummary(s, {})).toBe('PO health');
  });

  it('falls back to the description, then the title', () => {
    const s = createDashboard({ title: 'Ops', ops: [{ op: 'set_meta', description: 'Weekly view of open purchase orders.\n\nMore detail here.' }] }, { author }).structure;
    expect(headlineSummary(s, {})).toBe('Weekly view of open purchase orders.');
    expect(headlineFromValues(createDashboard({ title: 'Bare' }, { author }).structure, new Map())).toBe('Bare');
  });

  it('follows the filters', () => {
    const s = dashboard([{ op: 'add_filter', id: 'f:m', type: 'select', label: 'M', column: 'month', default: '2026-10' }]);
    expect(headlineSummary(s, data)).toBe('Open POs 110, Value ₹3.8 Cr');
  });
});

describe('dashboard_guide', () => {
  it('covers every widget type, as JSON Schema with defaults', () => {
    const guide = dashboardGuide();
    expect(Object.keys(guide.widgets)).toEqual(WIDGET_TYPES);
    expect(guide.widgets.bar.props).toMatchObject({ type: 'object', required: ['x_key', 'y_keys'], properties: { mode: { default: 'grouped', enum: ['grouped', 'stacked', 'percent'] } } });
    expect(guide.widgets.pivot.tier).toBe('v1.1');
    expect(guide.widgets.kpi.tier).toBe('core');
    expect(guide.schemas.query).toMatchObject({ type: 'object', required: ['dataset'] });
    expect(guide.limits).toMatchObject({ dataset_rows: 100_000, query_groups: 5_000, query_budget_ms: 50, grid_columns: 12 });
    expect(JSON.stringify(guide).length).toBeLessThan(45_000);
  });

  it('teaches every op, and its example batch applies cleanly', () => {
    for (const name of OP_NAMES) expect(DASHBOARD_GUIDE).toContain(name);
    const r = createDashboard({ title: 'Guide', ops: [...GUIDE_EXAMPLE] }, { author });
    expect(r.errors).toEqual([]);
    expect(r.broken_widgets).toEqual([]);
  });

  it('gives the op schema for MCP inputSchema', () => {
    const schema = opJsonSchema() as { oneOf?: unknown[]; anyOf?: unknown[] };
    expect((schema.oneOf ?? schema.anyOf)!.length).toBe(OP_NAMES.length);
  });
});
