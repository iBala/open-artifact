/**
 * A realistic dashboard for the dev page, the tests and the benchmark:
 * purchase orders with every v1 core widget, every filter type, a section,
 * tabs and one v1.1 widget. Built with the package's own createDashboard, so
 * it is exactly what an agent's first batch would produce.
 */

import { createDashboard, type DashboardStructure } from '@open-artifact/dashboard';
import type { Row } from '@open-artifact/dashboard/engine';

const REGIONS = ['North', 'South', 'East', 'West'];
const SUPPLIERS = ['Acme Metals', 'Birla Polymers', 'Coastal Freight', 'Deccan Textiles', 'Everest Chemicals', 'Fortune Foods', 'Ganga Paper', 'Himalaya Glass', 'Indus Tools', 'Jaipur Ceramics', 'Kaveri Pumps', 'Lotus Packaging'];
const STATUSES = ['open', 'approved', 'received', 'closed', 'cancelled'];

/** A small seeded random generator (mulberry32), so the rows are the same every run. */
function random(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function purchaseOrders(count: number, seed = 7): Row[] {
  const r = random(seed);
  const start = Date.UTC(2025, 0, 1);
  const span = Date.UTC(2026, 11, 15) - start;
  const rows: Row[] = [];
  for (let i = 0; i < count; i++) {
    const supplier = SUPPLIERS[Math.floor(r() * SUPPLIERS.length)]!;
    const date = new Date(start + Math.floor(r() * span));
    rows.push({
      po_id: `PO-${String(10000 + i)}`,
      supplier,
      region: REGIONS[Math.floor(r() * REGIONS.length)]!,
      status: STATUSES[Math.floor(r() * STATUSES.length)]!,
      order_date: date.toISOString().slice(0, 10),
      total_value: Math.round(5_000 + r() * r() * 2_000_000),
      lines: 1 + Math.floor(r() * 20),
      link: `https://erp.example.com/po/${10000 + i}`,
    });
  }
  return rows;
}

export interface Fixture {
  structure: DashboardStructure;
  rows: Row[];
}

export function purchaseOrderDashboard(count = 2_000, options: { asOf?: string } = {}): Fixture {
  const rows = purchaseOrders(count);
  const result = createDashboard(
    {
      title: 'Purchase orders',
      ops: [
        { op: 'set_meta', description: 'Open and recent purchase orders by supplier and region.' },
        { op: 'put_dataset', dataset: 'd:po', name: 'Purchase orders', key: 'po_id', rows, as_of: options.asOf ?? '2026-12-17T09:30:00Z' },
        { op: 'add_filter', id: 'f:region', type: 'multi_select', label: 'Region', column: 'region' },
        { op: 'add_filter', id: 'f:status', type: 'select', label: 'Status', column: 'status' },
        { op: 'add_filter', id: 'f:date', type: 'date_range', label: 'Order date', column: 'order_date' },
        { op: 'add_filter', id: 'f:supplier', type: 'search', label: 'Supplier', column: 'supplier' },
        { op: 'add_filter', id: 'f:value', type: 'number_range', label: 'Value', column: 'total_value', placement: 'grid' },
        {
          op: 'add_widget',
          id: 'w:open_value',
          type: 'kpi',
          title: 'Open PO value',
          layout: { x: 0, y: 0, w: 3, h: 2 },
          query: { dataset: 'd:po', where: [{ key: 'status', op: 'eq', value: 'open' }], measures: [{ key: 'total_value', agg: 'sum' }] },
          props: { value_key: 'total_value' },
          style: { number_format: { style: 'currency', currency: 'INR', compact: true } },
        },
        {
          op: 'add_widget',
          id: 'w:monthly_kpi',
          type: 'kpi',
          title: 'Orders this month',
          layout: { x: 3, y: 0, w: 3, h: 2 },
          query: { dataset: 'd:po', groupBy: ['order_date:month'], measures: [{ key: '*', agg: 'count', as: 'orders' }], sort: [{ key: 'order_date', dir: 'asc' }] },
          props: { value_key: 'orders', x_key: 'order_date' },
        },
        {
          op: 'add_widget',
          id: 'w:totals',
          type: 'kpi_row',
          layout: { x: 6, y: 0, w: 6, h: 2 },
          query: { dataset: 'd:po', measures: [{ key: '*', agg: 'count', as: 'orders' }, { key: 'total_value', agg: 'sum', as: 'value' }, { key: 'total_value', agg: 'avg', as: 'avg_value' }] },
          props: {
            items: [
              { label: 'Orders', value_key: 'orders' },
              { label: 'Value', value_key: 'value', format: { style: 'currency', currency: 'INR', compact: true } },
              { label: 'Average order', value_key: 'avg_value', format: { style: 'currency', currency: 'INR', compact: true } },
            ],
          },
        },
        {
          op: 'add_widget',
          id: 'w:by_month',
          type: 'bar',
          title: 'Value by month and region',
          layout: { x: 0, y: 2, w: 8, h: 5 },
          query: { dataset: 'd:po', groupBy: ['order_date:month', 'region'], measures: [{ key: 'total_value', agg: 'sum', as: 'value' }], sort: [{ key: 'order_date', dir: 'asc' }] },
          props: { x_key: 'order_date', y_keys: ['value'], series_key: 'region', mode: 'stacked' },
          style: { number_format: { style: 'currency', currency: 'INR', compact: true } },
        },
        {
          op: 'add_widget',
          id: 'w:status',
          type: 'donut',
          title: 'Orders by status',
          layout: { x: 8, y: 2, w: 4, h: 5 },
          query: { dataset: 'd:po', groupBy: ['status'], measures: [{ key: '*', agg: 'count', as: 'orders' }] },
          props: { label_key: 'status', value_key: 'orders' },
        },
        { op: 'add_widget', id: 'w:value_filter', type: 'filter', layout: { x: 0, y: 7, w: 4, h: 1 }, props: { filter_id: 'f:value' } },
        {
          op: 'add_widget',
          id: 'w:note',
          type: 'callout',
          layout: { x: 4, y: 7, w: 8, h: 1 },
          props: { text: 'Values are **before tax**. Cancelled orders are included unless you filter them out.', tone: 'warning' },
        },
        { op: 'add_section', id: 's:analysis', title: 'Suppliers', kind: 'tab' },
        { op: 'add_section', id: 's:trend', title: 'Trend', kind: 'tab' },
        { op: 'add_section', id: 's:detail', title: 'Detail', kind: 'section', description: 'Every order that matches the filters.' },
        {
          op: 'add_widget',
          id: 'w:top_suppliers',
          type: 'bar',
          title: 'Top suppliers',
          section_id: 's:analysis',
          layout: { x: 0, y: 0, w: 6, h: 5 },
          query: { dataset: 'd:po', groupBy: ['supplier'], measures: [{ key: 'total_value', agg: 'sum', as: 'value' }], sort: [{ key: 'value', dir: 'desc' }], limit: 10 },
          props: { x_key: 'supplier', y_keys: ['value'], orientation: 'horizontal', show_values: true },
          style: { number_format: { style: 'currency', currency: 'INR', compact: true } },
        },
        {
          op: 'add_widget',
          id: 'w:supplier_lines',
          type: 'bar',
          title: 'Lines and orders by region',
          section_id: 's:analysis',
          layout: { x: 6, y: 0, w: 6, h: 5 },
          query: { dataset: 'd:po', groupBy: ['region'], measures: [{ key: 'lines', agg: 'sum' }, { key: '*', agg: 'count', as: 'orders' }] },
          props: { x_key: 'region', y_keys: ['lines', 'orders'], mode: 'grouped' },
        },
        { op: 'add_widget', id: 'w:funnel', type: 'funnel', title: 'Order pipeline', section_id: 's:analysis', layout: { x: 0, y: 5, w: 12, h: 2 }, query: { dataset: 'd:po', groupBy: ['status'], measures: [{ key: '*', agg: 'count', as: 'orders' }] }, props: { stage_key: 'status', value_key: 'orders' } },
        {
          op: 'add_widget',
          id: 'w:trend',
          type: 'line',
          title: 'Weekly value',
          section_id: 's:trend',
          layout: { x: 0, y: 0, w: 6, h: 5 },
          query: { dataset: 'd:po', groupBy: ['order_date:week'], measures: [{ key: 'total_value', agg: 'sum', as: 'value' }], sort: [{ key: 'order_date', dir: 'asc' }] },
          props: { x_key: 'order_date', y_keys: ['value'], curve: 'smooth' },
          style: { number_format: { style: 'currency', currency: 'INR', compact: true } },
        },
        {
          op: 'add_widget',
          id: 'w:area',
          type: 'area',
          title: 'Value by region',
          section_id: 's:trend',
          layout: { x: 6, y: 0, w: 6, h: 5 },
          query: { dataset: 'd:po', groupBy: ['order_date:month', 'region'], measures: [{ key: 'total_value', agg: 'sum', as: 'value' }], sort: [{ key: 'order_date', dir: 'asc' }] },
          props: { x_key: 'order_date', y_keys: ['value'], series_key: 'region' },
          style: { number_format: { style: 'currency', currency: 'INR', compact: true } },
        },
        { op: 'add_widget', id: 'w:heading', type: 'heading', section_id: 's:detail', layout: { x: 0, y: 0, w: 12, h: 1 }, props: { text: 'Orders', level: 2 } },
        {
          op: 'add_widget',
          id: 'w:orders',
          type: 'table',
          title: 'Orders',
          section_id: 's:detail',
          layout: { x: 0, y: 1, w: 12, h: 8 },
          query: { dataset: 'd:po', sort: [{ key: 'total_value', dir: 'desc' }] },
          props: {
            page_size: 50,
            columns: [
              { key: 'link', kind: 'link', link_label_key: 'po_id', label: 'PO' },
              { key: 'supplier' },
              { key: 'region' },
              { key: 'order_date', label: 'Ordered' },
              { key: 'total_value', label: 'Value', kind: 'bar', format: { style: 'currency', currency: 'INR' } },
              { key: 'status', kind: 'badge', badge_colors: { open: 'warning', approved: 'accent', received: 'positive', closed: 'muted', cancelled: 'negative' } },
            ],
            conditional_formats: [{ key: 'total_value', op: 'gte', value: 1_000_000, color: 'negative' }],
          },
        },
        { op: 'add_widget', id: 'w:divider', type: 'divider', section_id: 's:detail', layout: { x: 0, y: 9, w: 12, h: 1 }, props: {} },
        {
          op: 'add_widget',
          id: 'w:notes',
          type: 'text',
          section_id: 's:detail',
          layout: { x: 0, y: 10, w: 8, h: 3 },
          props: { markdown: '## How to read this\n\n- **Open** orders are waiting for approval.\n- Values are in INR. See the [procurement policy](https://example.com/policy).' },
        },
        { op: 'add_widget', id: 'w:embed', type: 'embed', section_id: 's:detail', layout: { x: 8, y: 10, w: 4, h: 3 }, props: { artifact_id: 'art_policy01' } },
      ],
    },
    { author: { id: 'u:dev', kind: 'user', name: 'Dev' }, now: new Date('2026-12-17T10:00:00Z') },
  );
  if (!result.ok) throw new Error(`fixture: ${result.errors.map((e) => e.message).join('; ')}`);
  // The rows as stored (coerced to the schema), not the input.
  const stored = result.dataset_writes.find((w) => w.dataset.id === 'd:po')?.dataset.rows ?? rows;
  return { structure: result.structure, rows: stored };
}
