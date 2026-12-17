# Docs M1: Foundation, build plan

Spec: `DOCS_PRD.md` (M1). Design: `design/docs-20261215/` (signed off 2026-12-15).

M1 ends deployable. Existing Markdown and HTML artifacts behave exactly as before. A new
`doc` type can be created and edited live by several people at once in a basic Tiptap
editor. The full block set, comments on blocks, AI, templates and import come in later
milestones.

## Key design choices

1. **The Y.Doc is the source of truth for a doc. `artifacts.content` keeps a Markdown
   snapshot derived from it.** Title, description, quota, link previews, the CLI,
   `get_artifact` and version rows keep working without changes. The snapshot is
   rewritten on each debounced store, and a version row is written only when the
   document goes idle or an agent batch lands. That avoids the bloat of one version per
   keystroke.
2. **A new package, `packages/doc`:** the Tiptap extension set (the schema), Markdown to
   ProseMirror JSON and back, ProseMirror JSON to and from Y.Doc, and block ids. Both
   the server (headless) and the web editor import it, so there is exactly one schema.
3. **Hocuspocus 4 sits inside the Hono process.** `createApp` returns an
   `attachRealtime(httpServer)` function that the server entry, the e2e harness and the
   CLI test harness all call. The websocket lives at `/realtime`.
   - Every connection is authenticated with the session cookie and `access.ts`.
   - Anyone without edit rights is read-only on the server.
   - The Y state is stored in `artifact_ydoc`. On SIGTERM, `flushPendingStores()` runs
     before the database closes.
4. **Roles.** `artifact_shares.role` and `artifact_domain_shares.role` take `viewer`,
   `commenter` or `editor`, and existing rows become `commenter`. `access.ts` gains an
   `edit` action. Public readers stay view-only.
5. **Folders are personal.** Two tables: `folders` (nestable) and `folder_items`, unique
   on user and artifact. Filing an artifact needs only view access and never grants
   anything.
6. **Assets are content-addressed files under `DATA_DIR/assets/<sha256[0:2]>/<sha256>`.**
   They are uploaded as a raw-body PUT (no multipart). They are served at
   `/api/assets/:id` with the access rules of the artifact they belong to, and they count
   toward the owner's storage quota.

## Slices (in order; each one ends green on lint, typecheck and test)

| # | Slice | Main files |
|---|---|---|
| 1 | Migration 0013: roles, folders, folder_items, assets, artifact_ydoc. Add `doc` to `ARTIFACT_TYPES`, and make every branch that only knows "markdown" or "not markdown" explicit (title, description, view, comments, MCP format, web Body, sidebar icons). | db/schema.ts, migrations, shared/index.ts, the files listed in the map |
| 2 | Roles: `access.ts` gets an `edit` action. Sharing routes and the API take a role. The share dialog gets a role picker. Tests in the access matrix. | access.ts, sharing.ts, routes/sharing.ts, ShareDialog.tsx |
| 3 | Folders: service, routes, OpenAPI, and a sidebar tree with Move to… and drag. | folders/service.ts, routes/folders.ts, Sidebar.tsx |
| 4 | Assets: service, upload and serve routes, quota. | assets/service.ts, routes/assets.ts, config.ts |
| 5 | `packages/doc`: schema, the Markdown round-trip (with a test corpus), Y.Doc conversion and block ids. | packages/doc |
| 6 | Realtime: Hocuspocus, auth, read-only enforcement, persistence, snapshot and version on idle, SIGTERM flush, and a hook in all three harnesses. A websocket test proves a viewer cannot write. | realtime/*.ts, index.ts, e2e/src/server.ts |
| 7 | Web: "New doc", and a doc page with the Tiptap editor, collaboration carets and basic blocks. Image upload goes to assets. Restyle the app shell to the signed-off look (tokens and sidebar). | web/src/pages/Doc.tsx, styles.css, Sidebar.tsx |
| 8 | Spike: suggestion marks (insert, delete and format), with author and source, and two people suggesting at once. Findings go in `plans/docs-suggestions-spike.md`. | packages/doc/src/suggest |

## Done when

- Existing CLI, MCP, REST and e2e tests pass unchanged, apart from tests that assert the
  old two-type error text.
- Two browsers edit one doc live, with carets showing. A viewer's socket cannot change
  it.
- Restarting mid-edit loses no update the server acknowledged.
- The Markdown snapshot of a doc round-trips the corpus without loss.
- Folders and roles work in the UI.

## Status (2026-12-15)

| # | Slice | State |
|---|---|---|
| 1 | Migration and type branches | Done |
| 2 | Roles | Done |
| 3 | Folders | Done: server (10 tests) and sidebar tree with drag, Move to… and folder menu (9 tests). |
| 4 | Assets | Done (12 tests). Uploads are a raw-body POST to `/api/artifacts/:id/assets`; the type comes from the bytes, SVG is download-only. |
| 5 | `packages/doc` | Done (123 tests) |
| 6 | Realtime | Done (9 websocket tests, including viewer writes dropped, access revoked mid-session, and shutdown flush) |
| 7 | Web | Done. Editor checked in two live browsers: slash menu, selection toolbar, carets, image upload, view-only. Shell restyled to the signed-off look, light and dark. |
| 8 | Suggestion spike | Done: go. See `plans/docs-suggestions-spike.md`. |

Changed from the plan above:
- The realtime server is reached with `realtimeOf(app).attach(httpServer)`, not a function returned by `createApp`, so `createApp`'s return type stays the Hono app every caller already uses.
- Assets live next to the database (`ASSETS_PATH`, defaulting to `<database dir>/assets`); there is no `DATA_DIR` setting.
- A version is recorded after two minutes of quiet, or when the text differs from the last version at shutdown, never per keystroke.
- A whole-content update to a doc through the API, CLI or MCP merges into the live document as a minimal diff, so open editors keep their place.

All checks green: lint, typecheck, 1,289 unit tests (shared 20, doc 123, web 94, server 917, cli 135) and 89 e2e. Nothing committed yet.
