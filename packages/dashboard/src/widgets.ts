/**
 * The widget catalogue: every widget type's props as a Zod schema, plus what
 * each type is for. The same schemas drive validation, the guide agents read
 * and the editor's settings panel.
 *
 * Naming rule that the validator relies on: a prop named `key`, or ending in
 * `_key`, holds one field name of the widget's query result; a prop ending in
 * `_keys` holds a list of them. Nothing else names a column.
 *
 * The whole catalogue is defined here, the v1.1 types included, so adding
 * their renderers needs no new plumbing.
 */

import { z } from 'zod';
import { ARTIFACT_ID_PATTERN } from './safety-patterns.js';
import { Color, ColumnKey, ConditionOp, FilterId, Format, MobileRect, Query, Rect, Scalar, SectionId, WidgetId } from './schema.js';

const Key = ColumnKey;
const Keys = z.array(ColumnKey).min(1).max(12);

// --- per-widget props ---------------------------------------------------------

export const KpiProps = z.strictObject({
  /** The field holding the number. With several result rows, the last row is the current value. */
  value_key: Key,
  /** A field holding the change, if the data carries it. Otherwise the change is worked out from the rows. */
  change_key: Key.optional(),
  /** With several rows: compare the last row with the one before ('previous_row') or the first ('first_row'). */
  compare: z.enum(['previous_row', 'first_row', 'none']).default('previous_row'),
  change_format: z.enum(['percent', 'absolute']).default('percent'),
  /** Whether a rise is good ('up') or bad ('down', e.g. costs). Colours the change. */
  positive_is: z.enum(['up', 'down']).default('up'),
  /** Draw the rows as a sparkline, when there are several. */
  sparkline: z.boolean().default(true),
  /** The field to put along the sparkline, usually a date. */
  x_key: Key.optional(),
  target: z.number().optional(),
});

export const KpiRowItem = z.strictObject({
  label: z.string().min(1).max(80),
  value_key: Key,
  change_key: Key.optional(),
  format: Format.optional(),
  positive_is: z.enum(['up', 'down']).default('up'),
});
export const KpiRowProps = z.strictObject({ items: z.array(KpiRowItem).min(1).max(8) });

const Legend = z.boolean().default(true);

export const BarProps = z.strictObject({
  /** The category along the axis. */
  x_key: Key,
  /** One bar series per field. */
  y_keys: Keys,
  /** Or: split one y field into a series per value of this field (long data). */
  series_key: Key.optional(),
  orientation: z.enum(['vertical', 'horizontal']).default('vertical'),
  mode: z.enum(['grouped', 'stacked', 'percent']).default('grouped'),
  show_values: z.boolean().default(false),
  show_legend: Legend,
});

export const LineProps = z.strictObject({
  x_key: Key,
  y_keys: Keys,
  series_key: Key.optional(),
  curve: z.enum(['linear', 'smooth', 'step']).default('linear'),
  show_points: z.boolean().default(false),
  show_legend: Legend,
});

export const AreaProps = z.strictObject({
  x_key: Key,
  y_keys: Keys,
  series_key: Key.optional(),
  curve: z.enum(['linear', 'smooth', 'step']).default('linear'),
  stacked: z.boolean().default(true),
  show_legend: Legend,
});

export const DonutProps = z.strictObject({
  label_key: Key,
  value_key: Key,
  show_total: z.boolean().default(true),
  /** Slices beyond this are joined into "Other". */
  max_slices: z.number().int().min(2).max(20).default(8),
  show_legend: Legend,
});

export const TableColumnSpec = z.strictObject({
  key: Key,
  label: z.string().max(120).optional(),
  /** 'link': the value is a URL (http, https, mailto or tel only). 'badge': a coloured pill. 'bar': an inline bar. */
  kind: z.enum(['auto', 'text', 'number', 'date', 'link', 'badge', 'bar']).default('auto'),
  format: Format.optional(),
  /** For a link column: the field whose text is shown instead of the URL. */
  link_label_key: Key.optional(),
  /** For a badge column: a colour per value. */
  badge_colors: z.record(z.string(), Color).optional(),
  align: z.enum(['left', 'center', 'right']).optional(),
  width: z.number().int().min(40).max(800).optional(),
  hidden: z.boolean().optional(),
});

