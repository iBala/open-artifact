# PRD — Docs

**Status:** Draft, 2026-12-15. Needs the owner's sign-off.
**Owner:** Bala
**Supersedes:** the v1 cut in `TYPED_ARTIFACTS_V1_SCOPE.md`. The architecture in
`TYPED_ARTIFACTS_PRD.md` (envelope, type registry, Yjs, ops, validation gate) still holds.
**Look:** `design/familiar-20260919/` (Inter, white, 720px column, comments in the margin).

---

## What Docs is

A native document type that people edit like Notion and agents edit through any harness.
A doc opens in the browser. People write by hand, or ask AI in place, in a comment, or from
their own agent over MCP. Everyone sees the same document live.

The bar: someone who lives in Notion can move their writing here and not miss anything,
except databases (see "Not in Docs v1").

## Decisions (2026-12-15)

1. **Docs is v1.** It keeps the settled stack: Yjs, Hocuspocus in the Hono process, and
   Tiptap 3. Templates, import, suggest mode, AI replies and folders move into v1. Jev
   "Show as" and the theme engine move out.
2. **AI answers through two paths.** A server-side Claude call replies straight away, using
   a key the admin sets with usage limits. Connected agents read and edit over MCP. Edits
   from either path arrive as suggestions unless the person asked for a direct edit in the
   editor.
3. **Folders are personal and nested.** Anyone can file their own artifacts, and any
   shared with them, into folders. Folders never grant access.
4. **Every Markdown artifact becomes a doc** at launch, with a round-trip check. Any that
   fail stay Markdown and are listed. HTML artifacts are unchanged.

---

## 1. Writing and editing

