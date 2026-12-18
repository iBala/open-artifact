# Dashboards: architecture

Status: built on branch `dashboards` (see Build status at the end). Decisions and the first external review of 2026-12-17 applied. Builds on Docs (`DOCS_PRD.md`, merged as a9075c1).

## Goal

A `dashboard` artifact type that any Open Artifact user can create from the web app, the CLI, or any agent over MCP or REST. It must also embed cleanly in another product. Nothing in it knows about a particular host, domain or channel.

A dashboard is an ordinary artifact, like a doc. A person builds it in the UI from components, or has their agent do the same through operations. An agent always acts as a signed-in user, with that user's permissions.

What we're optimising for, in order:

1. **Complete control by outside agents.** Every change a person can make in the UI is also an operation an agent can call. This covers structure, widgets, data, filters, layout, text, theme, sharing, versions, comments and the artifact's whole lifecycle.
2. **Speed.** An operation applies in milliseconds. Filtering and sorting happen in the browser. Refreshing swaps in a dataset.
3. **Low cost.** No model call runs inside Open Artifact unless someone asks for one. The calling agent does the thinking.
4. **Embeddable.** Dashboards can run under a host's path or in a frame, with the host's sign-in and the host's look.
5. **Styleable.** Theme settings apply at the workspace, dashboard and widget levels. There is no custom CSS.

Out of scope for v1: snapshots (PNG images of a dashboard), custom CSS, SQL or warehouse connectors, cross-filtering by clicking a chart, alerts, and maps.

## 0. Foundation: refactor before dashboards

Docs was built as the first typed artifact, and it shows: about 50 `type === 'doc'` (or `'markdown'`, `'html'`) branches across 25 files, MCP tool schemas written by hand apart from REST validation, and comment anchors specific to HTML and docs. Adding dashboards on top would double each of these. So the first milestone extracts what Docs proved into a shared foundation, moves Docs onto it with no change in behaviour (the existing 1,600 unit and 89 browser tests are the safety net), and only then adds dashboards.

### F1. Artifact type drivers

Each type is a driver registered in one place. The server and the web app ask the registry instead of testing the type.

```ts
interface ArtifactTypeDriver<Op, Read> {
  type: 'html' | 'markdown' | 'doc' | 'dashboard';
  live: boolean;                                    // has a Y.Doc (doc, dashboard) or plain content (html, markdown)
  create(input: unknown, caller: Caller): Initial;  // from markdown, a template, a spec, an import
  ops: { schema: ZodType<Op>; apply(y: Y.Doc, ops: Op[], opts: ApplyOptions): ApplyResult };
  guard(before: Y.Doc, update: Uint8Array, role: Role): GuardResult;  // what a commenter or viewer may change live
  project(y: Y.Doc): Projection;                    // title, text for search and descriptions, outline, referenced blobs
  read(y: Y.Doc, view: ReadView): Read;             // the compact read agents get
  anchors: AnchorResolver;                          // validate and re-find comment anchors
  guide(): Guide;                                   // what doc_guide / dashboard_guide return
  exports: ExportFormat[];
}
```

The web app has a matching registry of lazily loaded viewer and editor components. HTML and Markdown become drivers too, with `live: false`.

### F2. One pipeline for operations

`edit_doc`, `edit_dashboard` and their REST twins stay separate for agents, because a named tool with its own schema is easier for a model to use. Underneath, they call one kernel: `applyBatch(artifact, caller, ops, {base_revision, idempotency_key, dry_run, mode})`.

The kernel handles, once for every type:
- the access check and the token's scopes;
- the page lock;
- idempotency;
- the revision check;
- running the driver's `apply` inside the realtime transaction;
- the version record;
- who made the change (person, agent or AI);
- emitting events.

The current doc-ops route and `edit_doc` move onto it.

### F3. One schema source

Each type's operations, reads and widget props are defined once in Zod, inside the type's package. MCP `inputSchema`, REST validation and the OpenAPI document are generated from those schemas, so the two ways in can't drift apart. Today the MCP schemas are hand-written JSON.

### F4. One caller

Sessions, API tokens, MCP OAuth tokens and host tokens all resolve, in one middleware, to the same object:

```ts
Caller { user, workspace, scopes, via: 'session' | 'token' | 'mcp' | 'host', actor?: host_id }
```

