/**
 * For a public reader of a doc whose owner chose "Discourage copying": no
 * selecting, no copy or cut, no right-click menu, no print or save shortcuts.
 * A deterrent, as the share dialog says; the page cannot stop a screenshot.
 */

import { useEffect } from 'react';

const BLOCKED_KEYS = new Set(['c', 'x', 'p', 's', 'a']);

export function useDiscourageCopying(active: boolean): void {
  useEffect(() => {
    if (!active) return;
    const root = document.documentElement;
    root.classList.add('oa-no-copy');
    const stop = (event: Event) => event.preventDefault();
    const keys = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && BLOCKED_KEYS.has(event.key.toLowerCase())) event.preventDefault();
    };
    for (const name of ['copy', 'cut', 'contextmenu', 'dragstart'] as const) document.addEventListener(name, stop);
    document.addEventListener('keydown', keys);
    return () => {
      root.classList.remove('oa-no-copy');
      for (const name of ['copy', 'cut', 'contextmenu', 'dragstart'] as const) document.removeEventListener(name, stop);
      document.removeEventListener('keydown', keys);
    };
  }, [active]);
}