### Editor basics
- **Markdown as you type:** `#`, `-`, `1.`, `[]`, `>`, ```` ``` ````, `---`, `**bold**`,
  `_italic_`, `` `code` ``, `~~strike~~`, `$math$`. Pasting Markdown converts it, and so
  does pasting from Google Docs, Word and web pages.
- **The `/` menu** inserts any block. It searches by name and alias and remembers the
  blocks you use most.
- **Block handle (⋮⋮):** drag to move, or click for turn into, duplicate, copy link to
  block, colour, comment, ask AI and delete.
- **Selection toolbar:** bold, italic, underline, strike, code, link, text and background
  colour, turn into, comment, ask AI and suggest.
- **Keyboard:** Notion's shortcuts, `⌘K` for links, `⌘/` for the command palette, `⌘⇧H`
  for highlight, and `Tab` / `⇧Tab` to indent.
- **Page settings:** icon (emoji or upload), cover image, full width, small text, font
  (sans, serif, mono) and lock page.
- Undo and redo per person. Undoing an AI change removes its whole batch.

### Blocks

| Group | Blocks |
|---|---|
| Text | Paragraph, Heading 1–3, toggle heading, quote, callout (emoji + colour), divider |
| Lists | Bulleted, numbered, to-do, toggle list |
| Code and maths | Code (syntax highlighting, language picker, copy, wrap, caption), maths block and inline maths (KaTeX), Mermaid diagram (live preview) |
| Tables | Table with header row and column, column resize, cell colour, sort, add/remove rows and columns, CSV paste |
| Media | Image (upload, paste, URL; resize, align, caption), video (upload or YouTube/Vimeo/Loom), audio, file attachment, PDF viewer |
| Embeds | Bookmark (link card with preview), embed by URL: YouTube, Vimeo, Loom, Figma, Google Maps, Google Sheets/Slides, X/Twitter, GitHub Gist, CodePen, Miro, Typeform, Spotify. Unknown URLs fall back to a bookmark. |
| Open Artifact | Link to doc, sub-page (a new doc nested under this one), embed artifact (a live HTML artifact or sheet, sandboxed), backlinks list |
| Layout | Columns (2–5, drag to create), table of contents (live, follows headings), breadcrumb |
| Inline | @mention a person, @link a doc, @date or reminder, emoji (`:` picker and `/emoji`), inline maths, footnote, highlight colours |

Every block has a stable id, so comments, links to a block and agent edits survive moves
and edits.

### Read, edit and suggest
A mode switch at the top right, Google Docs style:
- **Reading:** a clean page with no editor chrome. This is what viewers see.
- **Editing:** changes apply directly. Editors and the owner only.
- **Suggesting:** changes show as green insertions and red strikethroughs, with the author
  in the margin. Commenters, editors and AI can suggest. Editors and the owner accept or
  reject them one at a time or all at once.

### Ask AI in the editor
`Space` on an empty line, or "Ask AI" on a selection, opens a prompt with quick actions:
continue writing, improve, shorten, lengthen, fix spelling and grammar, change tone,
simplify, translate, summarise, extract action items, turn into a table, turn into a list,
make a diagram, and draft from an outline. A free-text prompt is also available. The result
appears as a preview with **Accept**, **Discard**, **Try again** and **Insert below**. With
"Suggest" on, it lands as a suggestion. The server-side model does this work (section 3).

## 2. Comments and collaboration

- **Roles** per share: viewer, commenter and editor, set in the share dialog. The owner
  always has full control. Today every share means "can comment". Existing shares become
  commenters.
- **Comments** on a text range or a whole block, shown in the right margin, with threads,
  replies, edit, delete, resolve and reopen, emoji reactions, and a comments panel that
  filters open, resolved and mine.
- **Who sees what:** commenters see open threads. Resolved threads stay hidden behind a
  "Show resolved" filter. The reading view shows no comments and no AI reasoning.
- **@AI looks different from a person:** it gets its own colour and a spark glyph, so
  nobody mistakes it for a teammate.
- **@mention** a person to notify them by email and in-app. If they have no access, the
  mention offers to share the doc with them as a commenter.
- **@AI** in a comment, or the "Ask AI" button on a thread, gets a reply in the thread
  within seconds. If the comment asks for a change, the reply comes with suggestions on the
  doc that are linked to the thread. Anyone in the thread can reply to the AI, and the
  conversation continues.
- **@agent** (or "Send to my agent") queues the thread for the person's connected agent.
  The thread shows "Waiting for Claude Code" until the agent answers through MCP. This uses
  the existing comment loop from `COMMENTS_FOR_AGENTS_PRD.md`.
- **Live presence:** avatars at the top, coloured cursors and selections, and "Bala is
  editing" on a block.
- **Version history:** automatic snapshots plus "Save version", with a visual diff between
  any two versions and restore (restoring creates a new version).

## 3. AI, and agents in any harness

### Server-side AI
- Admin settings: Anthropic API key, model (default `claude-sonnet-5-5`), and limits per
  user per day and per instance per month. Usage is logged per user in `ai_usage`.
- With no key set, editor AI and @AI are hidden. @agent still works.
- The model gets the doc as block-id Markdown, the thread and the selection. It answers
  with ops (the same vocabulary agents use), so its output passes the same validation gate.

### Connected agents over MCP
Agents in any harness (Claude Code, Claude web and desktop, ChatGPT, Cursor or any MCP
client) use the existing `/mcp` endpoint and OAuth. New and changed tools:

| Tool | What it does |
|---|---|
| `doc_guide` | Returns the authoring guide: the block catalogue, extended Markdown syntax, structure recipes per kind of doc, and style rules. Agents call it once per session. |
| `create_doc` | Creates a doc from Markdown, JSON blocks or a template id, optionally into a folder. |
| `read_doc` | Returns Markdown with block ids (`<!-- b:7f3a -->`), or JSON. Supports paging and a single section by heading. |
| `edit_doc` | Applies a batch of ops by block id (`insert`, `replace`, `update`, `move`, `delete`, `setText`) with optional "unchanged since revision N" preconditions. Arrives as suggestions by default. `mode: "direct"` is allowed only where the doc's AI setting permits it. |
| `list_templates` / `create_from_template` | Browses the template gallery and fills a template's fields. |
| `list_folders` / `file_artifact` | Reads the person's folders and files an artifact. |
| `list_comments`, `reply_to_comment`, `resolve_comment_thread` | Already exist. They gain block anchors, and "waiting for agent" threads come first. |
| `publish_artifact`, `update_artifact` | Unchanged for old agents. Markdown now creates a doc. Whole-document updates are reconciled block by block, so ids and concurrent human edits survive. |

### The authoring guide (`doc_guide`)
This is what lets an agent pick the right structure instead of dumping prose.
- **Extended Markdown.** Standard GFM plus directives: `:::callout{emoji=💡 color=blue}`,
  `:::toggle{title="…"}`, `:::columns` / `:::column`, `::toc`, `::embed{url=…}`,
  `::bookmark{url=…}`, `::doc{id=…}`, `::artifact{id=…}`, `$$…$$`, ```` ```mermaid ````,
  `@[person](email)`, `@date(2026-12-20)`.