The access layer takes a `Caller` everywhere. It's where workspace membership and token scopes are checked, once. Every caller is a user (§4).

### F5. Blobs with references

Assets become content-addressed blobs with an explicit reference table, `(artifact, blob, kind)`. Images, imported files and dataset versions all use them. References are recorded per version, not only for the current state. The orphan sweep deletes a blob only when no retained version refers to it, so it no longer has to scan doc content for asset links.

**Retention for dataset blobs.** A blob is kept while it belongs to the current revision, to a labelled version, or to one of the last 10 versions of that dataset. Older unlabelled dataset versions expire. Restoring a version whose data has expired restores the structure and shows "This version's data has expired. Refresh to load current data." Images and imported files are kept while any retained version uses them, as today.

### F6. Comment anchors any type can use

A thread's anchor becomes `{kind, target, data}`:
- `kind` is one of `document`, `heading`, `element`, `block`, `widget`, `datum`;
- `target` is the stable id;
- `data` is JSON specific to the kind, such as a quote or a data point's key.

The type's driver validates the anchor and re-finds it when the content moves. Existing columns migrate into this shape.

### F7. Events

Changes emit events: `artifact.created`, `artifact.updated`, `artifact.deleted`, `comment.created`, `comment.mentioned`, `share.changed` and `data.refreshed`. They go to an in-process bus. Notifications, the AI responder, re-authorising live connections, search indexing and webhooks all subscribe to it, instead of being called directly from each route.

The in-process bus is not durable: a deploy can drop events in flight. That's fine for the subscribers that act immediately, but not for webhooks, which promise retries for 24 hours. So the webhook subscriber writes each event into a `webhook_deliveries` table in the same transaction as the change that caused it (an outbox). A small worker sends from that table, records each attempt, and retries with backoff. Webhooks therefore survive restarts.

## 1. Model

### Structure and data are stored separately

The **dashboard's structure** lives in a Y.Doc, like a doc. That covers meta, theme, layout, widgets, filters, and references to datasets. The structure is small, live, versioned, and edited through operations.

**Datasets** live outside the Y.Doc, as immutable versioned blobs: gzipped JSON rows plus a typed schema, stored with the asset store. The structure points at `{datasetId, version}`. The reasons:

- Storing rows in Yjs inflates the doc's state with every refresh. The leftover history from deleted rows stays forever, and the 16 MB cap on a doc's state would be reached quickly.
- Each open dashboard room would also hold every row in server memory.
- Blobs can be cached by version (ETag, immutable), so viewers download them once and the browser keeps them.
- A refresh then means writing a new blob and swapping one pointer. That is a single small Yjs update, and anyone watching sees it live.

```ts
interface Dataset {
  id: string;                        // d:xxxx
  version: number;
  schema: Column[];                  // required; inferred and stored if the caller omits it
  rows: Record<string, unknown>[];   // or one object for scalar datasets
  asOf: string;                      // ISO time the data describes
  access: 'shared' | 'per_viewer';   // see below and §5
  source?: DataSource;               // where a pull refresh fetches it; required when per_viewer
}
interface Column { key: string; label?: string; type: 'string'|'number'|'integer'|'boolean'|'date'|'datetime'; format?: Format; unit?: string; currency?: string }
```

Limits per dataset: 100,000 rows and 20 MB uncompressed, both settable by the admin. Above that, the host aggregates before sending.

**Shared or per viewer.** A `shared` dataset is the same for everyone who can see the dashboard, and its rows are stored in a blob. A `per_viewer` dataset differs by person, for example when prices are masked for some people. For a `per_viewer` dataset the dashboard stores only its schema and source, **never any rows**, not even the creator's. Every load, by anyone including the creator, fetches rows for that person through the pull protocol (§5). Everything that shows values computes them per caller from that person's rows: the first view, `read_dashboard`, `headline_summary` and exports. `put_dataset` with rows is refused for a `per_viewer` dataset. Without this rule, the creator's unmasked rows would sit in the shared blob and reach every viewer on first load.

### Widgets query the data; they don't hold results

If every widget showed numbers worked out in advance, the filters couldn't change them. Instead, each widget declares a small query over a dataset. The browser evaluates it, in a Web Worker, against the current filters:

