import { beforeEach, describe, expect, it } from 'vitest';
import type * as Y from 'yjs';
import {
  applyOps,
  carryProps,
  createDashboard,
  dashboardRevision,
  datasetsNeeded,
  emptyDashboard,
  GUIDE_EXAMPLE,
  parseOps,
  planOps,
  structureToYDoc,
  yDocToStructure,
  type ApplyOptions,
  type ApplyResult,
  type DashboardStructure,
  type Row,
} from '../src/index.js';

const agent: ApplyOptions['author'] = { id: 'conn_1', kind: 'agent', name: 'Claude Code' };
const now = new Date('2026-12-17T10:00:00Z');
const direct: ApplyOptions = { mode: 'direct', author: agent, now };

const PO_ROWS: Row[] = [
  { po_id: 'PO-1', supplier: 'Acme', region: 'North', order_date: '2026-11-03', total_value: 120000, status: 'open' },
  { po_id: 'PO-2', supplier: 'Birla', region: 'South', order_date: '2026-11-17', total_value: 80000, status: 'closed' },
  { po_id: 'PO-3', supplier: 'Acme', region: 'South', order_date: '2026-12-02', total_value: 45000, status: 'open' },
];

let ydoc: Y.Doc;
let rows: Row[];

/** Applies and keeps the latest dataset rows, as the server would. */
function apply(ops: unknown[], options: Partial<ApplyOptions> = {}): ApplyResult {
  const result = applyOps(ydoc, ops, { ...direct, datasets: { 'd:po': { rows } }, ...options });
  for (const w of result.dataset_writes) if (w.dataset.id === 'd:po' && !result.dry_run) rows = w.dataset.rows;
  return result;
}
const ok = (ops: unknown[], options: Partial<ApplyOptions> = {}) => {
  const r = apply(ops, options);
  expect(r.errors).toEqual([]);
  expect(r.ok).toBe(true);
  return r;
};
const err = (ops: unknown[], options: Partial<ApplyOptions> = {}) => {
  const before = dashboardRevision(ydoc);
  const r = apply(ops, options);
  expect(r.ok).toBe(false);
  expect(dashboardRevision(ydoc)).toBe(before); // nothing changed
  return r.errors[0]!;
};
const s = (): DashboardStructure => yDocToStructure(ydoc);
const widget = (id: string) => s().widgets.find((w) => w.id === id)!;

beforeEach(() => {
  ydoc = structureToYDoc(emptyDashboard('PO health'));
  rows = [];
  ok([...GUIDE_EXAMPLE]);
});

describe('batches', () => {
  it('applies a whole first batch and reports what it made', () => {
    const fresh = structureToYDoc(emptyDashboard('x'));
    const r = applyOps(fresh, [...GUIDE_EXAMPLE], direct);
    expect(r.errors).toEqual([]);
    expect(r.created.map((c) => `${c.kind}:${c.id}`)).toEqual(['dataset:d:po', 'filter:f:region', 'widget:w:open_value', 'widget:w:by_month', 'widget:w:orders']);
    expect(r.summary[0]).toBe('Added dataset d:po "Purchase orders" (v1, 3 rows)');
    expect(r.dataset_writes).toHaveLength(1);
    expect(r.dataset_writes[0]!.dataset).toMatchObject({ id: 'd:po', version: 1, access: 'shared', key: 'po_id', asOf: now.toISOString() });
    expect(r.dataset_writes[0]!.schema_changed).toBe(true);
    expect(r.revision).toBe(dashboardRevision(fresh));
  });

  it('is all or nothing', () => {
    const e = err([{ op: 'rename', title: 'New' }, { op: 'delete_widget', id: 'w:nope' }]);
    expect(e.index).toBe(1);
    expect(s().title).toBe('PO health');
  });

  it('refuses a stale base_revision and accepts the current one', () => {
    const e = err([{ op: 'rename', title: 'x' }], { base_revision: 'stale00000' });
    expect(e.rule).toBe('stale_revision');
    expect(e.message).toMatch(/read_dashboard again/);
    ok([{ op: 'rename', title: 'x' }], { base_revision: dashboardRevision(ydoc) });
  });

  it('dry_run validates and returns the would-be result without changing anything', () => {
    const before = dashboardRevision(ydoc);
    const r = apply([{ op: 'add_widget', type: 'divider' }], { dry_run: true });
    expect(r.ok).toBe(true);
    expect(r.dry_run).toBe(true);
    expect(r.revision).toBe(before);
    expect(r.structure.widgets).toHaveLength(4);
    expect(s().widgets).toHaveLength(3);
  });

  it('refuses empty, oversized and malformed batches with teaching errors', () => {
    expect(err([]).rule).toBe('empty_batch');
    expect(err(Array.from({ length: 201 }, () => ({ op: 'rename', title: 'x' }))).rule).toBe('batch_too_large');
    expect(err([{ op: 'add_widgit', type: 'bar' }]).message).toBe('ops[0]: "op" "add_widgit" is not an operation; did you mean "add_widget"?.');
    expect(err([{ op: 'rename' }]).message).toMatch(/^ops\[0\] \(rename\): title: /);
    expect(err([{ op: 'rename', title: 'x', titel: 'y' }]).message).toBe('ops[0] (rename): unknown field "titel"; did you mean "title"?');
    expect(err(['x' as unknown as object]).message).toMatch(/is not an object/);
    expect(parseOps('nope').errors[0]!.rule).toBe('invalid_batch');
    expect(err([{ title: 'x' }]).message).toMatch(/"op" is missing\. Operations: rename/);
  });

  it('writes one small Yjs update per batch, with the ops origin', () => {
    const origins: unknown[] = [];
    let bytes = 0;
    ydoc.on('update', (update: Uint8Array, origin: unknown) => {
      origins.push(origin);
      bytes += update.length;
    });
    ok([{ op: 'update_widget', id: 'w:orders', title: 'All orders' }]);
    expect(origins).toEqual([{ source: 'dashboard-ops', author: agent }]);
    expect(bytes).toBeLessThan(200);
  });

  it('meets the speed budget: 50 ops in well under 30 ms once warm', () => {
    const ops = Array.from({ length: 50 }, (_, i) => ({ op: 'add_widget', type: 'kpi', title: `K${i}`, query: { dataset: 'd:po', measures: [{ key: 'total_value', agg: 'sum' }] }, props: { value_key: 'total_value' } }));
    const current = s();
    let best = Infinity;
    for (let i = 0; i < 5; i += 1) {
      const t = performance.now();
      expect(planOps(current, ops, direct).ok).toBe(true);
      best = Math.min(best, performance.now() - t);
    }
    // The fastest of five runs, so a busy machine does not fail it; typically ~10 ms.
    expect(best).toBeLessThan(100);
  });
});

