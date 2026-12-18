# @open-artifact/dashboard

The dashboard type's model, query engine, operations, validation and Yjs bridge.
Pure TypeScript with no DOM or Node globals: the server and the web app import the
same code, so they cannot disagree. The design is in `DASHBOARDS_PRD.md` §1–§3.

Two entry points:

- `@open-artifact/dashboard`: everything below.
- `@open-artifact/dashboard/engine`: only the query engine, filters, widget values,
  formatting, theme helpers (`DEFAULT_THEME`, `resolveTheme`, `themeToCssVars`,
  `colorToCss`), `readingOrder`, the grid sizes and the v1 renderer set
  (`CORE_WIDGET_TYPES`, `isCoreWidgetType`), with no Zod and no doc package. Use it in
  the browser's query Web Worker and in renderers.

## Model (`schema.ts`, `widgets.ts`, `structure.ts`)

- `DashboardStructure`: what lives in the Y.Doc. It holds `title`, `meta`, `theme`,
  `settings`, `sections`, `widgets`, `filters`, `datasets` (references only),
  `mobile_layout` and `suggestions`. `parseStructure`, `emptyDashboard(title)` and
  `readingOrder(structure)` work on it.
- `Widget`: `{id, type, title?, section_id?, layout: {x,y,w,h}, query?, props, style?, ignore_filters?}`.
  - `WIDGET_PROPS[type]` is each type's Zod props schema. It covers the whole catalogue,
    v1.1 included.
  - `WIDGET_INFO[type]` gives each type's tier, group, default size and when to use it.
  - Naming rule: a prop named `key`, `*_key` or `*_keys` names fields of the widget's
    query **result**. Nothing else names a column.
- `Query`: `{dataset, where?, groupBy?, measures?, computed?, sort?, limit?}`, as in the
  PRD. `groupBy` also accepts `"order_date:month"` (also `day`, `week`, `quarter`,
  `year`).
- `Dataset`: the stored blob, `{id, version, schema, rows, asOf, access, source?, key?}`.
  `DatasetRef` is the structure's pointer to it: `{id, name, version, schema, access,
  source?, key?, row_count, as_of?}`.
- `Filter`: `{id, type, label, column, targets?, default?, options?, placement}`. A
  filter narrows every dataset that has a column named `column`. If it has `targets`,
  it narrows exactly those `{dataset, column}` pairs instead.
- Theme:
  - `ThemeOverride` holds the tokens: mode, colors, font_family, scale, radius, density,
    chart_style.
  - `resolveTheme(workspace, dashboard)` layers overrides on the defaults.
  - `themeToCssVars(tokens)` turns the result into `--oa-*` variables.
  - `colorToCss(color)` resolves one colour.
  - Colours are hex values or token names only.
  - The default accent, and palette-1, is the app's `#3141f5`.
- Ids: `w:` widgets, `f:` filters, `s:` sections, `d:` datasets, `sg:` suggestions. Use
  `newId(kind)`, `isId(kind, v)` or `ID_PATTERNS`. Ops may choose their own ids, such as
  `w:revenue`.

## Datasets (`dataset.ts`)

- `prepareDataset({schema?, rows}, {limits?, label?})` checks the rows and returns
  them ready to store:
  - It infers the schema when none is given.
  - It coerces each value to its column type.
  - It enforces `DEFAULT_DATASET_LIMITS` (100,000 rows, 20 MB), which can be changed.
  - It returns `{ok, dataset: {schema, rows, bytes}, errors}`.
- `inferSchema(rows)`, `schemaChanged(a, b)` and `removedColumns(a, b)`.

## Query engine (`query.ts`, `expr.ts`, `filters.ts`, `compute.ts`, `format.ts`)

- `runQuery(query, {schema, rows}, {conditions?, maxGroups?, budgetMs?, clock?, label?})`
  returns `{columns, rows, total, truncated}`.
  - It runs filter → groupBy and measures → computed → sort → limit.
  - It throws `QueryError` (`code`: `invalid_query`, `too_many_groups` or
    `over_budget`), and the message starts with the label, e.g. `w:k3 (bar): …`.
  - Server callers pass `budgetMs: SERVER_QUERY_BUDGET_MS` (50).
  - Parsed date columns (times for date filters, buckets for `"col:grain"`) are cached
    per `rows` array, so widgets over the same column parse it once. Rows are immutable
    per dataset version: pass a new array for a new version. Rows added or removed in
    place are noticed (the length changes); values edited in place are not.
- `analyzeQuery(query, schema)` checks a query without running it. It returns the result
  columns and the problems found.
- `parseExpr` and `evalExpr` implement `computed.expr`. The parser is hand-written: no
  eval and no function calls. Null and division by zero give null.
- `conditionsForDataset(filters, values, dataset, {ignore?, now?})` turns filters into
  conditions. Also exported: `filterToConditions`, `resolveDatePreset`,
  `effectiveFilterValue` and `filterOptions`.
