/**
 * The blocks a person can insert from the slash menu.
 *
 * Each turns the current empty block into something, or inserts below. Kept as
 * data so the menu, its search and the command palette share one list. A
 * command that needs something first (a file, a link, a doc to point at) says
 * so in `needs`, and the editor asks for it.
 */

import type { Editor } from '@tiptap/core';
import { TextSelection } from '@tiptap/pm/state';

export type CommandGroup = 'Basic blocks' | 'Lists' | 'Media' | 'Embeds' | 'Advanced' | 'Open Artifact' | 'Inline';

export type MediaKind = 'image' | 'video' | 'audio' | 'file' | 'pdf';

export type CommandNeed =
  | { kind: 'file'; media: MediaKind }
  | { kind: 'url'; block: 'embed' | 'bookmark'; prompt: string }
  | { kind: 'doc'; block: 'docLink' | 'artifactEmbed' }
  | { kind: 'subPage' }
  | { kind: 'emoji' }
  | { kind: 'mention' };

export interface BlockCommand {
  id: string;
  label: string;
  /** Shown under the label in the palette: what it is for, in a few words. */
  hint: string;
  group: CommandGroup;
  /** Extra words the search matches, beyond the label. */
  keywords: string[];
  /** Markdown shortcut, shown at the right so people learn it. */
  shortcut?: string;
  icon: string;
  run: (editor: Editor) => void;
  /** Something the editor must ask for before the block can go in. */
  needs?: CommandNeed;
}

const paragraph = { type: 'paragraph' };
const insert = (editor: Editor, content: object | object[]) => editor.chain().focus().insertContent(content).run();

/**
 * Puts a block where the caret is: in place of the empty line it was typed
 * on, or after the current block. The caret goes into the new block, ready
 * to type, as it does in every editor people know.
 */
export function insertBlock(editor: Editor, content: object | object[]): void {
  const { $from } = editor.state.selection;
  const depth = Math.max(1, $from.depth);
  const emptyLine = $from.parent.type.name === 'paragraph' && $from.parent.content.size === 0;
  const from = emptyLine ? $from.before(depth) : $from.after(depth);
  const range = emptyLine ? { from, to: $from.after(depth) } : from;
  editor.chain().focus().insertContentAt(range, content).run();
  const { state } = editor;
  const inside = TextSelection.findFrom(state.doc.resolve(Math.min(from + 1, state.doc.content.size)), 1, true);
  if (inside) editor.view.dispatch(state.tr.setSelection(inside).scrollIntoView());
}
const today = () => new Date().toISOString().slice(0, 10);

