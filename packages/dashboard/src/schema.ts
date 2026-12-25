/**
 * The building blocks every part of a dashboard uses: grid rectangles,
 * colours, number formats, dataset columns, the query language, data sources,
 * filters and theme tokens. Defined once in Zod; the TypeScript types, the
 * validators, the MCP/REST input schemas and the guide all come from here.
 *
 * Field names agents send are snake_case, as in the rest of the MCP surface.
 * Two shapes keep the PRD's camelCase because hosts already know them: the
 * widget `Query` (`groupBy`) and the stored `Dataset` (`asOf`).
 */

import { z } from 'zod';
import { ID_PATTERNS } from './ids.js';
import { GRID_COLUMNS, MOBILE_COLUMNS } from './layout.js';
import { FONT_FAMILIES, HEX_COLOR as HEX } from './theme.js';

export { GRID_COLUMNS, MOBILE_COLUMNS } from './layout.js';
export { FONT_FAMILIES, DEFAULT_THEME, resolveTheme, themeToCssVars, colorToCss, type ThemeTokens } from './theme.js';

// --- ids --------------------------------------------------------------------

export const WidgetId = z.string().regex(ID_PATTERNS.w, 'a widget id looks like "w:k3f9x2ab"');
export const FilterId = z.string().regex(ID_PATTERNS.f, 'a filter id looks like "f:k3f9x2ab"');
export const SectionId = z.string().regex(ID_PATTERNS.s, 'a section id looks like "s:k3f9x2ab"');
export const DatasetId = z.string().regex(ID_PATTERNS.d, 'a dataset id looks like "d:k3f9x2ab"');

/** A column of a dataset, or a field of a query's result. */
export const ColumnKey = z
  .string()
  .min(1)
  .max(128)
  .refine((k) => k !== '__proto__', { message: '"__proto__" cannot be a column name' });

// --- layout -----------------------------------------------------------------

/** The tallest a widget may be, in grid rows. */
export const MAX_WIDGET_HEIGHT = 48;

const rectFor = (columns: number) =>
  z
    .strictObject({
      x: z.number().int().min(0).max(columns - 1),
      y: z.number().int().min(0).max(10_000),
      w: z.number().int().min(1).max(columns),
      h: z.number().int().min(1).max(MAX_WIDGET_HEIGHT),
    })
    .refine((r) => r.x + r.w <= columns, { message: `x + w must be at most ${columns} (the grid has ${columns} columns)` });

/** A widget's place on the 12-column grid. y and h count grid rows. */
export const Rect = rectFor(GRID_COLUMNS);
export type Rect = z.infer<typeof Rect>;

/** A widget's place on the 4-column small-screen grid. */
export const MobileRect = rectFor(MOBILE_COLUMNS);
export type MobileRect = z.infer<typeof MobileRect>;

// --- colours and formats ----------------------------------------------------

export const COLOR_TOKENS = ['accent', 'positive', 'negative', 'warning', 'muted', 'text', 'surface'] as const;
const PALETTE_TOKEN = /^palette-(?:[1-9]|1[0-2])$/;

/**
 * A colour: a hex value (#rgb, #rrggbb, #rrggbbaa), a theme token such as
 * "accent" or "negative", or a chart palette slot "palette-1" to "palette-12".
 * Nothing else, so a colour can never smuggle in CSS.
 */
export const Color = z
  .string()
  .refine((v) => HEX.test(v) || (COLOR_TOKENS as readonly string[]).includes(v) || PALETTE_TOKEN.test(v), {
    message: `a colour is a hex value like "#3141f5", a token (${COLOR_TOKENS.join(', ')}) or "palette-1" to "palette-12"`,
  });
export type Color = z.infer<typeof Color>;

export const Currency = z.string().regex(/^[A-Z]{3}$/, 'a currency is an ISO 4217 code such as "INR" or "USD"');

/** How a number or date is shown. Percent expects a fraction: 0.12 shows as 12%. */
export const Format = z.strictObject({
  style: z.enum(['number', 'percent', 'currency', 'date', 'datetime', 'text']),
  decimals: z.number().int().min(0).max(6).optional(),
  currency: Currency.optional(),
  /** Short scale: 4.2K, 1.3M; for INR, lakh and crore (12 L, 4.2 Cr). */
  compact: z.boolean().optional(),
  prefix: z.string().max(12).optional(),
  suffix: z.string().max(12).optional(),
});
export type Format = z.infer<typeof Format>;

