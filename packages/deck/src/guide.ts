/** What agents read before making or changing a deck. Built from the layouts and themes themselves. */

import { LAYOUTS } from './layouts.js';
import { COLOR_TOKENS, ELEMENT_TYPES, FONT_KEYS, SHAPES, THEME_COLOR_KEYS } from './schema.js';
import { PRESETS } from './themes.js';

const layouts = Object.entries(LAYOUTS)
  .map(([name, l]) => `- \`${name}\`: ${l.use} Slots: ${l.slots.length ? l.slots.map((s) => `\`${s.role}\`${s.type === 'any' ? ' (chart, table, image, stat, code or text)' : ''}`).join(', ') : 'none'}.`)
  .join('\n');

export const DECK_GUIDE = `# Making a deck

## The quickest good deck
Pick a layout for each slide and fill its slots. The layout places everything; you do not need coordinates.

\`\`\`json
{ "title": "Q3 review", "theme": { "preset": "harbor" }, "slides": [
  { "layout": "title", "content": { "kicker": "October 2026", "title": "Q3 review", "subtitle": "Growth held while costs fell" } },
  { "layout": "visual", "notes": "Pause on August.", "content": {
    "title": "Revenue grew every month",
    "visual": { "type": "chart", "props": { "kind": "bar", "categories": ["Jul", "Aug", "Sep"], "series": [{ "name": "Revenue", "values": [410, 455, 520] }], "show_values": true, "format": { "prefix": "$", "suffix": "K" } } },
    "caption": "Source: finance ledger" } },
  { "layout": "title_content", "content": { "title": "Three things to decide", "body": "- **Hiring:** two roles or three\\n- **Pricing:** hold until January\\n- **Berlin:** go or stop" } }
] }
\`\`\`

## What makes it work
- Title each slide with its point ("Costs fell 12%"), not its topic ("Costs").
- One idea a slide. Five short bullets at most; put the rest in \`notes\`.
- Show numbers as a chart, a \`big_number\` or a small table, not as bullets. Use only figures you were given.
- Vary the layouts. Open a long deck's parts with \`section\`. Finish on \`closing\` with the ask.
- Read the \`warnings\` that come back. They say what does not fit, overlaps, is too small or is hard to read. Fix those before you say it is done.

## Layouts
${layouts}

## Text
Each line is a paragraph. \`**bold**\`, \`*italic*\`, \`~~strike~~\`, \`\` \`code\` \`\`, \`<u>underline</u>\`, \`[words](https://…)\`, \`[words]{accent}\` for a colour, \`- \` bullets (two spaces per level), \`1. \` numbers. No headings: use the slots.

## Elements
Types: ${ELEMENT_TYPES.map((t) => `\`${t}\``).join(', ')}. Shapes: ${SHAPES.join(', ')}.
A slide is 1920 × 1080. \`frame\` is { x, y, w, h } from the top left. Keep 120 clear at the sides. Later elements sit on top.
\`style.size\` is in the same units; 2 units are 1 pt. Body text is 44, and nothing should go under 24. Text shrinks to fit its box.
Images must be uploaded first with add_deck_image. Give each one \`alt\` text.

## Colour and theme
Themes: ${Object.keys(PRESETS).map((p) => `\`${p}\``).join(', ')}.
Name colours rather than writing hex, so the deck can change theme: ${COLOR_TOKENS.join(', ')}.
\`set_theme\` also takes \`colors\` (${THEME_COLOR_KEYS.join(', ')}), \`chart\`, \`heading_font\` and \`body_font\` (${FONT_KEYS.join(', ')}). Title, section and closing slides use the cover_ colours.

## Changing a deck
Read it first: every slide (\`s:…\`) and element (\`e:…\`) has an id. Then send small batches to edit_deck:

\`\`\`json
[
  { "op": "set_text", "id": "e:k3f9x2ab", "text": "Costs fell **12%**" },
  { "op": "update_element", "id": "e:chart1", "props": { "horizontal": true }, "style": { "size": 30 } },
  { "op": "add_slide", "after": "s:intro", "layout": "big_number", "content": { "title": "Churn", "number": "1.8%", "caption": "Down from 2.6% in June" } },
  { "op": "add_element", "slide": "s:intro", "element": { "type": "shape", "props": { "shape": "arrow", "text": "Next" }, "frame": { "x": 1400, "y": 800, "w": 320, "h": 140 } } },
  { "op": "change_layout", "id": "s:plan", "layout": "two_column" },
  { "op": "move_slide", "id": "s:plan", "after": null }
]
\`\`\`

- A batch lands whole or not at all; errors say which operation and why.
- \`mode: "suggest"\` holds the batch as one suggestion for a person to accept. Use it on somebody else's deck.
- \`dry_run\` checks a batch and returns its warnings without changing anything.
- Change what was asked. Do not rebuild a deck to edit a slide: people's comments and work are attached to its ids.
`;
