# BRD: Decks

**Status:** 2026-12-22. Written and built together; see Build status at the end.
**Owner:** Bala
**Builds on:** `DOCS_PRD.md` (what "just like docs" means), `DASHBOARDS_PRD.md` §0 (type drivers, one ops pipeline), and the slide stories SL-1 to SL-5 in `TYPED_ARTIFACTS_USER_STORIES.md`.

## 1. Why

People ask their agents for decks as often as they ask for docs. Today the result is an HTML page nobody can edit, or a .pptx that leaves Open Artifact and goes stale. Docs solved this for writing: an agent drafts, people edit live, everyone comments in one place. Decks need the same.

**Goal:** a deck an agent can draft in one call, a team can finish in the browser, and anyone can present from a link.

### What success looks like

| Measure | Target |
|---|---|
| An agent makes a presentable 10-slide deck without giving a single coordinate | One `create_deck` call |
| Someone who knows Google Slides edits a deck without help | Add, move, retype, reorder and present, unaided |
| A deck opened in PowerPoint is still editable | Text, shapes, tables and charts arrive as native objects, not pictures |
| An edit shows on the editor's own screen | Immediately, without waiting for the server |

## 2. Who it is for

- **Author:** owns the deck, edits it, presents it.
- **Agent:** the author's connected agent, or the server's own AI. Drafts and changes slides.
- **Reviewer:** comments and suggests changes.
- **Viewer:** reads or watches from a link, perhaps without an account.

## 3. Requirements

### Editing
| Id | Requirement |
|---|---|
| E1 | Slides down the left, the slide in the middle, settings on the right, speaker notes below. |
| E2 | Add text, shapes, lines, images, tables, charts, big numbers and code. |
| E3 | Drag to move and resize, with snapping to the slide's margins and centre and to other objects. Arrow keys nudge. |
| E4 | Double-click to edit text in place: bold, italic, underline, strikethrough, code, links, bullets and numbers. |
| E5 | Twelve layouts. Changing the layout re-places what is on the slide and never deletes content. |
| E6 | Add, duplicate, reorder, skip and delete slides. Copy and paste objects between slides. |
| E7 | Undo and redo cover your own changes only. |
| E8 | Several people edit at once and see who is on which slide. |
| E9 | Text shrinks to fit its box, and shrinks by the same amount everywhere the deck is shown or exported. |

### Look
| Id | Requirement |
|---|---|
| L1 | Eight themes. A theme sets colours, fonts and chart colours for the whole deck. |
| L2 | Objects use theme colours by name, so changing the theme recolours the deck. |
| L3 | A brand made for docs applies to a deck: its colour, font and logo. |
| L4 | Footer text and slide numbers. |

### Presenting
| Id | Requirement |
|---|---|
| P1 | Full screen from any link, driven by keyboard, clicker or tap. |
| P2 | Presenter view in a second window: this slide, the next one, notes and a timer, kept in step. |
| P3 | Skipped slides are left out. |

### Working together
| Id | Requirement |
|---|---|
| C1 | The same share dialog and roles as docs: viewer, commenter, editor, public link, expiry, verified email. |
| C2 | Comments on the deck, on a slide, or on one object. A comment follows its object when it moves. |
| C3 | Commenters can suggest changes. An editor sees the slide before and after, then accepts or rejects. |
| C4 | Version history with a preview, names and restore. |
| C5 | Speaker notes, pending suggestions and skipped slides are never sent to someone who can only view. |

### AI and agents
| Id | Requirement |
|---|---|
| A1 | Agents have full control over MCP, REST and the CLI: everything a person can change is an operation. |
| A2 | Agents choose a layout and fill its slots. Coordinates are optional. |
| A3 | Each change reports layout problems, such as text that does not fit, objects off the slide and poor contrast, so an agent can correct work it cannot see. |
| A4 | Agents' changes to someone else's deck arrive as suggestions unless the owner allows direct edits. |
| A5 | "@AI" in a comment answers and can suggest a change. "Ask AI" in the editor drafts slides from a sentence and shows a preview first. |

### Templates, import and export
| Id | Requirement |
|---|---|
| T1 | A gallery of starting decks, blank first. Anyone can save a deck as their own template. |
| T2 | Import .pptx, a public Google Slides link and Markdown, with a report of what did not carry over. |
| T3 | Export .pptx with native objects, PDF, HTML and Markdown. |
| T4 | A deck can be embedded in a doc and in a host app. |

## 4. Not in this version

- Animations within a slide, video and audio.
- Two people typing in the same text box at once: the last to finish wins. Everything else merges.
- Charts linked to a dashboard's data. A deck's chart holds its own numbers.
- Groups, custom layouts, and SmartArt on import.
- Editing on a phone. Reading, presenting and commenting work there.

## 5. Architecture

A deck is one more artifact type. It uses what docs and dashboards already share, and adds no second way of doing anything.