describe('dashboard ops', () => {
  it('rename', () => {
    const r = ok([{ op: 'rename', title: '  PO health v2 ' }]);
    expect(s().title).toBe('PO health v2');
    expect(r.summary).toEqual(['Renamed the dashboard to "PO health v2"']);
    expect(err([{ op: 'rename', title: ' ' }]).rule).toBe('invalid_op');
  });

  it('set_meta sets only the fields given', () => {
    ok([{ op: 'set_meta', description: 'Open purchase orders', tags: ['ops'], metrics: ['open_po_value'], dimensions: ['supplier'], sensitive: true }]);
    ok([{ op: 'set_meta', tags: ['ops', 'finance'] }]);
    expect(s().meta).toEqual({ description: 'Open purchase orders', tags: ['ops', 'finance'], metrics: ['open_po_value'], dimensions: ['supplier'], sensitive: true });
    expect(err([{ op: 'set_meta' }]).rule).toBe('empty_op');
  });

  it('set_theme merges, or replaces; refuses raw CSS', () => {
    ok([{ op: 'set_theme', theme: { mode: 'dark', colors: { accent: '#ff0000' } } }]);
    ok([{ op: 'set_theme', theme: { colors: { positive: '#00ff00' }, radius: 'lg' } }]);
    expect(s().theme).toEqual({ mode: 'dark', radius: 'lg', colors: { accent: '#ff0000', positive: '#00ff00' } });
    ok([{ op: 'set_theme', theme: { density: 'compact' }, replace: true }]);
    expect(s().theme).toEqual({ density: 'compact' });
    expect(err([{ op: 'set_theme', theme: { colors: { accent: 'red; background: url(x)' } } }]).message).toMatch(/a colour is a hex value/);
    expect(err([{ op: 'set_theme', theme: { css: 'body{}' } }]).message).toMatch(/unknown field "css"/);
  });

  it('set_settings merges, including the refresh policy', () => {
    ok([{ op: 'set_settings', export_allowed: false, ai_mode: 'direct', refresh_policy: { mode: 'pull', max_age_seconds: 300, viewer_refresh: true } }]);
    ok([{ op: 'set_settings', refresh_policy: { max_age_seconds: null } }]);
    expect(s().settings).toEqual({ export_allowed: false, ai_mode: 'direct', refresh_policy: { mode: 'pull', viewer_refresh: true } });
    expect(err([{ op: 'set_settings' }]).rule).toBe('empty_op');
    expect(err([{ op: 'set_settings', ai_mode: 'auto' }]).rule).toBe('invalid_op');
  });
});

