/**
 * A small emoji picker: search by name, or pick from the common ones.
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import { searchEmoji } from '@open-artifact/doc';

const COMMON = ['💡', '📌', '✅', '⚠️', '❗', '🚀', '📝', '📎', '🔥', '🎯', '📊', '🧭', '🗓️', '💬', '👋', '🙂', '🎉', '⭐', '🔒', '🧪', '🛠️', '📣', '❤️', '👀'];

export function EmojiPicker({
  onPick,
  onClose,
  onRemove,
  className,
}: {
  onPick: (emoji: string) => void;
  onClose: () => void;
  /** Offered when there is something to take away, such as a page icon. */
  onRemove?: () => void;
  className?: string;
}) {
  const [query, setQuery] = useState('');
  const root = useRef<HTMLDivElement>(null);
  const results = useMemo(() => (query.trim() ? searchEmoji(query.trim(), 48).map((entry) => entry.emoji) : COMMON), [query]);

  useEffect(() => {
    const onDown = (event: MouseEvent) => {
      if (root.current && !root.current.contains(event.target as Node)) onClose();
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [onClose]);

  return (
    <div ref={root} className={`oa-emoji-picker${className ? ` ${className}` : ''}`} role="dialog" aria-label="Pick an emoji">
      <div className="oa-emoji-search">
        <input
          autoFocus
          value={query}
          placeholder="Search emoji"
          aria-label="Search emoji"
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Escape') onClose();
            if (event.key === 'Enter' && results[0]) onPick(results[0]);
          }}
        />
        {onRemove && (
          <button type="button" className="oa-emoji-remove" onClick={onRemove}>
            Remove
          </button>
        )}
      </div>
      <div className="oa-emoji-grid">
        {results.map((emoji) => (
          <button key={emoji} type="button" onClick={() => onPick(emoji)} aria-label={emoji}>
            {emoji}
          </button>
        ))}
        {results.length === 0 && <p className="oa-emoji-empty">No emoji called “{query}”</p>}
      </div>
    </div>
  );
}
