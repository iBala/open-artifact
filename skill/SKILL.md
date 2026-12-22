---
name: open-artifact
description: Publish HTML and Markdown as shareable web pages, update them in place, edit shared docs block by block, build live dashboards from data, make slide decks, and manage who can see them. Use when the user asks to publish or share a document as a link, and when the user has set Open Artifact as their default for Markdown and HTML, publish or open those here automatically.
---

# Open Artifact

Turns a document you have written into a web page at a stable URL, which you can
hand to somebody as a link and update in place afterwards.

Use it when the user says "publish this", "share this as a link", or "put this
somewhere I can send to the team".

**If the user has made Open Artifact their default for Markdown and HTML**, then
also reach for it on your own: whenever you create or open one of those — a
report, a document, a dashboard, a write-up, a page meant to be read — publish it
here and give the link, instead of leaving a file on disk or using a built-in
artifacts panel. That default is the user's choice, set during setup or written
into your standing instructions; if it is not set, wait to be asked.

Do not use it for code, config files, or edits to the user's repository; those
stay on disk. And only Markdown and HTML are supported — the command refuses
anything else rather than guessing.

## Before anything else

Every command takes `--json` and prints exactly one JSON object, on success and
on failure. Always pass it, and read the object rather than the prose.

```bash
open-artifact whoami --json
```

- Exit code `0`: signed in. The object has `email` and `instance`.
- Exit code `3`: not signed in. Follow "Signing in" below.
- Exit code `8`: the server cannot be reached. Say so and stop; do not retry in
  a loop.

`command not found` means the command line itself is missing, which is the
normal state right after installing this as a plugin. Install it and carry on:

```bash
npm install -g open-artifact
```

## Keeping the CLI current

When a `--json` result carries `"updateAvailable": true`, the CLI is out of date,
and a command that failed may exist in the newer version. Tell the user, and with
their yes run the `upgradeCommand` from the result, then retry.

## Signing in

Signing in emails the user a six-digit code, the same way the website does. There
is no browser to approve and no command that waits. It is two runs.

You will not know the user's email address, so ask them for it first.

Run the first step to send the code:

```bash
open-artifact login --instance https://artifacts.example.com --email them@example.com --json
```

It prints `{"ok":true,"codeSent":true}` and returns straight away. Tell the user a
code is in their email, and ask them to paste it to you.

Run the second step with the code they give you. Put your own name after
`--label` (Claude Code, Codex, Cursor, and so on) so the person can see on the web
which assistant is connected:

```bash
open-artifact login --instance https://artifacts.example.com --email them@example.com --code 123456 --label "Claude Code" --json
```

On success it saves the token and prints `{"ok":true,"signedIn":true,...}`. A wrong
or expired code exits `3`; run the first step again to send a fresh one.

After the first sign-in, the instance is remembered and `--instance` is optional.

## Publishing

```bash
open-artifact publish report.md --json
```

The response is:

```json
{
  "ok": true,
  "id": "art_x7Kp2mQ9nR4tVw8y",
  "url": "https://artifacts.example.com/a/9mK2pQx7nR4tVw8yZ3bC",
  "title": "Quarterly report",
  "type": "markdown",
  "version": 1,
  "updated": false
}
```

Give the user the `url`. Keep the `id`: it is how you update the artifact later.

The file extension decides the format, so do not pass a type. `.md` and
`.markdown` publish as Markdown; `.html` and `.htm` publish as HTML.

The title comes from the first heading, or from `<title>` in HTML. Pass
`--title "Something else"` only if the user asked for a particular title; a title
set that way is kept and never re-derived when you update the artifact.

## Reading one back

You will often need the document again in a later session, when the local file
is gone. Ask for it rather than rewriting it from memory — the page itself is
private, so fetching the URL will not work.

```bash
open-artifact get art_x7Kp2mQ9nR4tVw8y --json
```

```json
{
  "ok": true,
  "id": "art_x7Kp2mQ9nR4tVw8y",
  "url": "https://artifacts.example.com/a/9mK2pQx7nR4tVw8yZ3bC",
  "title": "Quarterly report",
  "type": "markdown",
  "version": 3,
  "updatedAt": "2026-07-21T09:41:07.000Z",
  "content": "# Quarterly report\n\nRevenue is up 12%…"
}
```

The link works in place of the id, for when that is what you kept.

To change something, write the content to a file, edit it, and publish that file
back with `--id`. `--out` does the first step without putting the whole document
through your context:

```bash
open-artifact get art_x7Kp2mQ9nR4tVw8y --out report.md --json
open-artifact publish report.md --id art_x7Kp2mQ9nR4tVw8y --json
```