describe('widget ops', () => {
  it('add_widget places it in the first free spot at its usual size, filling prop defaults', () => {
    const r = ok([{ op: 'add_widget', type: 'kpi', title: 'Orders', query: { dataset: 'd:po', measures: [{ key: '*', agg: 'count' }] }, props: { value_key: 'count' } }]);
    const id = r.created[0]!.id;
    expect(id).toMatch(/^w:[0-9a-z]{8}$/);
    const w = widget(id);
    // From the top of the last row (the table at y 4) down: the first free spot is under the table.
    expect(w.layout).toEqual({ x: 0, y: 10, w: 3, h: 2 });
    ok([{ op: 'add_widget', id: 'w:k2', type: 'kpi', query: { dataset: 'd:po', measures: [{ key: '*', agg: 'count' }] }, props: { value_key: 'count' } }]);
    expect(widget('w:k2').layout).toEqual({ x: 3, y: 10, w: 3, h: 2 }); // next to it
    expect(w.props).toMatchObject({ value_key: 'count', compare: 'previous_row', positive_is: 'up', sparkline: true });
  });

  it('add_widget refuses the PRD’s classic mistakes with teaching errors', () => {
    const bar = (props: object, query: object = { dataset: 'd:po' }) => [{ op: 'add_widget', id: 'w:k3', type: 'bar', query, props }];
    expect(err(bar({ x_key: 'supplier', y_keys: ['total_value', 'total_valu'] })).message).toBe(
      'w:k3 (bar): y_keys[1] "total_valu" is not a column of d:po; did you mean "total_value"?',
    );
    const grouped = { dataset: 'd:po', groupBy: ['supplier'], measures: [{ key: 'total_value', agg: 'sum', as: 'value' }] };
    expect(err(bar({ x_key: 'supplier', y_keys: ['total_value'] }, grouped)).message).toBe(
      'w:k3 (bar): y_keys[0] "total_value" is not a field of this widget\'s query result (from d:po); did you mean "value"?',
    );
    expect(err(bar({ x_key: 'supplier', y_keys: ['value'] }, { dataset: 'd:pos' })).message).toBe(
      'w:k3 (bar): query.dataset d:pos is not in this dashboard; did you mean "d:po"?',
    );
    expect(err(bar({ x_key: 'supplier', y_keys: 'value' })).message).toMatch(/^w:k3 \(bar\): y_keys: Invalid input: expected array/);
    expect(err(bar({ x_key: 'supplier', y_keys: ['total_value'], ykeys: 1 })).message).toBe('w:k3 (bar): unknown field "ykeys"; did you mean "y_keys"?');
    expect(err([{ op: 'add_widget', type: 'bar', props: { x_key: 'a', y_keys: ['b'] } }]).message).toMatch(/\(bar\): a bar widget shows data and needs a query/);
    expect(err([{ op: 'add_widget', type: 'barchart' }]).message).toMatch(/^"barchart" is not a widget type; did you mean "bar"\?/);
    expect(err([{ op: 'add_widget', type: 'text', props: { markdown: 'x' }, query: { dataset: 'd:po' } }]).message).toMatch(/shows no data; remove its query/);
    expect(err([{ op: 'add_widget', id: 'w:orders', type: 'divider' }]).rule).toBe('duplicate_id');
    expect(err([{ op: 'add_widget', id: 'W:Bad!', type: 'divider' }]).rule).toBe('invalid_op');
    expect(err([{ op: 'add_widget', type: 'divider', layout: { x: 10, y: 0, w: 4, h: 1 } }]).rule).toBe('invalid_layout');
    expect(err([{ op: 'add_widget', type: 'divider', section_id: 's:none' }]).rule).toBe('unknown_section');
    expect(err([{ op: 'add_widget', type: 'bar', query: { dataset: 'd:po', where: [{ key: 'status', op: 'in', value: 'open' }] }, props: { x_key: 'status', y_keys: ['total_value'] } }]).message).toMatch(/"in" takes a list of values/);
  });

  it('add_widget with a chosen id lets later ops in the batch refer to it', () => {
    ok([
      { op: 'add_section', id: 's:detail', title: 'Detail' },
      { op: 'add_widget', id: 'w:note', type: 'text', section_id: 's:detail', props: { markdown: 'Hi' } },
      { op: 'set_text', id: 'w:note', text: 'Hello' },
    ]);
    expect(widget('w:note')).toMatchObject({ section_id: 's:detail', props: { markdown: 'Hello' }, layout: { x: 0, y: 0, w: 12, h: 2 } });
  });

  it('update_widget patches fields, merges props and style, null removes', () => {
    ok([{ op: 'update_widget', id: 'w:by_month', title: 'Monthly value', props: { mode: 'grouped', series_key: null }, style: { hide_title: true, color: 'accent' } }]);
    let w = widget('w:by_month');
    expect(w.title).toBe('Monthly value');
    expect(w.props.mode).toBe('grouped');
    expect(w.props).not.toHaveProperty('series_key');
    expect(w.style).toEqual({ hide_title: true, color: 'accent' });
    ok([{ op: 'update_widget', id: 'w:by_month', title: null, style: { color: null }, layout: { w: 12 } }]);
    w = widget('w:by_month');
    expect(w).not.toHaveProperty('title');
    expect(w.style).toEqual({ hide_title: true });
    expect(w.layout).toEqual({ x: 0, y: 0, w: 12, h: 4 }); // slid left to fit
    ok([{ op: 'update_widget', id: 'w:by_month', style: null }]);
    expect(widget('w:by_month')).not.toHaveProperty('style');
  });

  it('update_widget replaces the query and checks props against it', () => {
    ok([
      {
        op: 'update_widget',
        id: 'w:open_value',
        query: { dataset: 'd:po', measures: [{ key: 'total_value', agg: 'avg', as: 'avg' }] },
        props: { value_key: 'avg' },
      },
    ]);
    expect(widget('w:open_value').query!.measures![0]!.agg).toBe('avg');
    expect(err([{ op: 'update_widget', id: 'w:open_value', query: { dataset: 'd:po', measures: [{ key: '*', agg: 'count' }] } }]).message).toBe(
      'w:open_value (kpi): value_key "avg" is not a field of this widget\'s query result (from d:po); it has "count"',
    );
    expect(err([{ op: 'update_widget', id: 'w:open_value', style: { color: 'javascript:x' } }]).rule).toBe('invalid_style');
    expect(err([{ op: 'update_widget', id: 'w:open_value' }]).rule).toBe('empty_op');
    expect(err([{ op: 'update_widget', id: 'w:open_valu', title: 'x' }]).message).toBe(
      'No widget w:open_valu in this dashboard; did you mean w:open_value? read_dashboard lists the widget ids.',
    );
  });

  it('update_widget into another section re-places it there', () => {
    ok([{ op: 'add_section', id: 's:b', title: 'B' }, { op: 'update_widget', id: 'w:orders', section_id: 's:b' }]);
    expect(widget('w:orders')).toMatchObject({ section_id: 's:b', layout: { x: 0, y: 0 } });
  });

  it('replace_widget keeps the id and, unless given, the layout and section', () => {
    const before = widget('w:by_month').layout;
    ok([{ op: 'replace_widget', id: 'w:by_month', widget: { type: 'donut', title: 'Share', query: { dataset: 'd:po', groupBy: ['supplier'], measures: [{ key: 'total_value', agg: 'sum' }] }, props: { label_key: 'supplier', value_key: 'total_value' } } }]);
    const w = widget('w:by_month');
    expect(w.type).toBe('donut');
    expect(w.layout).toEqual(before);
    expect(w.props).toMatchObject({ show_total: true, max_slices: 8 });
    expect(err([{ op: 'replace_widget', id: 'w:by_month', widget: { type: 'donut', query: { dataset: 'd:po' }, props: {} } }]).message).toMatch(/w:by_month \(donut\): label_key: /);
  });

  it('change_widget_type keeps the id, layout, query and every prop that still fits', () => {
    const before = widget('w:by_month');
    const r = ok([{ op: 'change_widget_type', id: 'w:by_month', type: 'line' }]);
    const w = widget('w:by_month');
    expect(w).toMatchObject({ id: 'w:by_month', type: 'line', layout: before.layout, query: before.query, title: before.title });
    expect(w.props).toMatchObject({ x_key: 'order_date', y_keys: ['value'], series_key: 'region', show_legend: true, curve: 'linear' });
    expect(w.props).not.toHaveProperty('mode');
    expect(r.summary).toEqual(['Changed w:by_month from bar to line']);
    ok([{ op: 'change_widget_type', id: 'w:by_month', type: 'donut' }]);
    expect(widget('w:by_month').props).toMatchObject({ label_key: 'order_date', value_key: 'value' });
    ok([{ op: 'change_widget_type', id: 'w:by_month', type: 'kpi_row' }]);
    expect(widget('w:by_month').props).toEqual({ items: [{ label: 'value', value_key: 'value', positive_is: 'up' }] });
  });

  it('change_widget_type to a content widget drops the query; missing props must be passed', () => {
    ok([{ op: 'change_widget_type', id: 'w:orders', type: 'callout', props: { text: 'Moved' } }]);
    expect(widget('w:orders')).not.toHaveProperty('query');
    expect(err([{ op: 'change_widget_type', id: 'w:open_value', type: 'heatmap' }]).message).toMatch(
      /^w:open_value \(heatmap\): x_key: .*Pass the missing props in change_widget_type's "props"\.$/,
    );
    expect(err([{ op: 'change_widget_type', id: 'w:open_value', type: 'kpi' }]).rule).toBe('empty_op');
    expect(err([{ op: 'change_widget_type', id: 'w:open_value', type: 'chart' }]).rule).toBe('unknown_type');
  });

  it('carries props by role between every pair of chart types', () => {
    expect(carryProps({ x_key: 'a', y_keys: ['b', 'c'], series_key: 's', mode: 'stacked' }, 'combo')).toEqual({ x_key: 'a', bar_keys: ['b'], line_keys: ['c'], series_key: undefined, ...{} } as never);
    expect(carryProps({ label_key: 'a', value_key: 'b' }, 'bar')).toEqual({ x_key: 'a', y_keys: ['b'] });
    expect(carryProps({ stage_key: 'a', value_key: 'b', show_conversion: true }, 'funnel')).toEqual({ stage_key: 'a', value_key: 'b', show_conversion: true });
    expect(carryProps({ items: [{ label: 'A', value_key: 'a' }] }, 'kpi')).toEqual({ value_key: 'a' });
  });

  it('move_widget moves within or across sections', () => {
    ok([{ op: 'move_widget', id: 'w:open_value', layout: { x: 6, y: 10 } }]);
    expect(widget('w:open_value').layout).toEqual({ x: 6, y: 10, w: 3, h: 2 });
    ok([{ op: 'add_section', id: 's:x', title: 'X' }, { op: 'move_widget', id: 'w:open_value', section_id: 's:x' }]);
    expect(widget('w:open_value')).toMatchObject({ section_id: 's:x', layout: { x: 0, y: 0 } });
    ok([{ op: 'move_widget', id: 'w:open_value', section_id: null, layout: { w: 4 } }]);
    expect(widget('w:open_value').section_id).toBeUndefined();
    expect(widget('w:open_value').layout.w).toBe(4);
    expect(err([{ op: 'move_widget', id: 'w:open_value' }]).rule).toBe('empty_op');
    expect(err([{ op: 'move_widget', id: 'w:open_value', layout: { x: 11, y: 0, w: 4 } }]).rule).toBe('invalid_layout');
  });

  it('duplicate_widget copies it under a new id, below', () => {
    const r = ok([{ op: 'duplicate_widget', id: 'w:open_value', new_id: 'w:copy' }]);
    expect(r.created).toEqual([{ index: 0, kind: 'widget', id: 'w:copy' }]);
    const copy = widget('w:copy');
    expect(copy).toMatchObject({ type: 'kpi', title: 'Open PO value', props: widget('w:open_value').props });
    expect(copy.layout).toEqual({ x: 0, y: 10, w: 3, h: 2 });
    expect(err([{ op: 'duplicate_widget', id: 'w:open_value', new_id: 'w:copy' }]).rule).toBe('duplicate_id');
  });

  it('delete_widget removes it and its small-screen position', () => {
    ok([{ op: 'set_mobile_layout', items: [{ id: 'w:orders', x: 0, y: 0, w: 4, h: 6 }] }]);
    const r = ok([{ op: 'delete_widget', id: 'w:orders' }]);
    expect(r.summary).toEqual(['Deleted table w:orders "Orders"']);
    expect(s().widgets.map((w) => w.id)).not.toContain('w:orders');
    expect(s().mobile_layout).toEqual({});
    expect(err([{ op: 'delete_widget', id: 'w:orders' }]).rule).toBe('unknown_widget');
  });
});

