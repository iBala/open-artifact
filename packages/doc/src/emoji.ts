/**
 * Emoji, for the picker and for `:shortcode:` in Markdown. Emoji are stored as
 * the characters themselves, so a doc reads the same everywhere.
 */

import { Extension, type MarkdownParseHelpers, type MarkdownToken } from '@tiptap/core';
import { emojis } from '@tiptap/extension-emoji';

export interface EmojiEntry {
  emoji: string;
  name: string;
  shortcodes: string[];
  tags: string[];
  group: string;
}

let list: EmojiEntry[] | null = null;
let byCode: Map<string, string> | null = null;

export function emojiList(): EmojiEntry[] {
  list ??= emojis
    .filter((item) => typeof item.emoji === 'string' && item.emoji !== '')
    .map((item) => ({
      emoji: item.emoji as string,
      name: item.name,
      shortcodes: item.shortcodes,
      tags: item.tags,
      group: (item as { group?: string }).group ?? '',
    }));
  return list;
}

/** The emoji for a shortcode such as "rocket", or null. */
export function emojiFor(shortcode: string): string | null {
  if (!byCode) {
    byCode = new Map();
    for (const entry of emojiList()) for (const code of entry.shortcodes) byCode.set(code, entry.emoji);
  }
  return byCode.get(shortcode) ?? null;
}

/** Searches by shortcode, name and tag; prefix matches first. */
export function searchEmoji(query: string, limit = 48): EmojiEntry[] {
  const q = query.trim().toLowerCase();
  if (!q) return emojiList().slice(0, limit);
  const starts: EmojiEntry[] = [];
  const contains: EmojiEntry[] = [];
  for (const entry of emojiList()) {
    if (entry.shortcodes.some((c) => c.startsWith(q)) || entry.name.startsWith(q)) starts.push(entry);
    else if (entry.tags.some((t) => t.startsWith(q)) || entry.name.includes(q)) contains.push(entry);
    if (starts.length >= limit) break;
  }
  return [...starts, ...contains].slice(0, limit);
}

/** Reads `:rocket:` in Markdown as the emoji itself. Unknown codes stay as typed. */
export const EmojiShortcodes = Extension.create({
  name: 'emojiShortcode',
  markdownTokenizer: {
    name: 'emojiShortcode',
    level: 'inline',
    start: (src: string) => {
      const match = /:[a-z0-9_+-]{2,40}:/.exec(src);
      return match ? match.index : -1;
    },
    tokenize(src: string) {
      const match = /^:([a-z0-9_+-]{2,40}):/.exec(src);
      if (!match) return undefined;
      const emoji = emojiFor(match[1]!);
      if (!emoji) return undefined;
      return { type: 'emojiShortcode', raw: match[0], text: emoji };
    },
  },
  parseMarkdown: (token: MarkdownToken, h: MarkdownParseHelpers) => h.createTextNode(String(token.text ?? '')),
});
