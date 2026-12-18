/**
 * What dashboard_guide returns: how to build a dashboard with operations, the
 * widget catalogue as JSON Schema (generated from the same Zod schemas that
 * validate), which widget suits which shape of data, the query language,
 * theme tokens and limits.
 *
 * GUIDE_EXAMPLE is applied in a test, so the guide cannot teach a batch the
 * validator refuses.
 */

import { z } from 'zod';
import { DEFAULT_DATASET_LIMITS } from './dataset.js';
import { thousands } from './format.js';
import { MAX_OPS_PER_BATCH, DashboardOp } from './ops.js';
import { DEFAULT_MAX_GROUPS, SERVER_QUERY_BUDGET_MS } from './query.js';
import {
  AGGREGATIONS,
  Column,
  Condition,
  CONDITION_OPS,
  DATE_PRESETS,
  DEFAULT_THEME,
  Filter,
  Format,
  GRID_COLUMNS,
  MOBILE_COLUMNS,
  Query,
  ThemeOverride,
  TIME_GRAINS,
} from './schema.js';
import { STRUCTURE_LIMITS } from './structure.js';
import { WIDGET_INFO, WIDGET_PROPS, WIDGET_TYPES, WidgetStyle, type WidgetType } from './widgets.js';

type JsonSchema = Record<string, unknown>;

function jsonSchema(schema: z.ZodType): JsonSchema {
  const out = z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any' }) as JsonSchema;
  delete out.$schema;
  return out;
}

/**
 * JSON Schema for one op (a oneOf over every op), for edit_dashboard's MCP
 * inputSchema and the OpenAPI document. Not part of the guide, which would
 * otherwise repeat it.
 */
export function opJsonSchema(): JsonSchema {
  return jsonSchema(DashboardOp);
}

/** A whole first batch: a dataset, a filter, a KPI, a chart and a table. Tested. */
export const GUIDE_EXAMPLE = [
  {
    op: 'put_dataset',
    dataset: 'd:po',
    name: 'Purchase orders',
    key: 'po_id',
    rows: [
      { po_id: 'PO-1', supplier: 'Acme', region: 'North', order_date: '2026-11-03', total_value: 120000, status: 'open' },
      { po_id: 'PO-2', supplier: 'Birla', region: 'South', order_date: '2026-11-17', total_value: 80000, status: 'closed' },
      { po_id: 'PO-3', supplier: 'Acme', region: 'South', order_date: '2026-12-02', total_value: 45000, status: 'open' },
    ],
  },
  { op: 'add_filter', id: 'f:region', type: 'multi_select', label: 'Region', column: 'region' },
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
    id: 'w:by_month',
    type: 'bar',
    title: 'Value by month',
    query: {
      dataset: 'd:po',
      groupBy: ['order_date:month', 'region'],
      measures: [{ key: 'total_value', agg: 'sum', as: 'value' }],
      sort: [{ key: 'order_date', dir: 'asc' }],
    },
    props: { x_key: 'order_date', y_keys: ['value'], series_key: 'region', mode: 'stacked' },
  },
  {
    op: 'add_widget',
    id: 'w:orders',
    type: 'table',
    title: 'Orders',
    query: { dataset: 'd:po', sort: [{ key: 'total_value', dir: 'desc' }] },
    props: { columns: [{ key: 'po_id' }, { key: 'supplier' }, { key: 'total_value', format: { style: 'currency', currency: 'INR' } }, { key: 'status', kind: 'badge', badge_colors: { open: 'warning', closed: 'positive' } }] },
  },
] as const;

const CHOOSING = `## Choosing a widget by the shape of the data
- One number (a total, a count): **kpi**. Several totals from one row: **kpi_row**.
- A number over time: **kpi** on a time series (sorted by date) shows the latest value, its change and a sparkline.
- A measure across categories: **bar** (horizontal when labels are long or the list is ranked; up to ~20 bars).
- A trend over time: **line**; parts of a total over time: **area** (stacked).
- Shares of one total with 2–8 parts: **donut**. More parts: a bar.
- Rows people act on: **table** (link and badge columns, conditional formats).
- Two measures per item: **scatter** (v1.1). Two dimensions: **heatmap** or **pivot** (v1.1). Stages: **funnel** (v1.1).
- Volume and a rate together: **combo** (v1.1). Progress to a target: **progress** or **gauge** (v1.1).
- Words: **text** (extended Markdown), **callout**, **heading**, **divider**. Another artifact: **embed**.
v1.1 widgets are accepted and stored today; their renderers ship next.`;