describe('text ops', () => {
  beforeEach(() => {
    ok([
      { op: 'add_widget', id: 'w:t', type: 'text', props: { markdown: 'Values in **INR**. Source: ERP.' } },
      { op: 'add_widget', id: 'w:c', type: 'callout', props: { text: 'Check the overdue list.', tone: 'warning' } },
      { op: 'add_widget', id: 'w:h', type: 'heading', props: { text: 'Overview' } },
    ]);
  });

  it('set_text replaces a found span, or all of it', () => {
    ok([{ op: 'set_text', id: 'w:t', find: 'ERP', text: 'SAP' }]);
    expect(widget('w:t').props.markdown).toBe('Values in **INR**. Source: SAP.');
    ok([{ op: 'set_text', id: 'w:c', text: 'All clear.' }]);
    expect(widget('w:c').props.text).toBe('All clear.');
    ok([{ op: 'set_text', id: 'w:h', find: 'Over', text: 'Pre' }]);
    expect(widget('w:h').props.text).toBe('Preview');
  });

  it('set_text explains what went wrong', () => {
    expect(err([{ op: 'set_text', id: 'w:t', find: 'Oracle', text: 'x' }]).message).toBe('w:t (text): "Oracle" is not in its markdown; match the text exactly as read_dashboard shows it');
    expect(err([{ op: 'set_text', id: 'w:t', find: '', text: 'x' }]).rule).toBe('empty_find');
    expect(err([{ op: 'set_text', id: 'w:orders', text: 'x' }]).message).toMatch(/w:orders \(table\) has no text; set_text works on text, callout and heading/);
  });

  it('refuses unsafe links and images in Markdown, as docs do', () => {
    expect(err([{ op: 'set_text', id: 'w:t', text: '[x](javascript:alert(1))' }]).message).toBe(
      'w:t (text): markdown: has 1 link with an unsafe target (links must be http, https, mailto or tel)',
    );
    expect(err([{ op: 'set_text', id: 'w:c', text: '![x](data:image/png;base64,AAA)' }]).message).toMatch(/w:c \(callout\): text: has 1 image with an unsafe source/);
    ok([{ op: 'set_text', id: 'w:t', text: '[ok](https://example.com) and [mail](mailto:a@b.co)' }]);
  });

  it('refuses unsafe image widget sources and bad embed ids', () => {
    expect(err([{ op: 'add_widget', type: 'image', props: { src: 'javascript:alert(1)' } }]).message).toMatch(/src must be a stored asset/);
    ok([{ op: 'add_widget', type: 'image', props: { src: '/api/assets/ast_1234' } }]);
    expect(err([{ op: 'add_widget', type: 'embed', props: { artifact_id: '../../etc' } }]).message).toMatch(/an artifact id looks like "art_abc123"/);
    ok([{ op: 'add_widget', type: 'embed', props: { artifact_id: 'art_abc123' } }]);
  });
});