// --- datasets ---------------------------------------------------------------

export const COLUMN_TYPES = ['string', 'number', 'integer', 'boolean', 'date', 'datetime'] as const;
export const ColumnType = z.enum(COLUMN_TYPES);
export type ColumnType = z.infer<typeof ColumnType>;

export const Column = z.strictObject({
  key: ColumnKey,
  label: z.string().max(200).optional(),
  type: ColumnType,
  format: Format.optional(),
  unit: z.string().max(32).optional(),
  currency: Currency.optional(),
});
export type Column = z.infer<typeof Column>;

export const DatasetAccess = z.enum(['shared', 'per_viewer']);
export type DatasetAccess = z.infer<typeof DatasetAccess>;

/** A scalar parameter sent to the host with a pull refresh. */
export const SourceParam = z.union([z.string().max(1000), z.number(), z.boolean(), z.null()]);

/**
 * Where a pull refresh fetches a dataset. The URL always comes from a registered
 * host app or workspace Data Connection, never from the dashboard itself, so a
 * dashboard cannot aim Open Artifact at an arbitrary address.
 */
export const HostDataSource = z.strictObject({
  host_id: z.string().min(1).max(128),
  dataset: z.string().min(1).max(200),
  params: z.record(z.string(), SourceParam).optional(),
});
export type HostDataSource = z.infer<typeof HostDataSource>;

export const DatasetSchedule = z.strictObject({
  cadence: z.enum(['hourly', 'daily', 'interval']),
  /** For 'interval': minutes between runs (min 15, max 10080 / 7 days). */
  interval_minutes: z.number().int().min(15).max(10_080).optional(),
  /** For 'daily': UTC hour 0–23 (default 0). */
  hour_utc: z.number().int().min(0).max(23).optional(),
});
export type DatasetSchedule = z.infer<typeof DatasetSchedule>;

export const ConnectionDataSource = z.strictObject({
  connection_id: z.string().min(1).max(128),
  /** Relative resource path or built-in metric key (never a full URL). */
  resource: z.string().min(1).max(500),
  params: z.record(z.string(), SourceParam).optional(),
  /** Optional dot-path inside a JSON response where the row array lives. */
  rows_path: z.string().min(1).max(120).optional(),
  /** Optional automatic refresh schedule. */
  schedule: DatasetSchedule.optional(),
});
export type ConnectionDataSource = z.infer<typeof ConnectionDataSource>;

export const DataSource = z.union([HostDataSource, ConnectionDataSource]);
export type DataSource = z.infer<typeof DataSource>;

export function isHostDataSource(source: DataSource): source is HostDataSource {
  return 'host_id' in source;
}

export function isConnectionDataSource(source: DataSource): source is ConnectionDataSource {
  return 'connection_id' in source;
}

export function describeDataSource(source: DataSource): string {
  return isHostDataSource(source) ? `${source.host_id}/${source.dataset}` : `${source.connection_id}/${source.resource}`;
}

export type Row = Record<string, unknown>;

/**
 * A dataset version as stored in a blob (§1). Immutable: a refresh writes a
 * new version. Per-viewer datasets are never stored with rows.
 */
export interface Dataset {
  id: string;
  version: number;
  schema: Column[];
  rows: Row[];
  /** ISO time the data describes. */
  asOf: string;
  access: DatasetAccess;
  source?: DataSource;
  /** The column that identifies a row, for patch_rows. */
  key?: string;
}

/** Just what the query engine needs: the columns and the rows. */
export interface DatasetRows {
  schema: Column[];
  rows: Row[];
}

// --- the query language ------------------------------------------------------

export const CONDITION_OPS = [
  'eq',
  'ne',
  'gt',
  'gte',
  'lt',
  'lte',
  'in',
  'not_in',
  'contains',
  'starts_with',
  'between',
  'is_null',
  'not_null',
] as const;
export const ConditionOp = z.enum(CONDITION_OPS);
export type ConditionOp = z.infer<typeof ConditionOp>;

export const Scalar = z.union([z.string(), z.number(), z.boolean(), z.null()]);
export type Scalar = z.infer<typeof Scalar>;