- **Structure recipes** for each template category. For example, a PRD has a summary
  callout, then problem, goals and non-goals, a requirements table, open questions as
  to-dos, and a TOC when there are more than five headings.
- **Choice rules**, such as:
  - Comparisons of three or more items go in a table.
  - Steps go in a numbered list.
  - Warnings go in a callout.
  - Optional detail goes in a toggle.
  - Code always goes in a code block with a language.
  - A doc over about 800 words gets a TOC.
- **Errors that teach.** A rejected op names the block and the rule it broke.

## 4. Templates

A gallery opens from "New doc". It has search, categories, a live preview, and
**Blank doc** first. A template is a doc with optional fill-in fields (`{{company}}`,
`{{date}}`). Using a template asks for the fields, or lets AI fill them from a
one-line brief. Anyone can save a doc as a personal template.

| Category | Templates |
|---|---|
| Business letters | Company letterhead (three styles: classic, modern, minimal), formal letter, offer letter, recommendation letter, resignation letter, cover letter |
| Finance | Invoice, quote / estimate, receipt, purchase order, expense report, budget plan |
| Product | PRD, product spec, feature brief, RFC / design doc, release notes, roadmap, user research summary, launch checklist |
| Engineering | Technical design doc, architecture decision record (ADR), incident postmortem, runbook, API documentation, onboarding guide, code review checklist |
| Business | One-pager, business plan, project proposal, statement of work, executive summary, SWOT analysis, OKRs, board update, investor update |
| Meetings | Meeting notes, 1:1 notes, weekly sync, retrospective, standup, decision log, interview notes |
| Marketing | Blog post, press release, case study, content brief, campaign plan, newsletter, brand guidelines |
| HR and legal | Job description, employee handbook, policy document, NDA, consulting agreement, performance review |
| Personal and education | Resume (two styles), personal journal, reading notes, lesson plan, study notes, travel plan, wedding/event plan |

That makes about 60 at launch. Each one is a real, well-designed example, not headings
with "Lorem ipsum". Letterheads and invoices use a page-style layout (logo, company block,
footer) that prints cleanly to A4 and Letter.

## 5. Import, export and share

### Import
"Import" in the sidebar and in "New doc":
- **.docx:** headings, lists, tables, images, links, footnotes and comments, converted
  with a server-side converter (`mammoth` plus our own mapping to blocks).
- **.doc (legacy Word), .odt and .rtf:** converted to .docx with LibreOffice running
  headless in the container, then imported as above.
- **Google Docs link:** a doc shared as "anyone with the link" is fetched through Google's
  docx export, then imported as above. A private doc needs Google sign-in (Drive read-only
  scope). That is phase 2 of import, behind the existing sync-track plan.
- **Markdown, HTML and .txt files**, and dragging files onto the sidebar.
- An import report lists anything that didn't map cleanly, so nothing disappears without
  being reported.

### Export
PDF (print-quality, page size A4 or Letter, with optional page numbers), .docx (native
Word styles, tables and images), Markdown (with or without directives), HTML, and copy as
Markdown.

### Share
The existing share dialog gains roles (viewer / commenter / editor), plus:
- copy link to the doc or to a block
- publish to the web (public read-only page)
- **require email verification** on a public link, for sensitive docs. The reader enters
  their email and a 6-digit code (the same one-time code used for sign-in) before the doc is
  sent to them. The owner can limit it to certain email domains, discourage copy and download
  (a deterrent only, since a browser cannot truly prevent copying),
  and see who opened the doc and when. Until the reader is verified, the page shows a
  blurred placeholder, never the real content.
- allow comments from anyone signed in
- link expiry (already exists; kept as is)
- the per-doc AI setting: agents suggest only (default), or agents may edit directly

## 6. Folders and the sidebar

- A **Folders** section sits between Starred and the flat lists.
- Folders can be created, renamed, nested, reordered by dragging, given an emoji icon and
  deleted. Deleting a folder never deletes its artifacts. They go back to Unfiled.