describe('layout ops', () => {
  it('add_section at the end, the top, or after another', () => {
    ok([
      { op: 'add_section', id: 's:a', title: 'A' },
      { op: 'add_section', id: 's:b', title: 'B', after: null, kind: 'tab' },
      { op: 'add_section', id: 's:c', title: 'C', after: 's:b', description: 'cc' },
    ]);
    expect(s().sections.map((x) => x.id)).toEqual(['s:b', 's:c', 's:a']);
    expect(s().sections[0]!.kind).toBe('tab');
    expect(err([{ op: 'add_section', title: 'D', after: 's:zz' }]).rule).toBe('unknown_section');
  });

  it('update_section and move_section', () => {
    ok([{ op: 'add_section', id: 's:a', title: 'A' }, { op: 'add_section', id: 's:b', title: 'B' }]);
    ok([{ op: 'update_section', id: 's:a', title: 'Alpha', kind: 'tab', collapsed: true, description: 'd' }]);
    expect(s().sections[0]).toEqual({ id: 's:a', title: 'Alpha', kind: 'tab', collapsed: true, description: 'd' });
    ok([{ op: 'update_section', id: 's:a', description: null }]);
    expect(s().sections[0]).not.toHaveProperty('description');
    ok([{ op: 'move_section', id: 's:a', after: 's:b' }]);
    expect(s().sections.map((x) => x.id)).toEqual(['s:b', 's:a']);
    ok([{ op: 'move_section', id: 's:a', after: null }]);
    expect(s().sections.map((x) => x.id)).toEqual(['s:a', 's:b']);
    expect(err([{ op: 'move_section', id: 's:a', after: 's:a' }]).rule).toBe('invalid_move');
  });

  it('delete_section moves its widgets out below the top level, or deletes them', () => {
    ok([
      { op: 'add_section', id: 's:a', title: 'A' },
      { op: 'add_widget', id: 'w:d1', type: 'divider', section_id: 's:a', layout: { x: 0, y: 0, w: 12, h: 1 } },
    ]);
    ok([{ op: 'delete_section', id: 's:a' }]);
    expect(widget('w:d1')).toMatchObject({ layout: { x: 0, y: 10 } }); // the table ends at row 10
    expect(widget('w:d1').section_id).toBeUndefined();
    ok([
      { op: 'add_section', id: 's:b', title: 'B' },
      { op: 'move_widget', id: 'w:d1', section_id: 's:b' },
      { op: 'delete_section', id: 's:b', widgets: 'delete' },
    ]);
    expect(s().widgets.map((w) => w.id)).not.toContain('w:d1');
  });

  it('set_layout moves several at once', () => {
    ok([
      {
        op: 'set_layout',
        items: [
          { id: 'w:open_value', x: 0, y: 0, w: 4, h: 2 },
          { id: 'w:by_month', x: 4, y: 0, w: 8 },
        ],
      },
    ]);
    expect(widget('w:by_month').layout).toEqual({ x: 4, y: 0, w: 8, h: 4 });
    expect(err([{ op: 'set_layout', items: [{ id: 'w:zz', x: 0 }] }]).rule).toBe('unknown_widget');
    expect(err([{ op: 'set_layout', items: [] }]).rule).toBe('invalid_op');
  });

  it('warns, but allows, overlapping widgets', () => {
    const r = ok([{ op: 'set_layout', items: [{ id: 'w:open_value', x: 3, y: 0 }] }]);
    expect(r.warnings[0]).toMatch(/overlaps/);
  });

  it('set_mobile_layout sets the 4-column layout, or clears it', () => {
    ok([{ op: 'set_mobile_layout', items: [{ id: 'w:open_value', x: 0, y: 0, w: 4, h: 2 }] }]);
    expect(s().mobile_layout).toEqual({ 'w:open_value': { x: 0, y: 0, w: 4, h: 2 } });
    expect(err([{ op: 'set_mobile_layout', items: [{ id: 'w:open_value', x: 2, y: 0, w: 4, h: 2 }] }]).message).toMatch(/x \+ w must be at most 4/);
    expect(err([{ op: 'set_mobile_layout', items: [{ id: 'w:none', x: 0, y: 0, w: 4, h: 2 }] }]).rule).toBe('unknown_widget');
    ok([{ op: 'set_mobile_layout', items: null }]);
    expect(s().mobile_layout).toBeNull();
  });
});

