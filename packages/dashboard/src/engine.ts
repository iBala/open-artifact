/**
 * The light entry point for the browser's query Web Worker and renderers:
 * the query engine, filters, widget values, formatting, theme tokens, grid
 * sizes and the reading order, with no Zod and no Markdown parser. Import it
 * as "@open-artifact/dashboard/engine".
 */

export { runQuery, analyzeQuery, parseGroupKey, measureName, bucketDate, parseTime, QueryError, DEFAULT_MAX_GROUPS, SERVER_QUERY_BUDGET_MS } from './query.js';
export type { QueryOptions, QueryResult, QueryIssue, QueryErrorCode } from './query.js';
export { parseExpr, evalExpr, exprFields, ExprError, type Expr } from './expr.js';
export { conditionsForDataset, filterToConditions, effectiveFilterValue, filterColumnFor, resolveDatePreset, filterOptions } from './filters.js';
export type { FilterLike, DatasetLike } from './filters.js';
export { computeWidget, runWidgetQuery, widgetLabel } from './compute.js';
export type { WidgetValue, KpiValue, KpiRowItemValue, DataMap, DatasetRefLike, ComputeOptions } from './compute.js';
export { formatValue, formatChange, formatFor, thousands, EMPTY_VALUE } from './format.js';
export { isSafeLink, safeLink, isSafeImageSrc } from './safety-patterns.js';
export type { Column, Condition, Query, Row, DatasetRows, FilterValue, FilterValues, Format } from './schema.js';
export { DEFAULT_THEME, FONT_FAMILIES, resolveTheme, themeToCssVars, colorToCss, type ThemeTokens } from './theme.js';
export { GRID_COLUMNS, MOBILE_COLUMNS, CORE_WIDGET_TYPES, isCoreWidgetType, readingOrder } from './layout.js';
export type { ThemeOverride } from './schema.js';
export type { DashboardStructure } from './structure.js';
export type { Widget, WidgetType } from './widgets.js';