export const BLOCK_COMMANDS: BlockCommand[] = [
  // Basic blocks
  { id: 'text', label: 'Text', hint: 'Plain writing', group: 'Basic blocks', keywords: ['paragraph', 'p'], icon: 'Aa', run: (e) => e.chain().focus().setParagraph().run() },
  { id: 'h1', label: 'Heading 1', hint: 'Big section heading', group: 'Basic blocks', keywords: ['title', 'h1'], shortcut: '#', icon: 'H1', run: (e) => e.chain().focus().setHeading({ level: 1 }).run() },
  { id: 'h2', label: 'Heading 2', hint: 'Medium section heading', group: 'Basic blocks', keywords: ['subtitle', 'h2'], shortcut: '##', icon: 'H2', run: (e) => e.chain().focus().setHeading({ level: 2 }).run() },
  { id: 'h3', label: 'Heading 3', hint: 'Small section heading', group: 'Basic blocks', keywords: ['h3'], shortcut: '###', icon: 'H3', run: (e) => e.chain().focus().setHeading({ level: 3 }).run() },
  {
    id: 'toggleHeading',
    label: 'Toggle heading',
    hint: 'A heading that folds its section',
    group: 'Basic blocks',
    keywords: ['collapsible', 'fold', 'accordion'],
    icon: '▸H',
    run: (e) => insertBlock(e, { type: 'toggle', attrs: { title: '', level: 2 }, content: [paragraph] }),
  },
  { id: 'quote', label: 'Quote', hint: 'Set a passage apart', group: 'Basic blocks', keywords: ['blockquote', 'citation'], shortcut: '>', icon: '❝', run: (e) => e.chain().focus().setBlockquote().run() },
  { id: 'divider', label: 'Divider', hint: 'A line between sections', group: 'Basic blocks', keywords: ['hr', 'rule', 'separator', 'line'], shortcut: '---', icon: '—', run: (e) => e.chain().focus().setHorizontalRule().run() },
  {
    id: 'callout',
    label: 'Callout',
    hint: 'A note that stands out',
    group: 'Basic blocks',
    keywords: ['note', 'tip', 'warning', 'info', 'aside', 'box'],
    icon: '💡',
    run: (e) => insertBlock(e, { type: 'callout', attrs: { emoji: '💡', color: 'blue' }, content: [paragraph] }),
  },

  // Lists
  { id: 'bullets', label: 'Bulleted list', hint: 'A simple list', group: 'Lists', keywords: ['ul', 'unordered', 'bullet'], shortcut: '-', icon: '•', run: (e) => e.chain().focus().toggleBulletList().run() },
  { id: 'numbers', label: 'Numbered list', hint: 'Steps in order', group: 'Lists', keywords: ['ol', 'ordered', 'number'], shortcut: '1.', icon: '1.', run: (e) => e.chain().focus().toggleOrderedList().run() },
  { id: 'tasks', label: 'To-do list', hint: 'Things to tick off', group: 'Lists', keywords: ['todo', 'task', 'checkbox', 'check'], shortcut: '[]', icon: '☑', run: (e) => e.chain().focus().toggleTaskList().run() },
  {
    id: 'toggle',
    label: 'Toggle list',
    hint: 'Hide detail until it is opened',
    group: 'Lists',
    keywords: ['collapsible', 'fold', 'details', 'accordion'],
    shortcut: '>',
    icon: '▸',
    run: (e) => insertBlock(e, { type: 'toggle', attrs: { title: '' }, content: [paragraph] }),
  },

  // Media
  { id: 'image', label: 'Image', hint: 'Upload or paste a picture', group: 'Media', keywords: ['picture', 'photo', 'img', 'upload'], icon: '🖼', needs: { kind: 'file', media: 'image' }, run: () => undefined },
  { id: 'video', label: 'Video', hint: 'Upload a video file', group: 'Media', keywords: ['mp4', 'movie', 'clip'], icon: '▶', needs: { kind: 'file', media: 'video' }, run: () => undefined },
  { id: 'audio', label: 'Audio', hint: 'Upload a recording', group: 'Media', keywords: ['sound', 'mp3', 'voice', 'podcast'], icon: '♪', needs: { kind: 'file', media: 'audio' }, run: () => undefined },
  { id: 'file', label: 'File', hint: 'Attach any file', group: 'Media', keywords: ['attachment', 'upload', 'download'], icon: '📎', needs: { kind: 'file', media: 'file' }, run: () => undefined },
  { id: 'pdf', label: 'PDF', hint: 'Show a PDF in the page', group: 'Media', keywords: ['document', 'viewer'], icon: 'PDF', needs: { kind: 'file', media: 'pdf' }, run: () => undefined },

  // Embeds
  { id: 'bookmark', label: 'Web bookmark', hint: 'A link as a card', group: 'Embeds', keywords: ['link', 'url', 'card', 'preview'], icon: '🔖', needs: { kind: 'url', block: 'bookmark', prompt: 'Paste any link' }, run: () => undefined },
  { id: 'embedVideo', label: 'YouTube, Vimeo, Loom', hint: 'Play a video in the page', group: 'Embeds', keywords: ['youtube', 'vimeo', 'loom', 'embed', 'video'], icon: '▷', needs: { kind: 'url', block: 'embed', prompt: 'Paste a YouTube, Vimeo or Loom link' }, run: () => undefined },
  { id: 'embedDesign', label: 'Figma, Miro, Maps…', hint: 'A live design, board or map', group: 'Embeds', keywords: ['figma', 'miro', 'maps', 'codepen', 'gist', 'typeform', 'spotify', 'embed', 'tweet', 'x'], icon: '◇', needs: { kind: 'url', block: 'embed', prompt: 'Paste a Figma, Miro, Google Maps, CodePen, Gist, X, Typeform or Spotify link' }, run: () => undefined },
  { id: 'embedGoogle', label: 'Google Sheets, Slides', hint: 'A Google doc, sheet or deck', group: 'Embeds', keywords: ['google', 'sheets', 'slides', 'spreadsheet', 'embed', 'gdoc'], icon: '▦', needs: { kind: 'url', block: 'embed', prompt: 'Paste a Google Docs, Sheets or Slides link' }, run: () => undefined },

  // Advanced
  { id: 'table', label: 'Table', hint: 'Rows and columns', group: 'Advanced', keywords: ['grid', 'rows', 'spreadsheet'], icon: '▤', run: (e) => e.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run() },
  { id: 'code', label: 'Code', hint: 'A block of code', group: 'Advanced', keywords: ['snippet', 'pre', 'codeblock'], shortcut: '```', icon: '</>', run: (e) => e.chain().focus().setCodeBlock().run() },
  {
    id: 'math',
    label: 'Math equation',
    hint: 'A formula, in LaTeX',
    group: 'Advanced',
    keywords: ['latex', 'katex', 'formula', 'tex', 'equation'],
    shortcut: '$$',
    icon: '∑',
    run: (e) => insertBlock(e, [{ type: 'blockMath', attrs: { latex: 'E = mc^2' } }, paragraph]),
  },
  {
    id: 'mermaid',
    label: 'Flowchart / Mermaid',
    hint: 'A flowchart, sequence, or architecture diagram',
    group: 'Advanced',
    keywords: ['diagram', 'flowchart', 'flow', 'mermaid', 'chart', 'sequence', 'architecture', 'graph'],
    icon: '⇄',
    run: (e) =>
      insertBlock(e, {
        type: 'codeBlock',
        attrs: { language: 'mermaid' },
        content: [{ type: 'text', text: 'flowchart LR\n  A[Trigger] --> B{Review}\n  B -->|Approved| C[Publish]\n  B -->|Revise| A' }],
      }),
  },
  { id: 'toc', label: 'Table of contents', hint: 'A live list of the headings', group: 'Advanced', keywords: ['toc', 'outline', 'contents', 'index'], icon: '☰', run: (e) => insertBlock(e, [{ type: 'toc' }, paragraph]) },
  {
    id: 'columns',
    label: 'Columns',
    hint: 'Side by side, two to five',
    group: 'Advanced',
    keywords: ['layout', 'side', 'grid', 'split', '2 columns', 'two'],
    icon: '▥',
    run: (e) =>
      insertBlock(e, { type: 'columns', content: [{ type: 'column', content: [paragraph] }, { type: 'column', content: [paragraph] }] }),
  },
  {
    id: 'columns3',
    label: '3 columns',
    hint: 'Three side by side',
    group: 'Advanced',
    keywords: ['layout', 'three', 'grid'],
    icon: '▥',
    run: (e) =>
      insertBlock(e, {
        type: 'columns',
        content: [{ type: 'column', content: [paragraph] }, { type: 'column', content: [paragraph] }, { type: 'column', content: [paragraph] }],
      }),
  },

  // Open Artifact
  { id: 'docLink', label: 'Link to doc', hint: 'Point at another doc', group: 'Open Artifact', keywords: ['link', 'page', 'mention', 'reference', 'doc'], shortcut: '[[', icon: '↗', needs: { kind: 'doc', block: 'docLink' }, run: () => undefined },
  { id: 'subPage', label: 'Sub-page', hint: 'A new doc inside this one', group: 'Open Artifact', keywords: ['page', 'child', 'nested', 'new doc'], icon: '▤', needs: { kind: 'subPage' }, run: () => undefined },
  { id: 'artifact', label: 'Embed artifact', hint: 'Show an HTML artifact in the page', group: 'Open Artifact', keywords: ['html', 'artifact', 'embed', 'iframe', 'app'], icon: '⧉', needs: { kind: 'doc', block: 'artifactEmbed' }, run: () => undefined },

  // Inline
  { id: 'mention', label: 'Mention a person', hint: 'Let them know', group: 'Inline', keywords: ['person', 'user', 'at', 'people'], shortcut: '@', icon: '@', needs: { kind: 'mention' }, run: () => undefined },
  { id: 'date', label: 'Date or reminder', hint: 'Today’s date, editable', group: 'Inline', keywords: ['today', 'date', 'time', 'reminder', 'deadline'], shortcut: '@today', icon: '📅', run: (e) => insert(e, [{ type: 'date', attrs: { date: today() } }, { type: 'text', text: ' ' }]) },
  { id: 'emoji', label: 'Emoji', hint: 'Pick an emoji', group: 'Inline', keywords: ['emoji', 'smiley', 'icon', 'reaction'], shortcut: ':', icon: '☺', needs: { kind: 'emoji' }, run: () => undefined },
  {
    id: 'inlineMath',
    label: 'Inline equation',
    hint: 'A formula inside a sentence',
    group: 'Inline',
    keywords: ['latex', 'katex', 'formula', 'math'],
    shortcut: '$',
    icon: '√',
    run: (e) => insert(e, [{ type: 'inlineMath', attrs: { latex: 'x^2' } }, { type: 'text', text: ' ' }]),
  },
];