```ts
interface Query {
  dataset: string;                                   // dataset id
  where?: Condition[];                               // widget-level, ANDed with dashboard filters
  groupBy?: string[];
  measures?: { key: string; agg: 'sum'|'avg'|'min'|'max'|'count'|'count_distinct'|'first'|'last'; as?: string }[];
  computed?: { as: string; expr: string }[];         // a small arithmetic expression language, no function calls
  sort?: { key: string; dir: 'asc'|'desc' }[];
  limit?: number;
}
```

**One query engine, in two places.** `packages/dashboard/src/query.ts` is pure TypeScript with no browser or Node globals. The browser runs it in a Web Worker for viewing. The server runs the same code for `read_dashboard`'s computed values and for `headline_summary`, so the two can't disagree.
- `computed.expr` is parsed by a small parser for arithmetic, comparisons and field names. There's no `eval` and no `new Function`. Null and division by zero give null instead of throwing.
- Guards on the server: at most 5,000 groups per query and 50 ms of work, after which the query stops with an error that names the widget. The browser applies the same group limit, so one bad widget can't freeze the page.

This keeps the whole loop free of model calls: data arrives once, and every view is computed in the browser. A query with no `groupBy` and no `measures` shows rows exactly as they are. Hosts that prefer to aggregate everything themselves can work that way.

### Layout

- A 12-column grid. Each widget has `{x, y, w, h}`.
- There's an optional layout for small screens. Without one, widgets stack in reading order.
- Optional sections and tabs, each with a title, holding widgets.
- Every widget, filter, section and dataset has a stable id (`w:`, `f:`, `s:`, `d:`, like `b:` in docs). Comments, operations and suggestions all address things by id.

### Widget catalogue

**v1 core:**
- **Numbers:** `kpi` (a value with a change and a sparkline), `kpi_row`.
- **Charts:** `bar` (grouped, stacked, horizontal), `line`, `area`, `donut`.
- **Tables:** `table` (sort, search, pagination, conditional formats, link and badge columns, CSV export).
- **Content:** `text` (extended Markdown, rendered by the doc package), `callout`, `heading`, `divider`, `embed` (any artifact, including a doc).
- **Controls:** filter controls can also sit in the grid as widgets, not only in the top bar.

**v1.1:** `combo`, `scatter`, `funnel`, `heatmap`, `pivot`, `progress`/`gauge` and `image`. The model, operations and guide are designed for the whole list from the start, so adding these is new renderers, not new plumbing.

Each widget type has a Zod schema in `packages/dashboard/src/widgets.ts`. The same schema drives validation, the guide that agents read, and the editor's settings panel.

### Theme

