/**
 * The authoring guide an agent reads once per session (doc_guide), so it picks
 * the right structure instead of pouring out prose: what blocks exist, how to
 * write each in extended Markdown, which structure suits which kind of doc,
 * and how to edit by block id.
 *
 * Every example here is parsed in a test, so the guide cannot teach syntax the
 * parser does not read.
 */

/** Short, runnable examples of each block, by name. Tested against the parser. */
export const GUIDE_EXAMPLES: Record<string, string> = {
  heading: '# Title\n\n## Section\n\n### Sub-section',
  lists: '- A point\n- Another\n\n1. First step\n2. Second step\n\n- [ ] Open question\n- [x] Settled',
  quote: '> A passage set apart.',
  table: '| Option | Cost | Risk |\n| --- | --- | --- |\n| Build | High | Low |\n| Buy | Low | Medium |',
  code: '```ts\nconst total = items.reduce((sum, item) => sum + item.price, 0);\n```',
  callout: ':::callout{emoji=⚠️ color=yellow}\nThe API key in this doc is a placeholder.\n:::',
  toggle: ':::toggle{title="Why not Postgres?"}\nOptional detail goes here, folded away.\n:::',
  columns: ':::columns\n:::column\nLeft side.\n:::\n:::column\nRight side.\n:::\n:::',
  toc: '::toc',
  embed: '::embed{url=https://www.youtube.com/watch?v=dQw4w9WgXcQ}',
  bookmark: '::bookmark{url=https://example.com/report}',
  math: '$$\nE = mc^2\n$$\n\nInline maths like $a^2 + b^2 = c^2$ sits in a sentence.',
  mermaid: '```mermaid\nflowchart LR\n  Draft --> Review --> Publish\n```',
  mention: 'Owner: @[Bala](bala@example.com), due @date(2026-12-20).',
  divider: '---',
  image: '![Architecture diagram](https://example.com/diagram.png)',
};

export const DOC_GUIDE = `# Writing Open Artifact docs

Read this once per session before creating or editing a doc. Docs are edited by
people and agents at the same time, block by block, so structure matters more
than prose.

## How to work
1. read_doc first. It returns extended Markdown with each top-level block's id as
   a line \`<!-- b:k3f9x2ab -->\` above it, and the doc's revision.
2. Change the doc with edit_doc: a batch of ops by block id. Never rewrite the
   whole doc to change a part of it: ids, comments and other people's edits live
   on the blocks you leave alone.
3. By default your changes arrive as suggestions (green insertions, red
   strikethroughs) for a person to accept. Say in a comment reply what you
   proposed and why.
4. To act on a comment, pass its thread_id to edit_doc so the suggestion is
   linked to it, then reply_to_comment.

## Ops (edit_doc)
- \`{ "op": "insert", "after": "<id>" | null, "markdown": "..." }\`: new blocks after a block, or at the top with null. Use "before": "<id>" instead of "after" to go before one; leave both out to append.
- \`{ "op": "replace", "id": "<id>", "markdown": "..." }\`: one block becomes the blocks in the Markdown.
- \`{ "op": "setText", "id": "<id>", "find": "exact text", "text": "new text" }\`: change words inside a block, keeping its formatting. Leave out find to replace all of a paragraph's text.
- \`{ "op": "update", "id": "<id>", "attrs": { "level": 2 } }\`: change a block's attributes (direct mode only).
- \`{ "op": "move", "id": "<id>", "after": "<id>" | null }\`: move a block (direct mode only).
- \`{ "op": "delete", "id": "<id>" }\`: remove a block.
A batch lands whole or not at all. Pass if_revision (from read_doc) to refuse
the batch if someone changed the doc meanwhile. In suggest mode, moves,
attribute changes, and edits to code blocks, images and dividers cannot be shown
as suggestions and are refused: propose those in a comment instead.

## Blocks and their Markdown
Standard GitHub Markdown, plus directives:

| Block | Write it as |
| --- | --- |
| Headings | \`#\`, \`##\`, \`###\` (three levels) |
| Lists | \`-\` bullets, \`1.\` steps, \`- [ ]\` to-dos |
| Quote | \`> text\` |
| Table | GitHub table with a header row |
| Code | fenced, always with a language: \`\`\`\`ts\`\`\` |
| Diagram | \`\`\`\`mermaid\`\`\` fenced block |
| Maths | \`$$ ... $$\` block, \`$x$\` inline |
| Callout | \`:::callout{emoji=💡 color=blue}\` ... \`:::\` (gray, blue, purple, green, yellow, orange, red, pink) |
| Toggle | \`:::toggle{title="Details"}\` ... \`:::\`; add level=2 for a toggle heading |
| Columns | \`:::columns\` holding 2 to 5 \`:::column\` ... \`:::\` blocks, then \`:::\` |
| Contents | \`::toc\` (follows the headings) |
| Embed | \`::embed{url=...}\` for YouTube, Vimeo, Loom, Figma, Maps, Google Sheets and Slides, X, Gist, CodePen, Miro, Typeform, Spotify. Unknown links become a bookmark. |
| Bookmark | \`::bookmark{url=...}\` (a link card) |
| Link to a doc | \`::doc{id=...}\` |
| Live artifact | \`::artifact{id=...}\` |
| Image | \`![alt text](url)\` |
| Divider | \`---\` |
| Person | \`@[Name](email)\` |
| Date | \`@date(2026-12-20)\` |
| Coloured text | \`:color[text]{color=red}\` |

## Choosing structure
- A comparison of three or more items goes in a table.
- Steps go in a numbered list.
- Warnings go in a callout.
- Optional detail goes in a toggle.
- Code always goes in a code block with a language.
- A doc over about 800 words, or with more than five headings, gets \`::toc\` near the top.
- Open questions are to-dos, so someone can tick them off.
- One idea per paragraph. Headings say what the section concludes, not just its topic.

## Recipes by kind of doc
- PRD: a summary callout; Problem; Goals and Non-goals (lists); Requirements (table: requirement, priority, notes); User flow (mermaid); Open questions (to-dos); \`::toc\` when long.
- RFC or technical design: Context; Decision (callout); Options considered (table); Design with diagrams; Rollout (numbered list); Risks (table); Alternatives in toggles.
- Incident postmortem: Summary callout (impact, duration); Timeline (table); Root cause; What went well / badly (lists); Action items (to-dos with @people and @dates).
- Meeting notes: Attendees (@mentions); Agenda (numbered); Notes; Decisions (callout); Action items (to-dos).
- Runbook: When to use (callout); Steps (numbered, commands in code blocks); Rollback (numbered); Escalation (people).
- Letters and invoices: start from a template (list_templates) rather than writing the layout yourself.
- Business one-pager or plan: summary first, then sections that each end with a decision or number; tables for money and timelines.

## Style
Write plainly, in short sentences. Do not add filler intros or closing summaries.
Do not invent facts, names or numbers: leave a clearly marked gap for the person.
`;