export const ConditionalFormat = z.strictObject({
  key: Key,
  op: ConditionOp,
  value: z.union([Scalar, z.array(Scalar)]).optional(),
  color: Color,
  /** Colour the cell, or the whole row. */
  target: z.enum(['cell', 'row']).default('cell'),
});

export const TableProps = z.strictObject({
  /** Which fields to show, in order. Without this, every field. */
  columns: z.array(TableColumnSpec).max(60).optional(),
  page_size: z.number().int().min(5).max(500).default(25),
  searchable: z.boolean().default(true),
  sortable: z.boolean().default(true),
  conditional_formats: z.array(ConditionalFormat).max(30).optional(),
  csv_export: z.boolean().default(true),
});

export const TextProps = z.strictObject({
  /** Extended Markdown, as in docs. Links must be http, https, mailto or tel. */
  markdown: z.string().max(50_000),
});

export const CalloutProps = z.strictObject({
  /** Markdown. */
  text: z.string().max(5_000),
  tone: z.enum(['info', 'success', 'warning', 'danger', 'neutral']).default('info'),
  icon: z.string().max(16).optional(),
});

export const HeadingProps = z.strictObject({
  text: z.string().max(300),
  level: z.union([z.literal(1), z.literal(2), z.literal(3)]).default(2),
});

export const DividerProps = z.strictObject({});

export const EmbedProps = z.strictObject({
  /** Any artifact the viewer can open, including a doc or another dashboard. */
  artifact_id: z.string().regex(ARTIFACT_ID_PATTERN, 'an artifact id looks like "art_abc123"'),
  show_title: z.boolean().default(true),
});

export const FilterWidgetProps = z.strictObject({
  /** The filter this control sets. */
  filter_id: FilterId,
});

export const ComboProps = z.strictObject({
  x_key: Key,
  bar_keys: Keys,
  line_keys: Keys,
  /** Put the lines on their own axis on the right. */
  secondary_axis: z.boolean().default(false),
  show_legend: Legend,
});

export const ScatterProps = z.strictObject({
  x_key: Key,
  y_key: Key,
  size_key: Key.optional(),
  series_key: Key.optional(),
  label_key: Key.optional(),
});

export const FunnelProps = z.strictObject({
  stage_key: Key,
  value_key: Key,
  show_conversion: z.boolean().default(true),
});

export const HeatmapProps = z.strictObject({
  x_key: Key,
  y_key: Key,
  value_key: Key,
  color_scale: z.enum(['sequential', 'diverging']).default('sequential'),
});

export const PivotProps = z.strictObject({
  /** Fields down the side. */
  row_keys: Keys,
  /** The field across the top. */
  column_key: Key,
  value_key: Key,
  show_totals: z.boolean().default(true),
});

export const ProgressProps = z.strictObject({
  value_key: Key,
  /** A fixed target, or a field holding it. */
  target: z.number().optional(),
  target_key: Key.optional(),
});

export const GaugeProps = z.strictObject({
  value_key: Key,
  min: z.number().default(0),
  max: z.number().optional(),
  max_key: Key.optional(),
  /** Coloured bands, each up to a value. */
  bands: z.array(z.strictObject({ to: z.number(), color: Color })).max(6).optional(),
});

export const ImageProps = z.strictObject({
  /** A stored asset (/api/assets/…) or an http(s) URL. */
  src: z.string().min(1).max(2_000),
  alt: z.string().max(300).default(''),
  fit: z.enum(['contain', 'cover']).default('contain'),
});

// --- the catalogue -------------------------------------------------------------

export const WIDGET_PROPS = {
  kpi: KpiProps,
  kpi_row: KpiRowProps,
  bar: BarProps,
  line: LineProps,
  area: AreaProps,
  donut: DonutProps,
  table: TableProps,
  text: TextProps,
  callout: CalloutProps,
  heading: HeadingProps,
  divider: DividerProps,
  embed: EmbedProps,
  filter: FilterWidgetProps,
  combo: ComboProps,
  scatter: ScatterProps,
  funnel: FunnelProps,
  heatmap: HeatmapProps,
  pivot: PivotProps,
  progress: ProgressProps,
  gauge: GaugeProps,
  image: ImageProps,
} as const;

