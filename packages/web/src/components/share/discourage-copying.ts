/**
 * For a public reader of a doc whose owner chose "Discourage copying": no
 * selecting, copying or cutting the doc's text, no right-click menu on it, and
 * no print or save shortcuts. A deterrent, as the share dialog says; the page
 * cannot stop a screenshot.
 *
 * Only the content is guarded: the element marked `data-oa-protected`. The
 * search box, comment boxes and the sidebar (dragging into folders included)
 * keep working as everywhere else.
 */

import { useEffect } from 'react';

/** The attribute that marks the guarded content. */
export const PROTECTED_ATTRIBUTE = 'data-oa-protected';

/** Shortcuts that act on the whole page wherever focus is. */
const PAGE_KEYS = new Set(['p', 's']);
/** Shortcuts that act on a selection, so only matter inside the content. */
const SELECTION_KEYS = new Set(['c', 'x', 'a']);

/** True for a node inside the guarded content and not in a box someone types in. */
export function isGuarded(node: EventTarget | Node | null): boolean {
  const element = node instanceof Element ? node : node instanceof Node ? node.parentElement : null;
  if (!element) return false;
  if (element.closest('input, textarea, select')) return false;
  return element.closest(`[${PROTECTED_ATTRIBUTE}]`) !== null;
}

/** True when the selection takes in any of the guarded content, select-all included. */
function selectionIsGuarded(): boolean {
  const selection = document.getSelection();
  if (!selection || selection.rangeCount === 0 || selection.isCollapsed) return false;
  if (isGuarded(selection.anchorNode) || isGuarded(selection.focusNode)) return true;
  return [...document.querySelectorAll(`[${PROTECTED_ATTRIBUTE}]`)].some((element) => selection.containsNode(element, true));
}

export function useDiscourageCopying(active: boolean): void {
  useEffect(() => {
    if (!active) return;
    const root = document.documentElement;
    root.classList.add('oa-no-copy');

    const onTarget = (event: Event) => {
      if (isGuarded(event.target as Node | null)) event.preventDefault();
    };
    const onClipboard = (event: Event) => {
      // Copying out of a box someone types in (a comment, the search) is theirs.
      if (event.target instanceof Element && event.target.closest('input, textarea, select')) return;
      if (isGuarded(event.target as Node | null) || selectionIsGuarded()) event.preventDefault();
    };
    const keys = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey)) return;
      const key = event.key.toLowerCase();
      if (PAGE_KEYS.has(key)) event.preventDefault();
      else if (SELECTION_KEYS.has(key) && (isGuarded(document.activeElement) || (key !== 'a' && selectionIsGuarded()))) {
        event.preventDefault();
      }
    };

    const clipboard = ['copy', 'cut'] as const;
    const pointer = ['contextmenu', 'dragstart'] as const;
    for (const name of clipboard) document.addEventListener(name, onClipboard);
    for (const name of pointer) document.addEventListener(name, onTarget);
    document.addEventListener('keydown', keys);
    return () => {
      root.classList.remove('oa-no-copy');
      for (const name of clipboard) document.removeEventListener(name, onClipboard);
      for (const name of pointer) document.removeEventListener(name, onTarget);
      document.removeEventListener('keydown', keys);
    };
  }, [active]);
}
