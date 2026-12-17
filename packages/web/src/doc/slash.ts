/**
 * Finds a slash command being typed: a "/" at the start of a block or after a
 * space, followed by the search so far, with the caret right after it.
 */

import type { EditorState } from '@tiptap/pm/state';

export interface SlashQuery {
  /** Document position of the slash itself. */
  from: number;
  /** Position of the caret, the end of the query. */
  to: number;
  query: string;
}

export function slashQueryAt(state: EditorState): SlashQuery | null {
  const { selection } = state;
  if (!selection.empty) return null;
  const { $from } = selection;
  if (!$from.parent.isTextblock || $from.parent.type.name === 'codeBlock') return null;

  const before = $from.parent.textBetween(0, $from.parentOffset, undefined, '￼');
  const match = /(^|\s)\/([\p{L}\p{N}]{0,24})$/u.exec(before);
  if (!match) return null;

  const query = match[2] ?? '';
  const to = selection.from;
  return { from: to - query.length - 1, to, query };
}

/**
 * An emoji shortcode being typed: ":" after a space or at the start, then at
 * least two letters of its name. Times like 10:30 never open it.
 */
export function emojiQueryAt(state: EditorState): SlashQuery | null {
  const { selection } = state;
  if (!selection.empty) return null;
  const { $from } = selection;
  if (!$from.parent.isTextblock || $from.parent.type.name === 'codeBlock') return null;
  if ($from.marks().some((mark) => mark.type.name === 'code')) return null;

  const before = $from.parent.textBetween(0, $from.parentOffset, undefined, '￼');
  const match = /(^|\s):([a-z][a-z0-9_+-]{1,30})$/.exec(before);
  if (!match) return null;
  const query = match[2] ?? '';
  const to = selection.from;
  return { from: to - query.length - 1, to, query };
}