export type WidgetType = keyof typeof WIDGET_PROPS;
export const WIDGET_TYPES = Object.keys(WIDGET_PROPS) as WidgetType[];

export interface WidgetInfo {
  /** 'core' ships in v1; 'v1.1' renderers come next. The model accepts both. */
  tier: 'core' | 'v1.1';
  group: 'numbers' | 'charts' | 'tables' | 'content' | 'controls';
  /** Whether it shows data, and so needs a query. */
  data: boolean;
  /** Size when added without a layout. */
  size: { w: number; h: number };
  description: string;
  /** The shape of data it suits, for the guide. */
  use_when: string;
}

export const WIDGET_INFO: Record<WidgetType, WidgetInfo> = {
  kpi: {
    tier: 'core',
    group: 'numbers',
    data: true,
    size: { w: 3, h: 2 },
    description: 'One number with its change and a sparkline.',
    use_when: 'A single headline figure. Query one row (a total), or a time series sorted by date: the last row is the value, the change compares it with the row before.',
  },
  kpi_row: {
    tier: 'core',
    group: 'numbers',
    data: true,
    size: { w: 12, h: 2 },
    description: 'Several numbers side by side from one query row.',
    use_when: 'Two to eight related totals from the same dataset, e.g. count, value and average of open orders.',
  },
  bar: {
    tier: 'core',
    group: 'charts',
    data: true,
    size: { w: 6, h: 4 },
    description: 'Bars per category: grouped, stacked or percent, vertical or horizontal.',
    use_when: 'Comparing a measure across categories (up to ~20). Horizontal for long labels or ranked lists.',
  },
  line: {
    tier: 'core',
    group: 'charts',
    data: true,
    size: { w: 6, h: 4 },
    description: 'Lines over an ordered axis, usually time.',
    use_when: 'Trends over time, or several series compared over time.',
  },
  area: {
    tier: 'core',
    group: 'charts',
    data: true,
    size: { w: 6, h: 4 },
    description: 'Filled lines, stacked by default.',
    use_when: 'How parts of a total change over time.',
  },
  donut: {
    tier: 'core',
    group: 'charts',
    data: true,
    size: { w: 4, h: 4 },
    description: 'Shares of a whole.',
    use_when: 'Parts of one total, with few (2 to 8) categories. Use a bar for more.',
  },
  table: {
    tier: 'core',
    group: 'tables',
    data: true,
    size: { w: 12, h: 6 },
    description: 'Rows with sort, search, pagination, conditional formats, link and badge columns, CSV export.',
    use_when: 'Detail rows people scan or act on, such as a list of overdue orders.',
  },
  text: {
    tier: 'core',
    group: 'content',
    data: false,
    size: { w: 12, h: 2 },
    description: 'Extended Markdown, rendered as in docs.',
    use_when: 'Context, definitions, notes on the data.',
  },
  callout: {
    tier: 'core',
    group: 'content',
    data: false,
    size: { w: 12, h: 1 },
    description: 'A highlighted note with a tone.',
    use_when: 'A warning or a key takeaway that must not be missed.',
  },
  heading: {
    tier: 'core',
    group: 'content',
    data: false,
    size: { w: 12, h: 1 },
    description: 'A heading between groups of widgets.',
    use_when: 'Labelling a band of widgets when sections are more than needed.',
  },
  divider: {
    tier: 'core',
    group: 'content',
    data: false,
    size: { w: 12, h: 1 },
    description: 'A horizontal rule.',
    use_when: 'Separating bands of widgets.',
  },
  embed: {
    tier: 'core',
    group: 'content',
    data: false,
    size: { w: 12, h: 6 },
    description: 'Another artifact, such as a doc, shown inside the dashboard.',
    use_when: 'Bringing a written analysis or another dashboard alongside the figures.',
  },
  filter: {
    tier: 'core',
    group: 'controls',
    data: false,
    size: { w: 3, h: 1 },
    description: 'A filter control placed in the grid.',
    use_when: 'A filter that belongs next to the widgets it mostly affects.',
  },
  combo: {
    tier: 'v1.1',
    group: 'charts',
    data: true,
    size: { w: 6, h: 4 },
    description: 'Bars and lines on one axis, optionally a second axis.',
    use_when: 'A volume and a rate together, e.g. orders (bars) and conversion (line).',
  },
  scatter: {
    tier: 'v1.1',
    group: 'charts',
    data: true,
    size: { w: 6, h: 4 },
    description: 'Points by two measures, optionally sized and coloured.',
    use_when: 'Relationships between two measures across many items.',
  },
  funnel: {
    tier: 'v1.1',
    group: 'charts',
    data: true,
    size: { w: 6, h: 4 },
    description: 'Stages that narrow, with conversion between them.',
    use_when: 'Ordered stages of a process with falling counts.',
  },
  heatmap: {
    tier: 'v1.1',
    group: 'charts',
    data: true,
    size: { w: 6, h: 4 },
    description: 'A grid of two categories coloured by a measure.',
    use_when: 'Patterns across two dimensions, e.g. weekday by hour.',
  },
  pivot: {
    tier: 'v1.1',
    group: 'tables',
    data: true,
    size: { w: 12, h: 6 },
    description: 'A cross-tab: rows by one or more fields, columns by another.',
    use_when: 'Comparing a measure across two dimensions as exact numbers.',
  },
  progress: {
    tier: 'v1.1',
    group: 'numbers',
    data: true,
    size: { w: 3, h: 2 },
    description: 'A value against a target, as a bar.',
    use_when: 'Progress towards a goal.',
  },
  gauge: {
    tier: 'v1.1',
    group: 'numbers',
    data: true,
    size: { w: 3, h: 3 },
    description: 'A value on a dial with coloured bands.',
    use_when: 'A value judged against fixed thresholds, such as utilisation.',
  },
  image: {
    tier: 'v1.1',
    group: 'content',
    data: false,
    size: { w: 6, h: 4 },
    description: 'An image.',
    use_when: 'A logo, a diagram or a photo that explains the data.',
  },
};