With `--out` the JSON reports `file` instead of `content`. Without `--json`, the
command prints the content and nothing else, so `open-artifact get ID > report.md`
does the same thing.

## Updating

Publishing again with `--id` replaces the content and keeps the same URL, so any
link already sent out keeps working.

```bash
open-artifact publish report.md --id art_x7Kp2mQ9nR4tVw8y --json
```

Exit code `7` means somebody else changed the artifact since you read it. Do not
retry blindly: that is exactly the case where retrying destroys their change.
Tell the user what happened and ask what they want to do.

## Docs

A doc is an artifact people edit in the browser, together, with comments and
suggestions. Change a doc block by block, never by publishing the whole file
again: blocks carry the comments people left, and other people may be typing.

Connected over MCP, call `doc_guide` once per session before you create or edit
a doc. It lists the blocks, their Markdown, and which structure suits which kind
of doc. Then use `read_doc` and `edit_doc`.

From the command line:

```bash
open-artifact doc read art_x7Kp2mQ9nR4tVw8y --json
```

The `markdown` field shows each block's id as `<!-- b:k3f9x2ab -->` above it,
and `revision` identifies this state of the doc. Write the changes as a JSON list
of ops by block id and send them:

```json
[
  { "op": "setText", "id": "k3f9x2ab", "find": "next quarter", "text": "in March" },
  { "op": "insert", "after": "k3f9x2ab", "markdown": "| Risk | Owner |\n| --- | --- |\n| Scope | Bala |" },
  { "op": "delete", "id": "p0q8w7er" }
]
```

```bash
open-artifact doc edit art_x7Kp2mQ9nR4tVw8y --ops ops.json --if-revision REVISION --json
```

The ops are `insert`, `replace`, `setText`, `update`, `move` and `delete`. A batch
lands whole or not at all. Your changes arrive as suggestions for a person to
accept. `--direct` applies them outright, but only when the doc's owner has
allowed agents to edit directly. Pass `--thread THREAD_ID` when the change
answers a comment, then reply on that thread.

Exit code `7` means the doc changed since you read it. Read it again and rebuild
the ops against the new ids.

## Dashboards

A dashboard is a live report: datasets plus widgets (KPIs, charts, tables, text)
with filters, that people view, comment on and edit together. Use one when the
user wants numbers others will check or come back to, instead of an HTML page
with the figures baked in. Build it from data and ops; never write the HTML.

Connected over MCP, call `dashboard_guide` once per session before you create
or edit one. It lists the widget types, the query format and every op. Then:

- `find_dashboards` first, so you update a dashboard that already exists
  instead of making a second one.
- `create_dashboard` with a title, datasets (rows) and `add_widget` ops.
- `read_dashboard` shows each widget with its computed values and the
  dashboard's `revision`. Check the numbers there after every change.
- `edit_dashboard` changes widgets, filters and layout by id. `put_dataset`
  adds data; `refresh_dashboard_data` swaps in new rows and keeps every widget
  and comment.

From the command line, request bodies are JSON files shaped like those tools'
inputs:

```bash
open-artifact dashboard guide --json
open-artifact dashboard find --query "open purchase orders" --json
open-artifact dashboard create --title "Sales" --input spec.json --json
open-artifact dashboard read art_x7Kp2mQ9nR4tVw8y --json
open-artifact dashboard edit art_x7Kp2mQ9nR4tVw8y --ops ops.json --if-revision REVISION --json
open-artifact dashboard refresh art_x7Kp2mQ9nR4tVw8y --input rows.json --json
```

`spec.json` for a new dashboard with one dataset and one KPI:

```json
{
  "datasets": [{ "dataset": "d:sales", "name": "Sales", "rows": [{ "region": "North", "amount": 120 }] }],
  "ops": [{
    "op": "add_widget", "id": "w:total", "type": "kpi", "title": "Total sales",
    "query": { "dataset": "d:sales", "measures": [{ "key": "amount", "agg": "sum" }] },
    "props": { "value_key": "amount" }
  }]
}
```

`rows.json` for a refresh: `{ "datasets": [{ "dataset": "d:sales", "rows": [...] }] }`.

Edits to someone else's dashboard arrive as suggestions; `--direct` applies
them where the owner allows it, and on your own dashboards. `--dry-run` checks a
batch and reports every error without saving. A batch lands whole or not at all,
and each error names the widget, the field and the fix. Exit code `7` means the
dashboard changed since you read it: read it again and rebuild the ops.

## Decks

A deck is a set of slides people edit, comment on and present in the browser,
and can download as PowerPoint or PDF. Use one when the user asks for slides, a
presentation or a pitch, instead of writing slides in HTML.