```
 person in the browser        agent (MCP · REST · CLI)       server AI (@AI, Ask AI)
          │                               │                            │
   applyOps on the                        └──────── ops kernel ────────┘
   live copy, at once                    access · mode · retries · revision
          │                                             │
          ▼                                             ▼
   /realtime socket ── live guard ──►  the deck's Y.Doc  ◄── applyOps, one transaction
                                                │
                              settle: clean, snapshot, comment anchors
                                                │
        artifacts.content (text + structure) · versions · events · webhooks
```

| Piece | Where | Same as docs and dashboards |
|---|---|---|
| Model, ops, layouts, themes, renderer, guide | `packages/deck` | `packages/doc`, `packages/dashboard` |
| Type driver | `server/src/types/deck-driver.ts` | `doc-driver.ts`, `dashboard-driver.ts` |
| Changes | The shared ops kernel | `edit_doc`, `edit_dashboard` |
| Live editing | The shared realtime server | Same socket, same access rules |
| Service, REST, MCP | `server/src/decks`, `routes/decks.ts`, `mcp/deck-tools.ts` | One Zod schema per tool, used by all three |
| Comment anchors | New kind `slide`, holding a slide or an object | `block`, `widget` |
| Web app | `web/src/deck`, loaded only when a deck opens | The type registry |

### Decisions

1. **One op vocabulary, run in two places.** The editor applies ops to its live copy in the browser, so edits are instant and undo is per person. Agents' ops run the same function on the server.
2. **One renderer.** `renderSlide` in `packages/deck` returns HTML as a string. The canvas, thumbnails, presenting, embeds, HTML export and PDF all use it, so they cannot disagree. PowerPoint export reads the same geometry and text sizes.
3. **Text sizes are computed, not measured.** Shrink-to-fit uses a width estimate that runs without a browser. The server can then warn an agent about overflow, and every surface shows the same size.
4. **Positions are in a 1920 × 1080 space,** which maps exactly to a 13.33 × 7.5 inch PowerPoint slide.
5. **Text is a small Markdown subset.** Agents write it directly; people edit it formatted.
6. **Objects are stored one by one in the Y.Doc,** not inside their slide, so two people working on one slide do not overwrite each other.
7. **View-only readers do not join the live document.** It holds notes and suggestions. They get a cleaned copy over REST, refreshed while they read.
8. **Images are uploaded files, never remote addresses.** The app blocks remote images, and a remote image would reveal who opened the deck.

### Model

```ts
Deck       { title, meta, theme, settings, slides[], suggestions[] }
Slide      { id 's:…', layout, background?, notes, hidden?, elements[] }   // back to front
Element    { id 'e:…', type, role?, frame {x,y,w,h}, rotation?, props, style? }
```

`role` is the layout slot an object fills (`title`, `body`, `image`…). It is what lets a layout change move the right things.

### Operations

| Group | Operations |
|---|---|
| Deck | `rename`, `set_meta`, `set_theme`, `set_settings` |
| Slides | `add_slide`, `update_slide`, `change_layout`, `move_slide`, `duplicate_slide`, `delete_slide` |
| Objects | `add_element`, `update_element`, `set_frames`, `arrange_element`, `duplicate_element`, `delete_element` |
| Text | `set_text`, `replace_text`, `set_notes` |
| Suggestions | `accept_suggestion`, `reject_suggestion` |

A batch lands whole or not at all. `base_revision`, `idempotency_key`, `dry_run` and `mode` work as they do for docs.

### Tools

`deck_guide`, `create_deck`, `read_deck`, `edit_deck`, `add_deck_image`, `list_deck_templates`, `list_deck_versions`, `restore_deck_version`, `label_deck_version`, `duplicate_deck`, `delete_deck`, `compose_deck`. Each has a REST twin under `/api/v1/decks`.

### Data

No new tables. `templates` gains `kind` (`doc` or `deck`), so a saved deck and a saved doc never appear in each other's gallery. Host apps gain `decks:read`, `decks:write` and `decks:delete`.

## 6. Risks

| Risk | Answer |
|---|---|
| Estimated text widths differ from the real font | The estimate errs wide, so text ends up slightly small rather than cut off. |
| Imported PowerPoint files vary widely | Import keeps what maps cleanly and lists what does not. |
| Production has no Chromium, so no server-side PDF | The browser's Print makes the same PDF, one slide per page, as docs do. |

## 8. Build status (22 December 2026)

Built: every requirement in section 3, on the web, over MCP, REST and the command line.

| Checked | How |
|---|---|
| Editing, live agent changes, suggesting, commenting, presenting with notes, history, copying between decks, embedding in a doc, dark mode, phone width | Browser tests, also run under a base path |
| Viewers never receive notes, suggestions or skipped slides | Browser test on everything sent over the network |
| PowerPoint out and back in | Automated round trip, and opened with a separate PowerPoint reader |

Still to check by hand before release:

- Open an exported deck in PowerPoint, Keynote and Google Slides.
- Import a public Google Slides link and a few real company decks.
- Draft and change a deck with the live AI provider.
- Print to PDF from Chrome and Safari. The hosted server has no Chromium, so PDF goes through the browser's print dialog.
- Present on two displays.
