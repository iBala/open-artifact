/**
 * The switch for commenting by pointing (see pick.ts), and the line that says
 * it is on. One of each, whatever type of artifact is open.
 */

import { useCallback, useEffect, useState } from 'react';
import { Button } from './primitives.js';

const TYPING = 'input, textarea, select, [contenteditable="true"]';

/** Off whenever it cannot be used, and off again for the next artifact. */
export function useCommentMode(artifactId: string | null, available: boolean): { on: boolean; set: (on: boolean) => void } {
  const [forId, setForId] = useState<string | null>(null);
  const on = available && artifactId !== null && forId === artifactId;
  const set = useCallback((next: boolean) => setForId(next ? artifactId : null), [artifactId]);

  useEffect(() => {
    if (!available) setForId(null);
  }, [available]);

  useEffect(() => {
    if (!available) return undefined;
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target instanceof Element ? event.target : null;
      if (event.key === 'Escape') {
        // Escape in the comment box closes the box, and leaves the mode on.
        if (on && !target?.closest('[data-oa-composer], [role="dialog"]')) set(false);
      } else if (event.key.toLowerCase() === 'c' && !event.shiftKey && !event.repeat) {
        if (target?.closest(TYPING) || document.querySelector('.oa-deck-present, dialog[open]')) return;
        event.preventDefault();
        set(!on);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [available, on, set]);

  return { on, set };
}

export function CommentModeButton({ mode }: { mode: { on: boolean; set: (on: boolean) => void } }) {
  return (
    <Button
      size="sm"
      tone={mode.on ? 'default' : 'ghost'}
      aria-pressed={mode.on}
      aria-label="Click to comment"
      title="Click anything to comment on it (C)"
      onClick={() => mode.set(!mode.on)}
    >
      <PointerIcon />
      <span className="hidden sm:inline">Comment</span>
    </Button>
  );
}

export function CommentModeHint({ mode }: { mode: { on: boolean; set: (on: boolean) => void } }) {
  if (!mode.on) return null;
  return (
    <div className="oa-pick-hint" role="status">
      Click anything to comment on it
      <button type="button" onClick={() => mode.set(false)}>
        Done
      </button>
    </div>
  );
}

function PointerIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" strokeLinecap="round" aria-hidden="true">
      <path d="M6 11.25H5l-2.25 2v-2h-.5a1 1 0 0 1-1-1v-6.5a1 1 0 0 1 1-1h10.5a1 1 0 0 1 1 1V6" />
      <path d="m8.25 7.75 6 2.25-2.6 1.15-1.15 2.6-2.25-6Z" />
    </svg>
  );
}