/**
 * One test on a row. `in`/`not_in` take an array, `between` takes [low, high]
 * (inclusive), `is_null`/`not_null` take no value. `contains` and
 * `starts_with` ignore case.
 */
export const Condition = z
  .strictObject({
    key: ColumnKey,
    op: ConditionOp,
    value: z.union([Scalar, z.array(Scalar)]).optional(),
  })
  .superRefine((c, ctx) => {
    const list = Array.isArray(c.value);
    if ((c.op === 'in' || c.op === 'not_in') && !list) {
      ctx.addIssue({ code: 'custom', path: ['value'], message: `"${c.op}" takes a list of values` });
    } else if (c.op === 'between' && !(list && (c.value as unknown[]).length === 2)) {
      ctx.addIssue({ code: 'custom', path: ['value'], message: '"between" takes [low, high]' });
    } else if (c.op !== 'is_null' && c.op !== 'not_null' && c.value === undefined) {
      ctx.addIssue({ code: 'custom', path: ['value'], message: `"${c.op}" needs a value` });
    } else if (list && !['in', 'not_in', 'between'].includes(c.op)) {
      ctx.addIssue({ code: 'custom', path: ['value'], message: `"${c.op}" takes one value, not a list` });
    }
  });
export type Condition = z.infer<typeof Condition>;

export const AGGREGATIONS = ['sum', 'avg', 'min', 'max', 'count', 'count_distinct', 'first', 'last'] as const;
export const Aggregation = z.enum(AGGREGATIONS);
export type Aggregation = z.infer<typeof Aggregation>;

export const TIME_GRAINS = ['day', 'week', 'month', 'quarter', 'year'] as const;
export type TimeGrain = (typeof TIME_GRAINS)[number];

export const Measure = z.strictObject({
  /** The column to aggregate; "*" with count counts rows. */
  key: z.union([ColumnKey, z.literal('*')]),
  agg: Aggregation,
  /** The result's field name. Defaults to key ("count" for a count of "*"). */
  as: ColumnKey.optional(),
});
export type Measure = z.infer<typeof Measure>;

export const Computed = z.strictObject({
  as: ColumnKey,
  /** Arithmetic and comparisons over field names; see the guide. No function calls. */
  expr: z.string().min(1).max(500),
});
export type Computed = z.infer<typeof Computed>;

export const SortSpec = z.strictObject({ key: ColumnKey, dir: z.enum(['asc', 'desc']).default('asc') });
export type SortSpec = z.input<typeof SortSpec>;

/** The most rows a query may return; tables page through them. */
export const MAX_QUERY_LIMIT = 100_000;

/**
 * A widget's query over one dataset. Runs after the dashboard's filters:
 * where → groupBy + measures → computed → sort → limit. Without groupBy and
 * measures it returns the (filtered) rows as they are.
 *
 * A groupBy entry may bucket a date column: "order_date:month" groups by
 * month and returns the bucket ("2026-03") under "order_date".
 */
export const Query = z.strictObject({
  dataset: DatasetId,
  where: z.array(Condition).max(50).optional(),
  groupBy: z.array(z.string().min(1).max(140)).max(8).optional(),
  measures: z.array(Measure).max(30).optional(),
  computed: z.array(Computed).max(20).optional(),
  sort: z.array(SortSpec).max(8).optional(),
  limit: z.number().int().min(1).max(MAX_QUERY_LIMIT).optional(),
});
export type Query = z.input<typeof Query>;

// --- filters ------------------------------------------------------------------

export const FILTER_TYPES = ['select', 'multi_select', 'date_range', 'search', 'number_range'] as const;
export const FilterType = z.enum(FILTER_TYPES);
export type FilterType = z.infer<typeof FilterType>;

export const DATE_PRESETS = [
  'today',
  'last_7_days',
  'last_30_days',
  'last_90_days',
  'this_month',
  'last_month',
  'this_quarter',
  'last_quarter',
  'this_year',
  'last_year',
  'year_to_date',
] as const;
export type DatePreset = (typeof DATE_PRESETS)[number];

const ISO_DATE = z.string().regex(/^\d{4}-\d{2}-\d{2}/, 'a date is written YYYY-MM-DD');