const QUERY_TEXT = `## The query language
Each data widget has a query over one dataset. It runs after the dashboard's filters, in this order:
where → groupBy + measures → computed → sort → limit.
\`\`\`json
{ "dataset": "d:po",
  "where": [{ "key": "status", "op": "eq", "value": "open" }],
  "groupBy": ["order_date:month", "supplier"],
  "measures": [{ "key": "total_value", "agg": "sum", "as": "value" }, { "key": "*", "agg": "count", "as": "orders" }],
  "computed": [{ "as": "avg_order", "expr": "value / orders" }],
  "sort": [{ "key": "value", "dir": "desc" }],
  "limit": 10 }
\`\`\`
- where ops: ${CONDITION_OPS.join(', ')}. \`in\`/\`not_in\` take a list, \`between\` takes [low, high]; \`contains\` and \`starts_with\` ignore case.
- Aggregations: ${AGGREGATIONS.join(', ')}. \`{"key": "*", "agg": "count"}\` counts rows. A measure's field is its \`as\`, else its key.
- groupBy may bucket a date column: \`"order_date:month"\` (${TIME_GRAINS.join(', ')}); the bucket ("2026-03", "2026-Q1", or the Monday of the week) comes back under "order_date".
- Without groupBy and measures the query returns the filtered rows as they are, so a host that aggregates itself can send ready-made rows.
- computed.expr: + - * / %, comparisons (= != < <= > >=), and/or/not, parentheses, numbers, 'text', true/false/null and field names ("quoted" or \`backticked\` if they hold spaces). No function calls. Null in gives null out; dividing by zero gives null.
- Guards: at most ${thousands(DEFAULT_MAX_GROUPS)} groups per query and ${SERVER_QUERY_BUDGET_MS} ms of work on the server. Group by coarser buckets or filter first.
- Widget props name fields of the query's **result**: after grouping, that is the groupBy keys, the measures' names and the computed fields.`;

/** The guide's text, in Markdown. */
export const DASHBOARD_GUIDE = `# Building Open Artifact dashboards

Read this once per session before creating or editing a dashboard. A dashboard is a structure (widgets, filters, sections, theme) that points at datasets. Widgets declare queries; the browser runs them against the current filters, so filters change every number.

## How to work
1. read_dashboard first. It returns the outline, every widget with its props, the filters, each dataset's schema, row count and three sample rows, **what each widget currently shows**, and the revision.
2. Change it with edit_dashboard: a batch of ops. A batch lands whole or not at all. Pass base_revision to refuse it if someone changed the dashboard meanwhile, and dry_run to check without applying.
3. Check your work in the response (summary, broken_widgets) or with read_dashboard: the computed values are there, no rows needed.
4. In suggest mode (the dashboard's AI setting) your batch is held as one suggestion for a person to accept or reject. Ops that carry rows cannot be suggested.
5. Data: put_dataset creates or refreshes a dataset (a new immutable version each time). Datasets marked per_viewer hold no rows at all: each viewer's rows come from the host, so never send rows for them.

## Ops (edit_dashboard)
- Dashboard: rename, set_meta (description, tags, metrics, dimensions, sensitive), set_theme, set_settings (export_allowed, ai_mode, refresh_policy).
- Widgets: add_widget, update_widget (a partial patch; null removes a field), replace_widget, change_widget_type (keeps the id, layout, query and every prop that still fits), move_widget, duplicate_widget, delete_widget.
- Layout: add_section, update_section, move_section, delete_section, set_layout (many positions at once), set_mobile_layout.
- Filters: add_filter, update_filter, delete_filter, set_default_filters.
- Data: put_dataset, append_rows, patch_rows (by key column; upsert adds missing rows), delete_dataset, set_data_source, set_dataset_access.
- Text: set_text on text, callout and heading widgets: \`find\` (exact) and \`text\`, or \`text\` alone to replace it all.
- Suggestions: accept_suggestion, reject_suggestion (direct mode).
Ids: widgets w:…, filters f:…, sections s:…, datasets d:…. You may choose ids when adding (e.g. "w:revenue") so later ops in the same batch can refer to them; otherwise new ids come back in the response's \`created\`.

## Layout
A ${GRID_COLUMNS}-column grid. Each widget has {x, y, w, h} in columns and rows. Leave layout out and the widget goes in the first free spot after the last row, at its type's usual size. Sections stack down the page; consecutive tabs form a tab strip. The optional small-screen layout uses ${MOBILE_COLUMNS} columns; without it widgets stack in reading order.

${CHOOSING}

${QUERY_TEXT}

## Filters
Types: select, multi_select, date_range, search, number_range. A filter names a column and narrows every dataset that has a column with that key; \`targets\` instead lists exact {dataset, column} pairs. A widget can opt out with ignore_filters. date_range values: {"from": "2026-01-01", "to": "2026-03-31"} (inclusive) or {"preset": one of ${DATE_PRESETS.join(', ')}}. Put a filter in the grid with a \`filter\` widget and placement "grid".

## Style
Theme tokens (set_theme): mode, colors (surface, text, muted, border, accent, positive, negative, warning, palette), font_family, scale, radius, density, chart_style. Per widget (style): color, emphasis, number_format, hide_title, palette, background. Colours are hex values or tokens ("accent", "negative", "palette-3"). There is no custom CSS.
Number formats: {"style": "currency", "currency": "INR", "compact": true} shows ₹4.2 Cr; percent expects a fraction (0.12 → 12%).

## Errors
Every error names the item and the field and suggests the fix, e.g.
\`w:k3 (bar): y_keys[1] "total_valu" is not a column of d:po; did you mean "total_value"?\`
A refresh that drops a column does not fail: the widgets it breaks are listed in broken_widgets for you to fix.

## Limits
Datasets: ${thousands(DEFAULT_DATASET_LIMITS.maxRows)} rows and ${DEFAULT_DATASET_LIMITS.maxBytes / 1024 / 1024} MB each (aggregate before sending above that). ${STRUCTURE_LIMITS.widgets} widgets, ${STRUCTURE_LIMITS.filters} filters, ${STRUCTURE_LIMITS.sections} sections and ${STRUCTURE_LIMITS.datasets} datasets per dashboard; ${MAX_OPS_PER_BATCH} ops per batch.

## Example: a first batch
\`\`\`json
${JSON.stringify(GUIDE_EXAMPLE, null, 2)}
\`\`\`
`;