export const DATA_WIDGET_TYPES = WIDGET_TYPES.filter((t) => WIDGET_INFO[t].data);
/** Widgets whose text set_text can change, and the prop it changes. */
export const TEXT_PROP: Partial<Record<WidgetType, 'markdown' | 'text'>> = { text: 'markdown', callout: 'text', heading: 'text' };

// --- the widget itself -------------------------------------------------------------

/** Per-widget style: colour, emphasis, number format, hiding the title. */
export const WidgetStyle = z.strictObject({
  color: Color.optional(),
  emphasis: z.enum(['subtle', 'normal', 'strong']).optional(),
  number_format: Format.optional(),
  hide_title: z.boolean().optional(),
  /** A palette for this widget's series, overriding the theme's. */
  palette: z.array(Color).min(1).max(12).optional(),
  background: z.enum(['surface', 'none', 'accent']).optional(),
});
export type WidgetStyle = z.infer<typeof WidgetStyle>;

const widgetBase = {
  id: WidgetId,
  title: z.string().max(200).optional(),
  description: z.string().max(1_000).optional(),
  /** The section or tab it sits in; none for the top of the dashboard. */
  section_id: SectionId.nullable().optional(),
  layout: Rect,
  /** The data it shows. Data widgets need one; content widgets have none. */
  query: Query.optional(),
  style: WidgetStyle.optional(),
  /** Dashboard filters that should not narrow this widget. */
  ignore_filters: z.array(FilterId).max(50).optional(),
};

const widgetSchemaFor = <T extends WidgetType>(type: T) =>
  z.strictObject({ ...widgetBase, type: z.literal(type), props: WIDGET_PROPS[type] });

export const Widget = z.discriminatedUnion(
  'type',
  WIDGET_TYPES.map((t) => widgetSchemaFor(t)) as unknown as [
    ReturnType<typeof widgetSchemaFor<'kpi'>>,
    ...Array<ReturnType<typeof widgetSchemaFor<WidgetType>>>,
  ],
);

/** A widget as stored: defaults filled in. */
export interface Widget {
  id: string;
  type: WidgetType;
  title?: string;
  description?: string;
  section_id?: string | null;
  layout: Rect;
  query?: z.output<typeof Query>;
  props: Record<string, unknown>;
  style?: WidgetStyle;
  ignore_filters?: string[];
}

export type WidgetPropsOf<T extends WidgetType> = z.output<(typeof WIDGET_PROPS)[T]>;

export { MobileRect };