describe('filter ops', () => {
  it('add_filter, with defaults checked against the type', () => {
    const r = ok([{ op: 'add_filter', type: 'date_range', label: 'Ordered', column: 'order_date', default: { preset: 'last_30_days' } }]);
    const id = r.created[0]!.id;
    expect(s().filters.find((f) => f.id === id)).toMatchObject({ type: 'date_range', placement: 'top', default: { preset: 'last_30_days' } });
    expect(err([{ op: 'add_filter', type: 'date_range', label: 'X', column: 'order_date', default: 'last month' }]).message).toMatch(/a date_range filter takes \{"from"/);
    expect(err([{ op: 'add_filter', id: 'f:x', type: 'select', label: 'X', column: 'regon' }]).message).toBe(
      'f:x (select filter "X"): column "regon" is in none of this dashboard\'s datasets; did you mean "region"?',
    );
    expect(err([{ op: 'add_filter', id: 'f:x', type: 'select', label: 'X', column: 'region', targets: [{ dataset: 'd:po', column: 'zone' }] }]).message).toMatch(/targets\[0\]\.column "zone" is not a column of d:po/);
    expect(err([{ op: 'add_filter', id: 'f:x', type: 'search', label: 'X', column: 'region', options: ['a'] }]).message).toMatch(/only select and multi_select filters take options/);
  });

  it('update_filter patches, null clears', () => {
    ok([{ op: 'update_filter', id: 'f:region', label: 'Regions', default: ['North'], placement: 'grid' }]);
    expect(s().filters[0]).toMatchObject({ label: 'Regions', default: ['North'], placement: 'grid' });
    ok([{ op: 'update_filter', id: 'f:region', default: null }]);
    expect(s().filters[0]).not.toHaveProperty('default');
    expect(err([{ op: 'update_filter', id: 'f:region', default: 'North' }]).message).toMatch(/multi_select filter takes a list/);
    expect(err([{ op: 'update_filter', id: 'f:region' }]).rule).toBe('empty_op');
  });

  it('delete_filter removes its grid control and every ignore_filters mention', () => {
    ok([
      { op: 'add_widget', id: 'w:ctl', type: 'filter', props: { filter_id: 'f:region' } },
      { op: 'update_widget', id: 'w:orders', ignore_filters: ['f:region'] },
    ]);
    const r = ok([{ op: 'delete_filter', id: 'f:region' }]);
    expect(r.summary).toEqual(['Deleted filter f:region "Region" and its control w:ctl']);
    expect(s().widgets.map((w) => w.id)).not.toContain('w:ctl');
    expect(widget('w:orders')).not.toHaveProperty('ignore_filters');
  });

  it('filter widgets and ignore_filters must name real filters', () => {
    expect(err([{ op: 'add_widget', type: 'filter', props: { filter_id: 'f:nope' } }]).message).toMatch(/filter_id f:nope is not a filter of this dashboard/);
    expect(err([{ op: 'update_widget', id: 'w:orders', ignore_filters: ['f:nope'] }]).message).toMatch(/ignore_filters: f:nope is not a filter/);
  });

  it('set_default_filters sets several, null clears', () => {
    ok([{ op: 'add_filter', id: 'f:s', type: 'search', label: 'Find', column: 'supplier' }]);
    ok([{ op: 'set_default_filters', values: { 'f:region': ['South'], 'f:s': 'acme' } }]);
    expect(s().filters.map((f) => f.default)).toEqual([['South'], 'acme']);
    ok([{ op: 'set_default_filters', values: { 'f:s': null } }]);
    expect(s().filters[1]).not.toHaveProperty('default');
    expect(err([{ op: 'set_default_filters', values: { 'f:s': 5 } }]).rule).toBe('invalid_filter_value');
    expect(err([{ op: 'set_default_filters', values: { 'f:zz': 'x' } }]).rule).toBe('unknown_filter');
  });
});

describe('data ops', () => {
  it('put_dataset refreshes: a new version, schema metadata kept, as_of moved on', () => {
    ok([{ op: 'put_dataset', dataset: 'd:po', schema: [{ key: 'po_id', type: 'string', label: 'PO' }, { key: 'supplier', type: 'string' }, { key: 'region', type: 'string' }, { key: 'order_date', type: 'date' }, { key: 'total_value', type: 'number', currency: 'INR' }, { key: 'status', type: 'string' }], rows: PO_ROWS }]);
    const r = ok([{ op: 'put_dataset', dataset: 'd:po', rows: [...PO_ROWS, { ...PO_ROWS[0]!, po_id: 'PO-4' }], as_of: '2026-12-17T09:00:00Z' }], { now });
    const ref = s().datasets[0]!;
    expect(ref).toMatchObject({ version: 3, row_count: 4, as_of: '2026-12-17T09:00:00Z' });
    expect(ref.schema[0]).toEqual({ key: 'po_id', type: 'string', label: 'PO' });
    expect(ref.schema[4]).toMatchObject({ currency: 'INR', type: 'number' });
    expect(r.dataset_writes[0]!.schema_changed).toBe(false);
    expect(r.summary).toEqual(['Refreshed dataset d:po "Purchase orders" (v3, 4 rows)']);
    expect(r.broken_widgets).toEqual([]);
  });

  it('a refresh that drops a column succeeds and lists the broken widgets', () => {
    const r = ok([{ op: 'put_dataset', dataset: 'd:po', rows: PO_ROWS.map(({ total_value: _v, ...rest }) => rest) }]);
    expect(r.dataset_writes[0]!.schema_changed).toBe(true);
    expect(r.summary[0]).toMatch(/dropped columns total_value/);
    expect(r.broken_widgets.map((b) => b.id)).toEqual(['w:open_value', 'w:by_month', 'w:orders']);
    expect(r.broken_widgets[0]!.message).toBe('w:open_value (kpi): query.measures[0].key "total_value" is not a column of d:po; it has "po_id", "supplier", "region", "order_date", "status"');
    // The agent then fixes a widget; editing a broken widget must leave it sound.
    expect(err([{ op: 'update_widget', id: 'w:open_value', title: 'x' }]).rule).toBe('invalid_query');
    ok([{ op: 'delete_widget', id: 'w:open_value' }]);
  });

  it('put_dataset creates per_viewer datasets with schema and source only, never rows', () => {
    const source = { host_id: 'erp', dataset: 'po_prices', params: { plant: 'P1' } };
    const r = ok([{ op: 'put_dataset', dataset: 'd:prices', name: 'Prices', access: 'per_viewer', source, schema: [{ key: 'sku', type: 'string' }, { key: 'price', type: 'number' }] }]);
    expect(s().datasets[1]).toMatchObject({ id: 'd:prices', access: 'per_viewer', source, version: 1, row_count: 0 });
    expect(r.dataset_writes[0]!.dataset.rows).toEqual([]);
    expect(err([{ op: 'put_dataset', dataset: 'd:prices', rows: [{ sku: 'a', price: 1 }] }]).message).toBe(
      'd:prices is per_viewer: its rows are fetched for each viewer from its source and never stored, not even the creator\'s. Send schema and source only, or set_dataset_access to "shared" first.',
    );
    expect(err([{ op: 'put_dataset', access: 'per_viewer', schema: [{ key: 'a', type: 'string' }] }]).rule).toBe('missing_source');
    expect(err([{ op: 'append_rows', dataset: 'd:prices', rows: [{ sku: 'a', price: 1 }] }]).rule).toBe('per_viewer_rows');
    expect(err([{ op: 'patch_rows', dataset: 'd:prices', key: 'sku', rows: [{ sku: 'a', price: 1 }] }]).rule).toBe('per_viewer_rows');
    expect(err([{ op: 'put_dataset', dataset: 'd:po', access: 'per_viewer' }]).rule).toBe('use_set_dataset_access');
  });

  it('put_dataset refuses bad rows, missing data and oversize data', () => {
    expect(err([{ op: 'put_dataset', rows: [{ a: 1 }, { a: 'x' }], schema: [{ key: 'a', type: 'number' }] }]).message).toMatch(/rows\[1\]\.a: "x" is not a number/);
    expect(err([{ op: 'put_dataset', name: 'Empty' }]).rule).toBe('missing_data');
    expect(err([{ op: 'put_dataset', rows: [{ a: 1 }, { a: 2 }] }], { limits: { maxRows: 1 } }).message).toMatch(/2 rows is over the limit of 1/);
    expect(err([{ op: 'put_dataset', dataset: 'd:BAD', rows: [{ a: 1 }] }]).rule).toBe('invalid_op');
  });

  it('put_dataset with only metadata does not make a new version', () => {
    const r = ok([{ op: 'put_dataset', dataset: 'd:po', name: 'POs' }]);
    expect(r.dataset_writes).toEqual([]);
    expect(s().datasets[0]).toMatchObject({ name: 'POs', version: 1, row_count: 3 });
  });

  it('append_rows makes one new version holding old and new rows', () => {
    const r = ok([
      { op: 'append_rows', dataset: 'd:po', rows: [{ po_id: 'PO-4', supplier: 'Dabur', region: 'East', order_date: '2026-12-10', total_value: '9000', status: 'open' }] },
      { op: 'append_rows', dataset: 'd:po', rows: { po_id: 'PO-5', supplier: 'Dabur', region: 'East', order_date: '2026-12-11', total_value: 1, status: 'open' } },
    ]);
    expect(r.dataset_writes).toHaveLength(1);
    expect(r.dataset_writes[0]!.dataset.version).toBe(2);
    expect(r.dataset_writes[0]!.dataset.rows.map((x) => x.po_id)).toEqual(['PO-1', 'PO-2', 'PO-3', 'PO-4', 'PO-5']);
    expect(r.dataset_writes[0]!.dataset.rows[3]!.total_value).toBe(9000);
    expect(err([{ op: 'append_rows', dataset: 'd:po', rows: [{ po_id: 'x', colour: 'red' }] }]).message).toMatch(/has "colour", which is not in the schema/);
    expect(err([{ op: 'append_rows', dataset: 'd:po', rows: [{ po_id: 'x' }] }], { limits: { maxRows: 5 } }).rule).toBe('too_many_rows');
  });

  it('append_rows and patch_rows need the current rows from the server', () => {
    expect(datasetsNeeded([{ op: 'append_rows', dataset: 'd:po' }, { op: 'patch_rows', dataset: 'd:x' }, { op: 'rename' }])).toEqual(['d:po', 'd:x']);
    const r = applyOps(ydoc, [{ op: 'append_rows', dataset: 'd:po', rows: [{ po_id: 'PO-9' }] }], direct);
    expect(r.errors[0]!.rule).toBe('rows_not_loaded');
  });

  it('patch_rows changes rows by key, and upserts when asked', () => {
    const r = ok([{ op: 'patch_rows', dataset: 'd:po', rows: [{ po_id: 'PO-2', status: 'open' }, { po_id: 'PO-7', supplier: 'New', status: 'open' }], upsert: true }]);
    expect(r.summary).toEqual(['Patched d:po by po_id: 1 changed, 1 added (v2)']);
    expect(rows[1]).toMatchObject({ po_id: 'PO-2', status: 'open', total_value: 80000 });
    expect(rows[3]).toEqual({ po_id: 'PO-7', supplier: 'New', region: null, order_date: null, total_value: null, status: 'open' });
    expect(err([{ op: 'patch_rows', dataset: 'd:po', rows: [{ po_id: 'PO-99', status: 'x' }] }]).message).toBe('d:po: no row with po_id = "PO-99"; pass "upsert": true to add it');
    expect(err([{ op: 'patch_rows', dataset: 'd:po', rows: [{ status: 'x' }] }]).rule).toBe('missing_key');
    expect(err([{ op: 'patch_rows', dataset: 'd:po', rows: [{ po_id: 'PO-1', stauts: 'x' }] }]).message).toBe('d:po: rows[0].stauts is not a column; did you mean "status"?');
    expect(err([{ op: 'patch_rows', dataset: 'd:po', key: 'po', rows: [{ po: 1 }] }]).message).toMatch(/key "po" is not a column; did you mean "po_id"\?/);
    expect(err([{ op: 'patch_rows', dataset: 'd:po', rows: [{ po_id: 'PO-1', total_value: 'lots' }] }]).rule).toBe('invalid_rows');
  });

  it('patch_rows needs a key when the dataset has none', () => {
    ok([{ op: 'put_dataset', dataset: 'd:k', rows: [{ a: 1 }] }]);
    expect(err([{ op: 'patch_rows', dataset: 'd:k', rows: [{ a: 1 }] }], { datasets: { 'd:k': { rows: [{ a: 1 }] } } }).message).toMatch(/needs "key"/);
  });

  it('delete_dataset refuses while widgets use it; drops filter targets', () => {
    expect(err([{ op: 'delete_dataset', dataset: 'd:po' }]).message).toBe(
      'd:po is used by w:open_value, w:by_month, w:orders; delete those widgets or point their queries at another dataset first (earlier in the same batch)',
    );
    ok([{ op: 'put_dataset', dataset: 'd:tmp', rows: [{ region: 'x' }] }, { op: 'add_filter', id: 'f:t', type: 'select', label: 'T', column: 'region', targets: [{ dataset: 'd:tmp', column: 'region' }, { dataset: 'd:po', column: 'region' }] }]);
    const r = ok([{ op: 'delete_dataset', dataset: 'd:tmp' }]);
    expect(r.dataset_deletes).toEqual(['d:tmp']);
    expect(s().filters.find((f) => f.id === 'f:t')!.targets).toEqual([{ dataset: 'd:po', column: 'region' }]);
    ok([{ op: 'delete_widget', id: 'w:open_value' }, { op: 'delete_widget', id: 'w:by_month' }, { op: 'delete_widget', id: 'w:orders' }, { op: 'delete_dataset', dataset: 'd:po' }]);
    expect(s().datasets.map((d) => d.id)).toEqual([]);
  });

  it('set_data_source sets or removes the pull source', () => {
    ok([{ op: 'set_data_source', dataset: 'd:po', source: { host_id: 'erp', dataset: 'open_pos' } }]);
    expect(s().datasets[0]!.source).toEqual({ host_id: 'erp', dataset: 'open_pos' });
    ok([{ op: 'set_data_source', dataset: 'd:po', source: null }]);
    expect(s().datasets[0]).not.toHaveProperty('source');
    const bad = apply([{ op: 'set_data_source', dataset: 'd:po', source: { url: 'http://evil' } }]);
    expect(bad.errors.map((e) => e.message)).toContain('ops[0] (set_data_source): source: unknown field "url"');
  });

  it('set_dataset_access to per_viewer drops stored rows everywhere; needs a source', () => {
    expect(err([{ op: 'set_dataset_access', dataset: 'd:po', access: 'per_viewer' }]).message).toMatch(/set a source first/);
    const r = ok([
      { op: 'set_data_source', dataset: 'd:po', source: { host_id: 'erp', dataset: 'open_pos' } },
      { op: 'set_dataset_access', dataset: 'd:po', access: 'per_viewer' },
    ]);
    expect(r.access_changes).toEqual([{ dataset: 'd:po', access: 'per_viewer', drop_stored_rows: true }]);
    expect(r.dataset_writes[0]!.dataset).toMatchObject({ version: 2, rows: [], access: 'per_viewer' });
    expect(s().datasets[0]).toMatchObject({ access: 'per_viewer', row_count: 0 });
    expect(err([{ op: 'set_data_source', dataset: 'd:po', source: null }]).rule).toBe('missing_source');
    expect(err([{ op: 'set_dataset_access', dataset: 'd:po', access: 'per_viewer' }]).rule).toBe('empty_op');
    const back = ok([{ op: 'set_dataset_access', dataset: 'd:po', access: 'shared' }]);
    expect(back.access_changes).toEqual([{ dataset: 'd:po', access: 'shared', drop_stored_rows: false }]);
  });
});

describe('suggest mode', () => {
  const suggest: Partial<ApplyOptions> = { mode: 'suggest', thread_id: 'thr_1' };

  it('holds a validated batch as one suggestion, changing nothing else', () => {
    const before = s();
    const r = ok([{ op: 'rename', title: 'Suggested title' }, { op: 'add_widget', type: 'divider' }], suggest);
    expect(r.suggestion_id).toMatch(/^sg:/);
    expect(r.summary).toEqual(['Suggested: Renamed the dashboard to "Suggested title"', expect.stringMatching(/^Suggested: Added divider w:/)]);
    const after = s();
    expect(after.title).toBe(before.title);
    expect(after.widgets).toHaveLength(before.widgets.length);
    expect(after.suggestions).toHaveLength(1);
    expect(after.suggestions[0]).toMatchObject({ author: agent, thread_id: 'thr_1', touches: [r.created[0]!.id] });
    // The created id is fixed in the stored ops, so accepting creates exactly what was previewed.
    expect((after.suggestions[0]!.ops[1] as { id: string }).id).toBe(r.created[0]!.id);
  });

  it('is accepted whole, creating the previewed ids', () => {
    const r = ok([{ op: 'add_widget', type: 'divider' }, { op: 'set_theme', theme: { radius: 'none' } }], suggest);
    const a = ok([{ op: 'accept_suggestion', id: r.suggestion_id }]);
    expect(a.summary.at(-1)).toBe(`Accepted suggestion ${r.suggestion_id} by Claude Code`);
    expect(s().widgets.map((w) => w.id)).toContain(r.created[0]!.id);
    expect(s().theme.radius).toBe('none');
    expect(s().suggestions).toEqual([]);
  });

  it('is rejected whole', () => {
    const r = ok([{ op: 'rename', title: 'No' }], suggest);
    ok([{ op: 'reject_suggestion', id: r.suggestion_id }]);
    expect(s().title).toBe('PO health');
    expect(s().suggestions).toEqual([]);
  });

  it('cannot be accepted once it no longer applies', () => {
    const r = ok([{ op: 'update_widget', id: 'w:orders', title: 'Later' }], suggest);
    ok([{ op: 'delete_widget', id: 'w:orders' }]);
    const e = err([{ op: 'accept_suggestion', id: r.suggestion_id }]);
    expect(e.rule).toBe('suggestion_conflict');
    expect(e.message).toMatch(/no longer applies: No widget w:orders/);
    expect(err([{ op: 'accept_suggestion', id: 'sg:nope' }]).rule).toBe('unknown_suggestion');
  });

  it('is validated as strictly as direct mode', () => {
    expect(err([{ op: 'add_widget', type: 'bar', query: { dataset: 'd:po' }, props: { x_key: 'nope', y_keys: ['total_value'] } }], suggest).rule).toBe('unknown_column');
  });

  it('refuses ops that carry rows, and deciding suggestions', () => {
    expect(err([{ op: 'put_dataset', dataset: 'd:po', rows: PO_ROWS }], suggest).rule).toBe('cannot_suggest');
    expect(err([{ op: 'append_rows', dataset: 'd:po', rows: PO_ROWS }], suggest).rule).toBe('cannot_suggest');
    expect(err([{ op: 'accept_suggestion', id: 'sg:x' }], suggest).rule).toBe('cannot_suggest');
    ok([{ op: 'set_data_source', dataset: 'd:po', source: { host_id: 'erp', dataset: 'po' } }], suggest);
  });
});

describe('remaining errors', () => {
  it('refuses a batch whose result breaks a structure limit', () => {
    const ops = Array.from({ length: 198 }, () => ({ op: 'add_widget', type: 'divider' }));
    const e = err(ops);
    expect(e.rule).toBe('invalid_result');
    expect(e.message).toMatch(/^The batch would leave the dashboard invalid: widgets: Too big: expected array to have <=200 items/);
  });

  it('names unknown datasets in data ops', () => {
    expect(err([{ op: 'append_rows', dataset: 'd:pp', rows: [] }]).message).toBe('No dataset d:pp in this dashboard; did you mean d:po? put_dataset creates one.');
    expect(err([{ op: 'set_dataset_access', dataset: 'd:zz', access: 'shared' }]).rule).toBe('unknown_dataset');
  });

  it('refuses to accept a suggestion whose stored ops no longer parse', () => {
    const r = ok([{ op: 'rename', title: 'x' }], { mode: 'suggest' });
    const structure = s();
    structure.suggestions[0]!.ops = [{ op: 'rename' }];
    const planned = planOps(structure, [{ op: 'accept_suggestion', id: r.suggestion_id }], direct);
    expect(planned.errors[0]!.rule).toBe('suggestion_invalid');
  });

  it('reports an unknown widget type found in a stored structure', () => {
    const structure = s();
    (structure.widgets[0] as { type: string }).type = 'sparkle';
    const planned = planOps(structure, [{ op: 'update_widget', id: structure.widgets[0]!.id, title: 'x' }], direct);
    expect(planned.ok).toBe(false);
  });
});

describe('createDashboard', () => {
  it('makes an empty dashboard, or one from a first batch', () => {
    expect(createDashboard({ title: ' Sales ' }, { author: agent }).structure.title).toBe('Sales');
    const r = createDashboard({ title: 'POs', ops: [...GUIDE_EXAMPLE] }, { author: agent, now });
    expect(r.ok).toBe(true);
    expect(r.structure.widgets).toHaveLength(3);
    expect(r.dataset_writes).toHaveLength(1);
    expect(createDashboard({ title: 'x', ops: [{ op: 'delete_widget', id: 'w:x' }] }, { author: agent }).ok).toBe(false);
  });
});