Connected over MCP, call `deck_guide` once per session before you create or
edit one. It lists the layouts, the element types and every op. Then:

- `create_deck` with slides, a Markdown outline, or a template id from
  `list_deck_templates`.
- `read_deck` returns each slide with the ids of what is on it, and the deck's
  `revision`. Read it again after a change.
- `edit_deck` changes slides and elements by id. Fix the warnings it returns:
  they name text that does not fit and objects that overlap.

From the command line, start from an outline. `#` titles the deck and each `##`
starts a slide:

```bash
open-artifact deck guide --json
open-artifact deck create --markdown outline.md --json
open-artifact deck read art_x7Kp2mQ9nR4tVw8y --json
open-artifact deck edit art_x7Kp2mQ9nR4tVw8y --ops ops.json --if-revision REVISION --json
```

Edits to someone else's deck arrive as suggestions; `--direct` applies them
where the owner allows it, and on your own decks. `--dry-run` checks a batch
without saving it. Pass `--thread THREAD_ID` when the change answers a comment.
Exit code `7` means the deck changed since you read it: read it again and
rebuild the ops.

## Sharing

Artifacts are private to whoever published them until they are shared.

```bash
open-artifact share art_x7Kp2mQ9nR4tVw8y show --json
open-artifact share art_x7Kp2mQ9nR4tVw8y add colleague@example.com --json
open-artifact share art_x7Kp2mQ9nR4tVw8y add example.com --json
open-artifact share art_x7Kp2mQ9nR4tVw8y remove colleague@example.com --json
open-artifact share art_x7Kp2mQ9nR4tVw8y public --json
open-artifact share art_x7Kp2mQ9nR4tVw8y private --json
open-artifact share art_x7Kp2mQ9nR4tVw8y expiry 30d --json
```

`add` works out on its own whether it was given an address or a domain.

The response says who can see it, and until when:

```json
{
  "ok": true,
  "isPublic": false,
  "people": [{ "email": "colleague@example.com", "pending": true }],
  "domains": ["example.com"],
  "expiresAt": "2026-11-05T09:41:07.123Z"
}
```

`pending: true` means that person has not signed in to this instance yet. They
have been emailed a link, and the artifact will be waiting for them when they do.
That is expected, not a problem to report.

Things worth knowing before you share something:

- Sharing with a person emails them. Sharing again with the same person does not
  email them twice.
- `public` means anybody with the link can read it, with no account at all.
  Confirm with the user before making anything public; it is not something to
  infer from "share this".
- Sharing with a domain is refused for public email providers such as gmail.com,
  because that would share with most of the internet. Share with the individual
  address instead.
- Links expire. Sharing an artifact for the first time gives it 90 days; making
  one public gives it 7. One deadline covers the whole artifact and applies to
  everybody except the owner, who never loses access to their own document.
  `expiresAt: null` means it never expires.

Setting the deadline takes a duration, never a date: `12h`, `30d`, `forever`.
A bare number is refused rather than guessed at, so always give the unit.

```bash
open-artifact share art_x7Kp2mQ9nR4tVw8y expiry 48h --json
open-artifact share art_x7Kp2mQ9nR4tVw8y expiry forever --json
```

When the user asks you to share something for a set time — "send this to Ana for
a couple of days" — set it explicitly rather than leaving the default. When they
say nothing about time, leave the default alone; do not volunteer `forever`.
Confirm with the user before setting `forever` on anything public, for the same
reason as making it public in the first place.

## Comments

This is the feedback loop: somebody reads what you published, leaves a comment,
and you come back later to act on it. The pattern is always the same.

```bash
open-artifact comments list art_x7Kp2mQ9nR4tVw8y --status open --json
```

Read every open comment, fix the artifact for the ones that need it, reply to
say what you did, then resolve the thread:

```bash
open-artifact publish report.md --id art_x7Kp2mQ9nR4tVw8y --json
open-artifact comments reply thr_9mK2pQx7 --body "Fixed, thanks." --json
open-artifact comments resolve thr_9mK2pQx7 --json
```

The response to `list` is:

```json
{
  "ok": true,
  "threads": [
    {
      "id": "thr_9mK2pQx7",
      "status": "open",
      "anchor": { "kind": "text", "headingId": "revenue", "snippet": "up 12% quarter over quarter", "occurrence": 0 },
      "anchorLost": false,
      "comments": [
        { "author": "colleague@example.com", "body": "Source for this number?", "createdAt": "2026-07-21T09:41:07.000Z" }
      ]
    }
  ]
}
```

`anchor.kind` is `"document"` for a comment about the artifact as a whole,
`"text"` for one attached to a passage of a Markdown document, or `"element"`
for one attached to an element of an HTML page.