export interface WidgetGuideEntry {
  tier: 'core' | 'v1.1';
  group: string;
  description: string;
  use_when: string;
  data: boolean;
  default_size: { w: number; h: number };
  props: JsonSchema;
}

export interface DashboardGuide {
  text: string;
  widgets: Record<WidgetType, WidgetGuideEntry>;
  schemas: {
    query: JsonSchema;
    condition: JsonSchema;
    filter: JsonSchema;
    column: JsonSchema;
    format: JsonSchema;
    widget_style: JsonSchema;
    theme: JsonSchema;
  };
  theme: { default: typeof DEFAULT_THEME };
  limits: {
    dataset_rows: number;
    dataset_bytes: number;
    query_groups: number;
    query_budget_ms: number;
    ops_per_batch: number;
    grid_columns: number;
    mobile_columns: number;
  } & typeof STRUCTURE_LIMITS;
  example: typeof GUIDE_EXAMPLE;
}

let cached: DashboardGuide | null = null;

/** The whole guide. Built once, then cached. */
export function dashboardGuide(): DashboardGuide {
  if (cached) return cached;
  const widgets = Object.fromEntries(
    WIDGET_TYPES.map((type) => {
      const info = WIDGET_INFO[type];
      return [
        type,
        {
          tier: info.tier,
          group: info.group,
          description: info.description,
          use_when: info.use_when,
          data: info.data,
          default_size: info.size,
          props: jsonSchema(WIDGET_PROPS[type]),
        },
      ];
    }),
  ) as Record<WidgetType, WidgetGuideEntry>;
  cached = {
    text: DASHBOARD_GUIDE,
    widgets,
    schemas: {
      query: jsonSchema(Query),
      condition: jsonSchema(Condition),
      filter: jsonSchema(Filter),
      column: jsonSchema(Column),
      format: jsonSchema(Format),
      widget_style: jsonSchema(WidgetStyle),
      theme: jsonSchema(ThemeOverride),
    },
    theme: { default: DEFAULT_THEME },
    limits: {
      dataset_rows: DEFAULT_DATASET_LIMITS.maxRows,
      dataset_bytes: DEFAULT_DATASET_LIMITS.maxBytes,
      query_groups: DEFAULT_MAX_GROUPS,
      query_budget_ms: SERVER_QUERY_BUDGET_MS,
      ops_per_batch: MAX_OPS_PER_BATCH,
      grid_columns: GRID_COLUMNS,
      mobile_columns: MOBILE_COLUMNS,
      ...STRUCTURE_LIMITS,
    },
    example: GUIDE_EXAMPLE,
  };
  return cached;
}