/** The order groups are listed in, as columns in the menu: left then right. */
export const GROUPS_LEFT: CommandGroup[] = ['Basic blocks', 'Lists', 'Media'];
export const GROUPS_RIGHT: CommandGroup[] = ['Embeds', 'Advanced', 'Open Artifact', 'Inline'];

/** What the menu suggests before anything was used. */
const DEFAULT_SUGGESTED = ['table', 'callout', 'mermaid'];
const RECENT_KEY = 'oa.doc.recentBlocks';

/** Commands matching what was typed after the slash, best first. */
export function matchCommands(query: string): BlockCommand[] {
  const q = query.trim().toLowerCase();
  if (!q) return BLOCK_COMMANDS;
  const scored = BLOCK_COMMANDS.map((command) => {
    const label = command.label.toLowerCase();
    let score = 0;
    if (label.startsWith(q)) score = 3;
    else if (label.split(/[\s,]+/).some((word) => word.startsWith(q))) score = 2;
    else if (command.keywords.some((word) => word.startsWith(q))) score = 1;
    return { command, score };
  });
  return scored
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score)
    .map((entry) => entry.command);
}

/** The blocks this person used most recently, newest first. */
export function recentCommandIds(storage: Pick<Storage, 'getItem'> | null = safeStorage()): string[] {
  try {
    const stored = JSON.parse(storage?.getItem(RECENT_KEY) ?? '[]') as unknown;
    if (Array.isArray(stored)) return stored.filter((id): id is string => typeof id === 'string');
  } catch {
    // Unreadable: start over.
  }
  return [];
}

export function rememberCommand(id: string, storage: Pick<Storage, 'getItem' | 'setItem'> | null = safeStorage()): void {
  const next = [id, ...recentCommandIds(storage).filter((other) => other !== id)].slice(0, 6);
  try {
    storage?.setItem(RECENT_KEY, JSON.stringify(next));
  } catch {
    // Private mode or full: recents are a nicety.
  }
}

/** Three to suggest at the top of the menu: recent first, then the defaults. */
export function suggestedCommands(recent: string[] = recentCommandIds()): BlockCommand[] {
  const ids = [...recent, ...DEFAULT_SUGGESTED].filter((id, index, all) => all.indexOf(id) === index);
  return ids
    .map((id) => BLOCK_COMMANDS.find((command) => command.id === id))
    .filter((command): command is BlockCommand => Boolean(command))
    .slice(0, 3);
}

function safeStorage(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
}