- Any artifact you can open (doc, HTML or Markdown, yours or shared) can be filed by
  dragging, or with "Move to…" from its menu. An artifact sits in one folder per person.
- Sub-pages appear nested under their parent doc in the sidebar, as in Notion.
- `⌘K` searches titles and the text of docs you can open.

## 7. Look and feel

The look is a calm knowledge base, in the visual language of Outline. The Notion-like
direction was rejected on 2026-12-15. Tokens are in `design/docs-20261215/`.
- **Sidebar:** cool blue-grey (`#EEF2F6`), with filled glyphs and a coloured icon per
  folder. Section labels are uppercase and letter-spaced. The active row is a solid grey
  pill.
- **Type and colour:** system UI type, text `#121419`, muted `#515C6C`. One indigo accent,
  `#3141F5`, for primary buttons, menu highlights, mentions and focus.
- **Document:** contents rest as a slim strip of dashes on the left, one per heading, and
  open into the full outline on hover. The doc has no cover
  image; it has an optional emoji icon above the title. Under the title, a quiet line
  reads, for example, "You updated 2 minutes ago · Viewed by 6 people".
- **Editing chrome:** a dark selection toolbar, menus with solid-accent highlighted rows,
  and solid name tags on live cursors.
- **Dark mode:** blue-black (`#111319`) throughout.

## Not in Docs v1

- Notion databases (board, calendar and gallery views of rows). Sheets cover tabular data
  later, and the embed block covers it until then.
- Synced blocks, buttons and automations.
- Two-way sync with Google Docs or Word.
- Theme engine and Jev "Show as". These go back to the typed-artifacts plan after Docs.
- Mobile editing. Reading and commenting work on mobile.

---

## Architecture (changes on top of `TYPED_ARTIFACTS_PRD.md`)

- **Type registry** with `doc` and `html`. `doc` implements parse and serialize for
  extended Markdown and JSON, ops, server render, anchors, exporters and importers.
- **Yjs + Hocuspocus** as specified there: auth on every socket, read-only for viewers and
  commenters on the server, a flush on SIGTERM, and snapshots on idle and after each agent
  batch.
- **Suggestions** are Tiptap marks and nodes that we build ourselves (`suggestInsert`,
  `suggestDelete`, `suggestFormat`) with author, source (person / server AI / agent
  connection) and a thread link. Spike this first, because it is the biggest editor risk.
- **Server AI** is one module (`packages/server/src/ai/`) that calls the Anthropic API,
  produces ops, and enforces limits and logging.
- **Converters** for docx (mammoth), LibreOffice in the image (about 300MB more; to be
  measured), Markdown (unified/remark with our directives), and PDF (headless Chromium,
  which `browse`/Playwright already proves). docx export uses the `docx` package.
- **Assets** are content-addressed on a volume and served with artifact access rules, for
  images, video, files and imports.

### Data model

| Table | Change |
|---|---|
| `artifacts` | add `require_verification`, `verify_domains`, `block_copy`, `schema_version`, `parent_id` (sub-pages), `icon`, `cover_asset_id`, `page_settings` json, `ai_edit_mode` (`suggest` / `direct`). `type` gains `doc`. |
| `artifact_shares`, `artifact_domain_shares` | add `role` (`viewer` / `commenter` / `editor`). Existing rows become `commenter`. |
| `artifact_ydoc`, `artifact_ydoc_updates` *(new)* | compacted Yjs state and the update log. |
| `artifact_snapshots` *(new)* | revision, body json, author (user or connection), reason. |
| `assets` *(new)* | artifact, owner, content type, bytes, sha256, storage key. |
| `folders` *(new)* | id, user, parent_id, name, icon, position. |
| `folder_items` *(new)* | user, folder, artifact, position. Unique on (user, artifact). |
| `templates` *(new)* | id, owner (null = built-in), category, title, description, body json, fields json. |
| `doc_links` *(new)* | source doc, target doc. Feeds backlinks. |
| `comment_threads` | anchor kind `node` (block id + text range). Add `ai_state` (`none` / `asked` / `waiting_agent` / `answered`). |
| `comment_reactions` *(new)* | comment, user, emoji. |
| `verified_reads` *(new)* | artifact, email, verified at, last opened at. Feeds "who has read it". |
| `instance_settings`, `ai_usage` *(new)* | AI key (encrypted), model, limits; per-user usage. |