export const DateRangeValue = z.union([
  z.strictObject({ from: ISO_DATE.optional(), to: ISO_DATE.optional() }),
  z.strictObject({ preset: z.enum(DATE_PRESETS) }),
]);
export type DateRangeValue = z.infer<typeof DateRangeValue>;

export const NumberRangeValue = z.strictObject({ min: z.number().optional(), max: z.number().optional() });
export type NumberRangeValue = z.infer<typeof NumberRangeValue>;

/** The value schema for each filter type. null always means "no filter". */
export const FILTER_VALUE_SCHEMAS = {
  select: Scalar,
  multi_select: z.array(Scalar).max(500),
  date_range: DateRangeValue,
  search: z.string().max(200),
  number_range: NumberRangeValue,
} as const;

export type FilterValue = Scalar | Scalar[] | DateRangeValue | NumberRangeValue;
/** What a viewer has chosen, by filter id. Missing or null: the filter's default. */
export type FilterValues = Record<string, FilterValue | null | undefined>;

/** Where a filter applies, when it should not apply to every dataset that has its column. */
export const FilterTarget = z.strictObject({ dataset: DatasetId, column: ColumnKey });
export type FilterTarget = z.infer<typeof FilterTarget>;

export const Filter = z
  .strictObject({
    id: FilterId,
    type: FilterType,
    label: z.string().min(1).max(120),
    /** The column it filters, in every dataset that has a column with this key. */
    column: ColumnKey,
    /** Instead: exactly these datasets and columns. */
    targets: z.array(FilterTarget).min(1).max(20).optional(),
    default: z.unknown().optional(),
    /** Fixed choices for select and multi_select; without them the choices come from the data. */
    options: z.array(Scalar).max(500).optional(),
    /** 'top': in the filter bar. 'grid': only where a filter widget places it. */
    placement: z.enum(['top', 'grid']).default('top'),
  })
  .superRefine((f, ctx) => {
    if (f.options && f.type !== 'select' && f.type !== 'multi_select') {
      ctx.addIssue({ code: 'custom', path: ['options'], message: `only select and multi_select filters take options` });
    }
    if (f.default !== undefined && f.default !== null && !FILTER_VALUE_SCHEMAS[f.type].safeParse(f.default).success) {
      ctx.addIssue({ code: 'custom', path: ['default'], message: filterValueHint(f.type) });
    }
  });
export type Filter = z.input<typeof Filter>;

export function filterValueHint(type: FilterType): string {
  switch (type) {
    case 'select':
      return 'a select filter takes one value, such as "North"';
    case 'multi_select':
      return 'a multi_select filter takes a list, such as ["North", "South"]';
    case 'date_range':
      return `a date_range filter takes {"from": "2026-01-01", "to": "2026-03-31"} or {"preset": "last_30_days"} (${DATE_PRESETS.join(', ')})`;
    case 'search':
      return 'a search filter takes text';
    case 'number_range':
      return 'a number_range filter takes {"min": 0, "max": 100}';
  }
}

// --- theme --------------------------------------------------------------------

export const ThemeColors = z.strictObject({
  surface: Color.optional(),
  text: Color.optional(),
  muted: Color.optional(),
  border: Color.optional(),
  accent: Color.optional(),
  positive: Color.optional(),
  negative: Color.optional(),
  warning: Color.optional(),
  /** The chart palette, in order: up to 12 hex colours. */
  palette: z.array(z.string().regex(HEX, 'palette colours are hex values')).min(1).max(12).optional(),
});

/** Theme tokens. Every field is optional: what is missing comes from the level below. */
export const ThemeOverride = z.strictObject({
  mode: z.enum(['light', 'dark', 'auto']).optional(),
  colors: ThemeColors.optional(),
  font_family: z.enum(FONT_FAMILIES).optional(),
  /** Type scale: 'sm', 'md' or 'lg'. */
  scale: z.enum(['sm', 'md', 'lg']).optional(),
  radius: z.enum(['none', 'sm', 'md', 'lg']).optional(),
  density: z.enum(['compact', 'comfortable', 'spacious']).optional(),
  chart_style: z.enum(['flat', 'soft', 'outlined']).optional(),
});
export type ThemeOverride = z.infer<typeof ThemeOverride>;
