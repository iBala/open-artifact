/**
 * The emoji list that opens on ":" plus a few letters, like ":rocket".
 */

import { useEffect, useState } from 'react';
import type { Editor } from '@tiptap/react';
import { searchEmoji } from '@open-artifact/doc';
import type { SlashQuery } from './slash';
import { useFloatingStyle } from './SlashMenu';

export function EmojiSuggest({ editor, query, onClose }: { editor: Editor; query: SlashQuery; onClose: () => void }) {
  const matches = searchEmoji(query.query, 8);
  const [active, setActive] = useState(0);
  const coords = editor.view.coordsAtPos(query.from);
  const { ref, style } = useFloatingStyle(coords, [matches.length]);

  useEffect(() => setActive(0), [query.query]);

  const pick = (emoji: string) => {
    editor.chain().focus().insertContentAt({ from: query.from, to: query.to }, emoji).run();
    onClose();
  };

  useEffect(() => {
    if (matches.length === 0) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'ArrowDown') setActive((i) => (i + 1) % matches.length);
      else if (event.key === 'ArrowUp') setActive((i) => (i - 1 + matches.length) % matches.length);
      else if ((event.key === 'Enter' || event.key === 'Tab') && matches[active]) pick(matches[active].emoji);
      else if (event.key === 'Escape') onClose();
      else return;
      event.preventDefault();
      event.stopPropagation();
    };
    const dom = editor.view.dom;
    dom.addEventListener('keydown', onKey, true);
    return () => dom.removeEventListener('keydown', onKey, true);
  });

  if (matches.length === 0) return null;
  return (
    <div ref={ref} className="oa-menu oa-emoji-suggest" style={style} role="listbox" aria-label="Emoji">
      {matches.map((entry, index) => (
        <button
          key={entry.emoji + entry.name}
          type="button"
          role="option"
          aria-selected={index === active}
          className="oa-menu-item"
          onMouseEnter={() => setActive(index)}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => pick(entry.emoji)}
        >
          <span className="oa-emoji-glyph" aria-hidden="true">
            {entry.emoji}
          </span>
          <span className="oa-menu-name">:{entry.shortcodes[0] ?? entry.name}:</span>
        </button>
      ))}
    </div>
  );
}