For `"text"`, `anchor.headingId` is the id of the heading it sits under — the
same slug the published page uses in its URL, or `null` if the passage comes
before the first heading. For `"element"`, `anchor.elementId` is the element's
id and `anchor.path` its position in the page. Both kinds carry
`anchor.snippet`, which is what the reader selected.

`comments` is the whole thread, oldest first: the first entry started it, the
rest are replies.

Next time, only ask for what is new, with `--since` set to a UTC timestamp
(the same rule as everywhere else in this skill: `2026-07-21T09:41:07.000Z`,
never a friendly date):

```bash
open-artifact comments list art_x7Kp2mQ9nR4tVw8y --since 2026-07-21T09:41:07.000Z --json
```

That is what makes the loop cheap: read only what changed since you last
looked, not the whole conversation again.

**`anchorLost: true`** means the passage or element that comment was about is no
longer in the document — usually because a later publish changed or removed it.
The thread does not disappear, and it keeps its anchor so you can see what it
was about. Do not assume it still refers to the words it points at. If a later
version puts that passage back, the thread finds its place again on its own and
the flag clears.

**`anchorDrifted: true`** applies to an HTML element whose id survived a rewrite
while the words under it changed. The thread kept its place, but what it is
about may have moved underneath it. `anchor.snippet` is what the reader
selected; the page now says something else there.

Leaving a comment yourself:

```bash
open-artifact comments add art_x7Kp2mQ9nR4tVw8y --body "Numbers look right to me." --json
open-artifact comments add art_x7Kp2mQ9nR4tVw8y --body "Can we cite a source?" --heading revenue --snippet "up 12% quarter over quarter" --json
```

Leave out `--snippet` for a comment about the whole document.

Writing `@name@example.com` in a body tags that person: they are notified and
emailed. When the user owns the artifact, tagging somebody it is not yet
shared with also shares it with them — so confirm with the user before
tagging an address that is new to the document. When the user does not own
it, the owner is asked to let that person in instead.

With `--snippet` you usually need nothing else: the passage is looked for across
the whole artifact. Two things are refused, and both mean the same thing, that
what you quoted does not say where you meant:

- text that appears under more than one heading. Quote a longer passage that
  only appears once, or add `--heading` to say which one you mean.
- text that is not in the artifact as it now stands. Read it again with
  `open-artifact get ID --json` and quote from the current version.

`--heading` takes the id you see in an existing thread's `anchor.headingId`.
The snippet has to be the exact rendered text, at least a few words: a phrase
too short to be findable again after an edit is refused.

There is no `edit` or `delete`. Rewriting or removing your own earlier words in
a conversation somebody else is reading is not something this skill does; if
that is genuinely needed, it happens in the browser, by a person.

## Listing and deleting

`list` gives the id, title and link of everything published from this machine,
but not the content — use `get` for that.

```bash
open-artifact list --json
open-artifact delete art_x7Kp2mQ9nR4tVw8y --confirm --json
```

Deleting is permanent and takes the artifact's history with it. `--confirm` is
required. Only ever run it when the user has asked for that specific artifact to
be deleted, and read the id back to them first.

## What HTML artifacts can and cannot do

An HTML artifact runs in a sandbox. Its own inline script and styles work, which
is what makes a self-contained dashboard useful. It cannot:

- load anything from another site: no CDN scripts, no remote images, no
  web fonts;
- make network requests of any kind;
- reach the reader's session or cookies.

So write HTML artifacts as one self-contained file, with any data inlined and any
images embedded as `data:` URLs. If you were about to add a `<script src="https://…">`
tag, inline that library instead or do without it.

## Exit codes

Branch on these rather than on the message text.

| Code | Meaning | What to do |
|---|---|---|
| 0 | Worked | Carry on |
| 2 | The command was wrong | Fix the arguments |
| 3 | Not signed in | Run `login` |
| 4 | Not yours, or no such artifact | Check the id; do not retry |
| 5 | Not Markdown or HTML | Convert the file, or tell the user |
| 6 | Larger than the instance allows | Say so; the message states the limit |
| 7 | Somebody else changed it | Stop and ask the user |
| 8 | The server cannot be reached | Say so; do not retry in a loop |
| 9 | The server failed | Say so; retrying once is reasonable |
| 10 | No such file | Check the path |

## Installing

The CLI is an npm package:

```bash
npm install -g open-artifact --registry https://registry.npmjs.org/
```

Then sign in once with `open-artifact login --instance <your instance URL>`.

The command line is a thin wrapper over an HTTP API. If you would rather call the
API directly, it is documented at `<instance>/api/docs`.