- `computeWidget(widget, datasets, filters, data, options)` returns a `WidgetValue`:
  `kpi`, `kpi_row`, `progress`, `rows`, `static`, `no_data` or `error`. It never throws.
  `data` maps a dataset id to the rows loaded **for this viewer**, so per-viewer datasets
  work.
- `formatValue(value, format)` formats a value, e.g. `₹4.2 Cr` for INR in compact form.
  It is deterministic and does not use Intl. Also exported: `formatChange` and
  `formatFor`.

## Y.Doc (`ydoc.ts`, `live.ts`)

- `structureToYDoc(structure)` and `yDocToStructure(ydoc)` convert between the two.
  - `readYDoc(ydoc)` is lenient. It returns `{structure, dropped}`.
  - `writeStructure(ydoc, structure, origin)` writes a minimal diff in one transaction.
- Layout:
  - Root map `dashboard`.
  - One `Y.Map` per entity in `widgets`, `sections`, `filters` and `datasets`.
  - Order arrays `section_order`, `filter_order` and `dataset_order`.
  - Map `suggestions`.
  - No rows, ever.
- `structureRevision(structure)` and `dashboardRevision(ydoc)` give the revision to use
  as `base_revision`.
- `checkLiveUpdate(before, update, role)` is the driver's `guard`.
  - Viewers and commenters may not change anything.
  - Editors may change anything that still parses, except dataset references and unsafe
    content.

## Operations (`ops.ts`, `create.ts`)

- `applyOps(ydoc, ops, options)` validates the batch, applies it all or not at all, and
  writes it in one transaction. It never throws for a bad op.
- `planOps(structure, ops, options)` does the same work without a Y.Doc. The server can
  store dataset blobs first, then call `writeStructure(ydoc, result.structure, origin)`.
- `options`: `{mode: 'direct'|'suggest', author, base_revision?, dry_run?, thread_id?,
  datasets?, limits?, now?}`.
  - `datasets` holds the current rows of the datasets that `append_rows` and
    `patch_rows` change. `datasetsNeeded(ops)` lists them.
- The result, `ApplyResult`, has these fields:
  - `ok`, `revision`, `errors` (`{index, op, id, rule, message}`), `created`, `summary`
    and `warnings`.
  - `dataset_writes`: new immutable versions to store as blobs. `schema_changed` says
    whether to record a structure version.
  - `dataset_deletes`.
  - `access_changes`: `drop_stored_rows: true` means delete the rows from every retained
    version.
  - `broken_widgets`.
  - `structure` and `suggestion_id`.
- `createDashboard({title, ops?}, options)` builds the initial structure.
- Ops:
  - Dashboard: `rename`, `set_meta`, `set_theme`, `set_settings`.
  - Widgets: `add_widget`, `update_widget`, `replace_widget`, `change_widget_type`,
    `move_widget`, `duplicate_widget`, `delete_widget`.
  - Layout: `add_section`, `update_section`, `move_section`, `delete_section`,
    `set_layout`, `set_mobile_layout`.
  - Filters: `add_filter`, `update_filter`, `delete_filter`, `set_default_filters`.
  - Data: `put_dataset`, `append_rows`, `patch_rows`, `delete_dataset`,
    `set_data_source`, `set_dataset_access`.
  - Text: `set_text`.
  - Suggestions: `accept_suggestion`, `reject_suggestion`.
- `OPS[name]` is each op's Zod schema and `DashboardOp` is the union. `parseOps(input)`
  checks shapes. `opJsonSchema()` gives the MCP `inputSchema`.
- Suggest mode holds the whole validated batch as one `Suggestion`, with the ids it
  creates fixed in advance. A person accepts or rejects the batch whole. Ops that carry
  rows are refused in suggest mode.
- Not in this package: creating, duplicating and deleting the artifact; sharing;
  comments; versions; `idempotency_key`. These belong to the server (F2 kernel).

## Validation, reads, headline, guide

- `validateDashboard(structure, {checkMarkdown?, markdownOnly?})` returns `Issue[]`,
  each `{id, rule, message, severity}`. The messages teach, e.g.
  `w:k3 (bar): y_keys[1] "total_valu" is not a column of d:po; did you mean "total_value"?`.
  Markdown in text and callout widgets goes through `@open-artifact/doc`'s parser, so
  docs and dashboards accept the same links and images.
- `isSafeLink` and `safeLink` let only http, https, mailto and tel through. Renderers
  use them for link columns.
- `readDashboard(structure, data, {revision?, filterValues?, now?, budgetMs?})` builds
  the compact agent read. It includes the outline, widgets with their props and current
  values (up to 20 rows per chart and 10 per table), filters, datasets (with 3 sample
  rows), suggestions and `broken_widgets`.
- `headlineSummary(structure, data, options)` builds a line such as
  `Open POs 128 (+16%), Value ₹4.2 Cr` from a template. With no KPIs it falls back to the
  description, then the title. `headlineFromValues` does the same from values already
  computed.
- `dashboardGuide()` returns what `dashboard_guide` sends. It includes the text, each
  widget's JSON Schema, the query, filter, column, format, style and theme schemas, the
  limits and a worked example. A test applies the example.