---

## Milestones

Each one ends deployable, and nothing user-facing breaks along the way.

**M0 · Design (about 1 week).** Mockups for the editor (all block types), the comments
margin with AI replies and suggestions, the template gallery, import, the share dialog
with roles, and the folder sidebar. Owner sign-off.

**M1 · Foundation.** Type registry, doc schema and extended Markdown round-trip, Yjs +
Hocuspocus with auth, persistence and flush, assets, share roles, folders in the sidebar.
Docs open in a basic editor.

**M2 · The editor.** Every block in section 1, the `/` menu, block handle, selection
toolbar, shortcuts, page settings, links between docs, sub-pages, backlinks, TOC, emoji,
mentions, and the server-rendered reading view.

**M3 · Collaboration and AI.** Presence, block-anchored comments, reactions, @mention with
sharing, suggest mode, server AI (editor Ask AI and @AI in comments), version history with
diff.

**M4 · Agents.** `doc_guide`, `create_doc`, `read_doc`, `edit_doc`, template and folder
tools, @agent hand-off, and block-by-block reconcile for legacy `update_artifact`. Update the
skill and plugin so harnesses call `doc_guide` first.

**M5 · Templates, import and export.** The roughly 60 templates and the gallery, save as
template, import (docx, doc via LibreOffice, public Google Docs link, md/html/txt), and
export (PDF, docx, Markdown, HTML).

**M6 · Migration and launch.** Dry-run Markdown conversion on a copy of production, then
run it for real, then the launch demo on production.

## Build status (2026-12-17)

M0 to M5 are built, and the M6 tooling is ready. The migration itself has not run.

- **M6, still to do:** run `plans/docs-m6-runbook.md` against production. It covers the backup, a dry run on a copy, the real run, and switching on `MARKDOWN_PUBLISHES_AS_DOC`.
- **To set before launch:** `ADMIN_EMAILS` (who sees the AI settings) and an Anthropic key in those settings. Without a key, @AI and Ask AI stay hidden.
- **Open gaps:**
  - Footnotes, inline page mentions, and a person picker for @mention.
  - Word comments and footnotes on import.
  - Suggesting new blocks or Enter (block-level suggestions).
  - Overlapping deletions keep only the last author.
  - Display names: people show as their email address.
- **Image size:** LibreOffice and Chromium bring the image to about 1.36 GB (amd64).

## Launch demo

1. Bala starts a PRD from the template and asks AI to draft it from a brief.
2. Claude Code, through MCP, reads it, calls `doc_guide`, and suggests a requirements table
   and a Mermaid flow. Bala accepts both.
3. A teammate, added as a commenter, comments "@AI is the goal measurable?". The AI replies
   and proposes a suggestion, and the teammate answers back.
4. Bala imports a Word spec and a public Google Doc, and files all three in a folder named
   "Q1 launch".
5. Bala exports the PRD to PDF and docx, and both open cleanly in Word and Google Docs.
6. A deploy happens mid-session. Nothing is lost and everyone reconnects.

## Risks

- **Suggestion marks are ours to build.** Two people suggesting on the same text is the
  hard case. M1 includes a spike.
- **Scope.** This is the largest feature yet. Anything not in the launch demo can slip to
  a fast follow before the demo does.
- **LibreOffice image size** for .doc import. If it is too heavy, .doc import moves to a
  separate converter container, or "save as .docx first" is accepted.
- **Google Docs import of private docs** needs Google OAuth verification for the Drive
  scope, which takes weeks. Public links work on day one.
- **AI cost** on a public instance. Limits default low and the admin sets them.

## Settled (2026-12-15)

3. Reading view: no comments and no AI reasoning. The contents strip stays, the same as in
   the editor.
4. Commenters see open threads. Resolved threads appear only under a "Show resolved"
   filter.
5. @AI mentions are styled apart from people.
6. The M0 screens in `design/docs-20261215/` are signed off.

1. Sub-pages inherit their parent's sharing, unless shared separately.
2. "AI fill from a brief" uses the server key for everyone, including people with only a
   connected agent, when a key is set.
