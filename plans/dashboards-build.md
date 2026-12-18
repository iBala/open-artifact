# Dashboards build plan

Source of truth: `DASHBOARDS_PRD.md`. Branch: `dashboards`. Nothing is committed until the end; the lead (the main session) commits.

## Phases

| Phase | Lane | Scope | Depends on |
|---|---|---|---|
| 1 | foundation | D0: F1–F7, with Docs, HTML and Markdown moved onto them, no behaviour change | – |
| 1 | dashboard-core | `packages/dashboard`: model, widgets, query engine, ops, Y.Doc bridge, validation, guide, headline | – |
| 2 | server-dashboards | D1 server: dashboard driver, dataset blob store, MCP + REST tools, `find_dashboards` | phase 1 |
| 2 | web-dashboards | D2: viewer, editor, filters in the URL, comments on widgets, versions, CSV, embed in docs | phase 1 |
| 2 | workspaces-host | D3: workspaces, host registry, client credentials, launch tokens, pull refresh, per-viewer datasets, webhooks | phase 1 |
| 3 | embed | D4: `OA_BASE_PATH`, the embed view and `postMessage` | phase 2 |
| 3 | composer | D5: `compose_dashboard`, "@AI" on widgets | phase 2 |

## Migration numbers (reserved)

- 0016 blobs and blob references (foundation, F5)
- 0017 generic comment anchors (foundation, F6)
- 0018 webhook outbox (foundation, F7)
- 0019 dashboards: datasets and dataset versions (server-dashboards)
- 0020 workspaces and membership (workspaces-host)
- 0021 host apps, host identities, launch-token jti, role map (workspaces-host)
- 0022 webhooks per workspace (workspaces-host)
- 0023 host dataset catalogue (pull-refresh)

## Rules for every lane

- Work in this checkout on branch `dashboards`. Never commit, push, stash, reset or check out other branches.
- Other lanes edit the same tree at the same time. Touch only the files your brief gives you. In shared files (`packages/server/src/http/app.ts`, `packages/server/src/db/schema.ts`, `packages/shared/src/index.ts`, the root `package.json`), make small additive edits, and re-read the file immediately before each edit.
- Never revert or reformat a change you didn't make. If another lane's change breaks your build, stop and report it; don't fix their code.
- Use only your reserved migration numbers.
- Run your own package's tests, typecheck and lint. Don't run the Playwright e2e suite; the lead runs it between phases.
- Write tests first where the PRD defines behaviour. Every op and every validation error gets a unit test.
- Stop only the processes you started.
- Finish with a report: what you built, files touched, test counts, deviations from the PRD and why, and anything left undone. Be explicit about gaps; don't claim done for anything you didn't verify.

## Status

| Lane | Status | Notes |
|---|---|---|
| foundation | done | lead verified: lint, typecheck, unit (shared 20, doc 188, dashboard 148, server 1,238, cli 138), e2e 89 |
| server-dashboards | done | 1,348 server tests; 13 MCP tools + REST twins; per_viewer hook `dashboardsOf(context).viewerRows`; no 0019 drizzle snapshot json (fix at integration) |
| web-dashboards part 2 | done | 222 web tests, 7 e2e; viewer ~194 KB gzip incl. shell, editor ~621 KB; filters not passed to hosts; e2e server stop hangs on live sockets |
| embed | done | e2e 98/98 at / and at /artifacts; docs/embedding.md; embed.js |
| integration | running | integration list below + full verification + Docker |
| package-fixes | done | engine exports theme/layout helpers, web copies deleted; accent #3141f5; date cache: 6 date widgets on 10k rows 35–39 ms → 8–9 ms |
| workspaces-host | done | 68 new tests; host protocol write-up in its report; no drizzle snapshots for 0020–0022; host tokens not accepted on /mcp |
| pull-refresh | done | 29 tests; host data protocol in its report; viewer/refresh wiring handed to web part 2; no drizzle snapshot for 0023 |
| composer | done | 20 tests; Ask AI bar handed to web part 2; compose suggestions credited to caller, not AI (kernel has no author override) |
| web-dashboards part 1 | done | Self-contained components in packages/web/src/dashboard/, not wired in yet |
| integration | done | see "Integration list" below; full verification 2026-12-18 |
| dashboard-core | done | 148 tests; API in packages/dashboard/README.md. Dockerfile must copy packages/dashboard once the server imports it. |

## Integration list (after embed + package-fixes)

All done 2026-12-18.

- [x] Doc suggestions (`POST /api/artifacts/:id/suggestions`) and the AI comment responder's suggestions go through `kernel.applyBatch`.
- [x] Comment and share events are recorded in the change's transaction (`events.atomically`); `comment.mentioned` is still recorded just after, in its own.
- [x] Events carry the real actor: person, `via`, and the MCP connection or host (`connectionId`, `hostId`; `connection_id`, `host_id` in webhook payloads), ArtifactService included.
- [x] Kernel author override (`BatchOptions.author`): composer and "@AI" changes are credited to the AI, and the caller is still the one access-checked.
- [x] Filters passed to hosts on viewer pulls (page, reader, doc embed, embed view); per_viewer rows re-fetch 400 ms after filters settle; shared datasets untouched.
- [x] Sensitive → public refused on every path (REST, host token with `share:public`; MCP has no public tool). Marking a public dashboard sensitive closes the link, and the access facts read it as private meanwhile.
- [x] Drizzle snapshots 0019–0023; `drizzle-kit generate` reports no changes.
- [x] e2e server stop() closes upgraded sockets (embed lane).
- [x] `frame-ancestors 'self'` on every HTML response except `/embed/:id`.
- [x] Editor chunk: the doc package loads only when Markdown is checked; ~495 KB → ~108 KB gzip beyond the app entry.
- [x] Full suites: lint, typecheck, unit, e2e at `/` and `/artifacts`, Docker build and boot at both.