- **Tokens:** colours (surface, text, accent, positive, negative, chart palette), font family, scale, radius, density, chart style, and light/dark.
- **Where they're set:**
  - workspace defaults (a host's brand);
  - dashboard overrides;
  - per-widget style properties (colour, emphasis, number format, hiding the title).
- **Rendering:** tokens become CSS variables on the dashboard's root element. Nobody writes raw CSS: not people, agents or hosts.

## 2. Operations: the one way to change anything

An agent, the REST API, the web editor and the optional composer all send the same operations through one validator. That's the `edit_doc` design again, in a new package, `packages/dashboard`, with `ops.ts`, `ydoc.ts`, `safety.ts`, `query.ts`, `ids.ts` and `widgets.ts`.

**Batch rules:**
- A batch applies in full or not at all.
- An optional `base_revision` rejects the batch if the dashboard has moved on since.
- An optional `idempotency_key` makes a repeated call a no-op.
- An optional `dry_run` validates without applying.
- `mode` is `direct` or `suggest`, following the dashboard's "AI on this doc" setting.

The response returns the new revision, the ids of anything created, and a short summary of the change.

**Errors that teach**, for example: `w:k3 (bar): y_keys[1] "total_valu" is not a column of d:po; did you mean "total_value"?`. Every error names the item and the field, and suggests the fix when there is one.

| Group | Operations |
|---|---|
| Dashboard | `create`, `duplicate`, `delete`, `rename`, `set_meta` (description, tags, metrics, dimensions, sensitive), `set_theme`, `set_settings` (export allowed, AI mode, refresh policy) |
| Widgets | `add_widget`, `update_widget` (a partial patch), `replace_widget`, `change_widget_type` (keeps the id and any props that still fit), `move_widget` (position, size, section), `duplicate_widget`, `delete_widget` |
| Layout | `add_section`, `update_section`, `move_section`, `delete_section`, `set_layout` (several positions at once), `set_mobile_layout` |
| Filters | `add_filter`, `update_filter`, `delete_filter`, `set_default_filters` |
| Data | `put_dataset` (create, or replace with a new version), `append_rows`, `patch_rows` (by key column), `delete_dataset`, `set_data_source`, `set_dataset_access` (switching to `per_viewer` drops the stored rows from every retained version) |
| Text | `set_text` on `text`, `callout` and `heading` widgets, with the same `find`/`text` behaviour as docs |
| Lifecycle | `list_versions`, `restore_version`, `label_version` |
| Sharing | the existing share tools, extended with the workspace scope (§4) |
| Comments | the existing comment tools, plus anchors to `widgetId`, and to a chart's data point through `{widgetId, key}` |

**Reads cost agents little.** `read_dashboard` returns the outline (sections, widgets with their props, filters), each dataset's schema, row count and three sample rows, and **the computed values each widget currently shows**. That last part lets an agent check its own work without downloading any rows. `read_dataset` pages through rows when an agent really needs them.

**Discovery.** `dashboard_guide` returns the widget catalogue as JSON Schema, how to choose a widget for a given shape of data, the query language, the theme tokens, and the limits. `find_dashboards` searches the dashboards the caller can see, using FTS5 over title, description and tags, plus overlap of metrics and dimensions. It returns `match_score` with its parts, so the ranking can be explained.

**MCP and REST are one contract.** Every MCP tool has a REST twin under `/api/v1/dashboards/...`, with the same names, inputs and errors. An OpenAPI document is generated from the Zod schemas.

**Permissions** are the user's, limited by the token's scopes:
- Every call acts as a signed-in user. An agent can never do more than its user could do in the UI.
- The consumer MCP keeps today's safety rules: it can't delete and can't make anything public.
- A host token gets the scopes the admin granted that host (§4). These can include `dashboards:delete`, which still only works where the user may delete.

### The composer is optional

`compose_dashboard` takes `{intent, datasets}` and returns operations. It runs on the existing server AI, with its key, quotas and `ai_usage`. It always returns a `dry_run` preview unless the caller asks for `apply: true`. It saves agents that are weak at structure some work, but no other operation depends on it. "@AI" on a widget comment uses the same path.

## 3. Refresh and `headline_summary`

- **Push.** The host or an agent calls `put_dataset`, or `refresh` with several datasets at once. No model is involved. A new structure version is recorded only if the shape of the data changed. Every refresh moves `as_of` forward.
- **`headline_summary`** is built from a template, never by a model. It's made of the KPI widgets' current values and changes, for example "Open POs 128 (+12%), Value ₹4.2 Cr". If a dashboard has no KPIs, it falls back to the dashboard's description.
- **A schema change** that breaks a widget (a missing column) doesn't fail the refresh. That widget shows a clear error, the refresh response lists the broken widgets, and an agent can fix them with operations.

## 4. Workspaces and the host sign-in protocol

### Workspaces are a general feature, not just for hosts

- One instance per project. Inside an instance there are workspaces, which are the tenants.
- `workspaces` and `workspace_members` tables, with roles `member` and `admin`. A user can belong to several workspaces and works in one at a time, with a workspace switcher in the app. A standalone install has one default workspace that everyone belongs to, so nothing changes for today's users.
- Artifacts, folders and templates carry a `workspace_id`. Other tables are reached through their artifact or user.
- One check in the access layer covers the HTTP routes, MCP, search, realtime rooms and webhooks:
  - every access check requires the viewer to be a member of the artifact's workspace;
  - sharing a dashboard only offers people in the same workspace.
- Sharing scopes become: `private`, `named`, `workspace` (new), `domain`, and `public`.
  - `public` is refused when the workspace forbids it or the dashboard is marked `sensitive`.
  - Link expiry and verified links (from Docs) work as they do today.

### Registering a host

An instance admin registers a **host app**. Each host app has:

- `host_id`;
- the signing keys it trusts, as a JWKS URL (preferred) or an uploaded public key. ES256 or EdDSA; HS256 only with a dev flag;
- the workspaces it may act for;
- its allowed embedding origins, which become the CSP `frame-ancestors`;
- the data endpoint for pull refreshes (§5);
- the webhook URL and secret (§7);
- the scopes it's granted, from: `dashboards:read`, `dashboards:write`, `dashboards:delete`, `docs:*`, `share:workspace`, `share:public`, `comments:*`.

### Two kinds of credential

**A. Server to server, for the host's backend and its agents.** OAuth 2.0 client credentials, using `private_key_jwt` (RFC 7523). The host signs a short assertion and gets back an access token (15 minutes).

- **Always as a user:** the assertion must name the user (`sub`) and the workspace (`wid`). There's no anonymous or service identity. The token carries `act: host` and the user as its subject, access checks run as that user, and what the agent creates belongs to that user.
- The `/token` endpoint gains this grant type, next to the ones it serves for MCP today.

**B. User sign-in, for people opening dashboards in the host.** The host signs a **launch token**: a JWT that expires within 60 seconds and can be used once.

- **Claims:**
  - `iss` (host_id), `aud` (the instance), `sub` (the host's user id);
  - `email`, `name`, `wid` (the workspace to open), `roles`;
  - `exp`, `jti`, and optionally `return_to`.
- **Exchange:** the browser sends it to `POST {base}/auth/host/launch`. Open Artifact checks the signature, audience and expiry, and checks that the `jti` hasn't been seen. It then creates or updates the user and opens an Open Artifact session.
- **Users:** people are identified by `(host_id, sub)`, not by email, so the same email in two workspaces never merges into one account.
- **Roles:** host roles map to workspace roles through a table the admin sets per host. They don't map to roles on individual artifacts; those still come from sharing.
- **Sessions:**
  - **Same origin (recommended):** the host proxies Open Artifact under its own domain at `OA_BASE_PATH`. The session cookie is then first-party, which avoids the blocking of third-party cookies in browsers.
  - **Cross-origin frame:** the session token stays in the frame's memory, never in a URL or storage. The handshake runs in this order:
    1. The frame loads `{base}/embed/:id` and posts `oa:ready` to its parent, targeting each registered origin of the host. It never targets `*`.
    2. The host checks `event.origin` and posts `{type: 'oa:launch', launch_token}`: the single-use, 60-second launch token, never a session token.
    3. The frame checks that the message came from a registered origin and exchanges the token itself at `POST {base}/auth/host/launch`. It keeps the session token in memory. When the session expires it posts `oa:session-expired`, and the host repeats step 2.
  - Sessions last 8 hours. The host can end them early with `POST /api/v1/hosts/sessions/revoke {sub}`, which also closes that user's open live connections.

## 5. Viewers refreshing the data (pull)

Viewers can refresh. The question is whose data the result is, and where it goes.

- **A dataset's source** is `{host_id, dataset: "<logical name>", params: {...}}`.
  - The host URL comes from the host's registration, never from the artifact. So a dashboard can't point Open Artifact at an arbitrary address.
  - The host publishes the parameter schema for each logical dataset, and Open Artifact checks params against it.
- **The call.** Open Artifact sends `POST <host data endpoint>` with a request signed by **Open Artifact's own key**. The host verifies it through Open Artifact's JWKS at `/.well-known/jwks.json`.
  - The body is `{viewer: {sub, wid}, artifact, dataset, params, filters, request_id}`.
  - **The viewer's own token is never forwarded.** The host applies its own access rules and masking for that viewer.
- **The answer** is `{schema, rows, as_of, scope: 'viewer' | 'workspace', max_age}`.
  - **`scope: 'workspace'`:** allowed only for `shared` datasets. The result is the same for everyone. It's written as a new shared dataset version, like a push, and everyone watching sees it.
  - **`scope: 'viewer'`:** allowed only for `per_viewer` datasets (§1). The result is only for that viewer, so it's **never written into the dashboard**. It's served to that viewer alone and cached per `(artifact, dataset, params, viewer)` for `max_age`. Exports by that viewer use it, and nobody else ever sees it.
  - This rule matters for hosts that mask prices per user. If one viewer's masked or unmasked rows were written into the shared dashboard, every other viewer would see them.
- **Load control:**
  - concurrent identical refreshes share one call to the host;
  - each viewer and each dashboard has a rate limit;
  - the host call times out after 10 seconds;
  - if a refresh fails, the last data stays on screen with a "Couldn't refresh" note.

## 6. Snapshots: later

Not in v1. When we add them, they'll be login-only (no anonymous image links), render as the signed-in caller would see the page, and run in a separate browser service so the main image stays slim. Nothing in v1 should block that: the reading view must render without the app shell, and its data loading must work for a token that acts as a user.

## 7. Embedding and events

- **Sub-path:** `OA_BASE_PATH` makes every route, asset path, cookie path, MCP and OAuth endpoint, and the live-editing websocket live under the prefix.
  - This is cross-cutting work with its own milestone.
  - Tests run the whole e2e suite twice: once at `/`, once at `/artifacts`.
- **Embed view:** `/{base}/embed/:id?theme=&filters=&chrome=none` shows the dashboard with no app chrome.
  - Events it sends: `oa:ready`, `oa:resize` (its height), `oa:filters-changed`, `oa:widget-click`, `oa:comment-created`.
  - Commands it accepts: `oa:set-filters`, `oa:set-theme`, `oa:refresh`.
  - Every message is checked against the host's registered origins.
- **Webhooks** are a general feature for each workspace, not only for hosts.
  - Events: `comment.mentioned` (including `@agent` and `@<host>`), `comment.created`, `dashboard.updated`, `dashboard.refreshed`.
  - Each delivery is signed with HMAC-SHA256 and a timestamp, and carries an event id for idempotency.
  - Failed deliveries retry with backoff for 24 hours, and there's a delivery log in settings.
  - The payload follows the `sensitive` setting. For example, `quoted_text` is left out on sensitive dashboards unless the host's scope allows it.
  - Connected agents keep receiving @agent requests over MCP as they do today. A webhook is one more way to deliver the same thing.

## 8. Speed and cost budgets

- **Applying operations:** under 30 ms on the server for a batch of up to 50 operations, excluding network.
- **First view:** usable within 1 second on a mid-range laptop for 10,000 rows. Changing a filter re-renders in under 100 ms.
- **Download size:** the dashboard viewer (v1 core) is its own lazily loaded chunk, under 250 KB gzipped including the chart library. The editor loads separately, only for people who edit. Choose the library by measuring; for a small one, consider uPlot plus our own SVG for donuts, funnels and heatmaps, or ECharts with only the parts we use.
- **Big tables:** tables of more than 200 rows use virtual scrolling.
- **Model calls:** zero for create-by-operations, edits, refreshes and filtering. Only `compose_dashboard` and @AI use a model.
- **Server memory:** the structure's Y.Doc is typically under 100 KB. Datasets stream from blob storage and are never held in a room.

## 9. Where the received spec differs

| Received spec | Change | Why |
|---|---|---|
| Hosts send `data + intent`; the server's AI writes the widgets (§1, invariant 2) | Operations come first; the composer is optional | Faster, no model cost, and agents keep full control |
| Datasets live inside `spec` in the Y.Doc | Datasets are versioned blobs that the doc points to | Every refresh would inflate the doc's state and hit the 16 MB cap |
| Widgets bind pre-computed fields | Widgets declare queries, evaluated in the browser | Otherwise filters can't change KPIs or charts |
| 7 operations, widgets and filters only | Every action is an operation (§2) | Requirement: anything a person can do, an agent can do |
| Viewer refresh writes "viewer-redacted" data through `refresh_dashboard_data` | Results scoped to one viewer are never stored in the shared dashboard | One viewer's masked prices would leak to everyone, or be wrongly hidden from them |
| The viewer's host token is forwarded to `OA_HOST_DATA_PROXY_URL` | Open Artifact signs the request with its own key; the URL comes from the host's registration | Avoids token leaks and requests aimed at arbitrary addresses |
| `tenant_id` on 4 tables | Workspaces, checked once in the access layer | 30 tables; only one check is sure to cover all of them |
| HS256 shared secret, roles passed straight through | JWKS keys, single-use launch tokens, a role map, revocation | Keys can rotate, a token can't be replayed, and sign-in can be cut off |
| PNG snapshots in M2 | Not in v1 | Decided 2026-12-17; to be designed later as a separate, login-only service |
| Design tokens from `design/familiar-20260919` | The current Outline-style look, plus theme tokens | The September Notion look was replaced on 2026-12-15 |
| "Agents cannot delete artifacts" applies to every caller | An agent has its user's permissions, limited by the token's scopes | Host agents need full CRUD; the consumer MCP stays restricted |
| `headline_summary` returned from a refresh with no model calls | Built from a template using the KPI values | Keeps the promise of no model calls |
| `OA_*` settings for one host | A host-app registry, so one instance serves many hosts | Keeps Dashboards independent of Varth |

The received spec also cites some paths that don't exist. `packages/server/src/ops/` holds backup and conversion scripts, not the operations engine, which is in `packages/doc/src/ops.ts` and `http/routes/doc-ops.ts`. `packages/server/src/render/` doesn't exist.

## 10. Milestones

0. **D0: Foundation.** F1 to F7, with Docs, HTML and Markdown moved onto them and no change in behaviour. The whole existing test suite passes unchanged, apart from tests of the internals that were replaced.
1. **D1: Model and operations.**
   - `packages/dashboard`: widgets, query engine, operations, validation and the Yjs bridge.
   - The dataset blob store.
   - `dashboard_guide`, `create_dashboard`, `read_dashboard`, `edit_dashboard`, `find_dashboards`, `put_dataset` and `refresh`, over MCP and REST.
   - Unit tests for every operation and every error.
2. **D2: Viewer and editor.**
   - The renderer for the v1 core catalogue, the theme tokens, and filters kept in the URL.
   - Editing: drag, resize and a settings panel.
   - Comments on widgets, versions, CSV export, and embedding dashboards in docs.
3. **D3: Workspaces and the host protocol.**
   - Workspaces and the access-layer check.
   - The host registry, client credentials, launch tokens, role mapping and revocation.
   - Pull refresh, with results scoped to the workspace or to one viewer.
   - Webhooks.
4. **D4: Embedding.** `OA_BASE_PATH`, the embed view and its `postMessage` messages, and a separate token flow for frames on another origin.
5. **D5: Composer.** `compose_dashboard` and "@AI" on widgets.

D0 makes Docs easier to extend as well. D1 and D2 are useful on their own to every Open Artifact user.

## Decided (2026-12-17)

1. Theme settings only; no custom CSS.
2. Users can belong to several workspaces, even if hosts start with one each.
3. Every action belongs to a signed-in user. A host's agent acts as its user; there are no service identities.
4. No snapshots in v1.

## Build status (2026-12-18)

D0 to D5 are built on branch `dashboards`, not yet merged.

**What shipped**
- D0: type drivers, the ops kernel (`applyBatch`, with an author override for the AI), Zod as the one schema source, one `Caller`, blobs with per-version references and dataset retention, generic comment anchors, and events with a durable webhook outbox. Docs, HTML and Markdown run on them. Comment and share events are written in the same transaction as the change, and name the real actor: the person, how they acted, and the agent connection or host.
- D1: `packages/dashboard` (model, query engine, operations, validation, Yjs bridge, guide, headline), the dataset blob store, and the MCP tools with REST twins.
- D2: the viewer and editor, filters in the URL, widget comments, versions, CSV export, and dashboards embedded in docs. The viewer is about 190 KB gzipped including the app shell. The editor adds about 108 KB; the doc package loads only when a text widget's Markdown is checked.
- D3: workspaces, the host registry, client credentials, launch tokens, role maps, pull refresh (shared or per viewer, with the viewer's filters sent to the host), and webhooks per workspace.
- D4: `OA_BASE_PATH`, the embed view, `postMessage`, and `embed.js`. Every other HTML page sends `frame-ancestors 'self'`.
- D5: `compose_dashboard` and "@AI" on widgets.
- A dashboard marked sensitive can't be made public on any path. Marking a public one sensitive closes its link.

**Verified:** lint, typecheck, unit tests (shared 20, doc 188, dashboard 155, server 1,442, web 237, cli 138), e2e 98 at `/` and 98 at `/artifacts`, and a Docker build that boots at both.

**Known gaps**
- `comment.mentioned` is recorded just after the comment's transaction, not inside it.
- Versions written when a live editing session goes idle are credited to the server, not to the people who typed.
- Until the doc package has loaded, the editor's instant check accepts any Markdown. The server still checks every batch.
- Host tokens aren't accepted on `/mcp`.
- An HTML or Markdown artifact embedded in a dashboard that a host frames from another origin is probably refused by the artifact's same-origin framing rule. Not checked in a browser.

