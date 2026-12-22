/**
 * Commenting by pointing: while it is on, whatever is under the pointer is
 * outlined and a click comments on it instead of doing what it usually does.
 *
 * Each artifact type says what counts as a thing (a block, a widget, an object
 * on a slide). An HTML artifact's page runs in its own frame, so its half is in
 * the server's comments/bridge.ts and follows the same rules.
 */

import { useEffect, useRef } from 'react';

export interface Picked<T> {
  /** What gets the outline. */
  element: Element;
  what: T;
}

const SWALLOWED = ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'click', 'dblclick', 'auxclick'] as const;

/** Somebody has started writing a comment, which another click must not throw away. */
export function draftInProgress(): boolean {
  return [...document.querySelectorAll<HTMLTextAreaElement>('[data-oa-composer] textarea')].some((field) => field.value.trim() !== '');
}

export function useElementPicker<T>({
  on,
  root,
  find,
  onPick,
  holding,
}: {
  on: boolean;
  root: HTMLElement | null;
  /** The thing at an element, or null where a click should do what it always does. */
  find: (target: Element) => Picked<T> | null;
  onPick: (picked: Picked<T>, at: { x: number; y: number }) => void;
  /** The comment box is open: the outline stays on what it is about. */
  holding: boolean;
}): void {
  const latest = useRef({ find, onPick, holding });
  latest.current = { find, onPick, holding };
  const release = useRef<(() => void) | null>(null);

  useEffect(() => {
    if (!on || !root) return undefined;
    // Drawn over the page rather than on the element: an editor watches its
    // own document for changes and would take a class for somebody's edit.
    const box = document.createElement('div');
    box.className = 'oa-pick-box';
    box.hidden = true;
    document.body.append(box);
    let shown: Element | null = null;
    let pinned: Element | null = null;
    let over: EventTarget | null = null;

    const draw = () => {
      const element = pinned ?? shown;
      const rect = element?.isConnected ? element.getBoundingClientRect() : null;
      box.hidden = !rect || (rect.width === 0 && rect.height === 0);
      if (!rect) return;
      box.style.transform = `translate(${rect.left - 3}px, ${rect.top - 3}px)`;
      box.style.width = `${rect.width + 6}px`;
      box.style.height = `${rect.height + 6}px`;
    };
    release.current = () => {
      pinned = null;
      shown = null;
      draw();
    };

    const onMove = (event: PointerEvent) => {
      if (event.pointerType === 'touch') return;
      if (event.target === over && shown?.isConnected) return;
      over = event.target;
      shown = latest.current.find(event.target as Element)?.element ?? null;
      draw();
    };
    const onLeave = () => {
      shown = null;
      draw();
    };
    const onPress = (event: Event) => {
      const mouse = event as MouseEvent;
      const picked = latest.current.find(event.target as Element);
      if (!picked) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.type !== 'click' || (latest.current.holding && draftInProgress())) return;
      pinned = picked.element;
      draw();
      latest.current.onPick(picked, { x: mouse.clientX, y: mouse.clientY });
    };

    root.setAttribute('data-oa-picking', '');
    root.addEventListener('pointermove', onMove, true);
    root.addEventListener('pointerleave', onLeave);
    for (const name of SWALLOWED) root.addEventListener(name, onPress, true);
    window.addEventListener('scroll', draw, true);
    window.addEventListener('resize', draw);
    return () => {
      release.current = null;
      box.remove();
      root.removeAttribute('data-oa-picking');
      root.removeEventListener('pointermove', onMove, true);
      root.removeEventListener('pointerleave', onLeave);
      for (const name of SWALLOWED) root.removeEventListener(name, onPress, true);
      window.removeEventListener('scroll', draw, true);
      window.removeEventListener('resize', draw);
    };
  }, [on, root]);

  useEffect(() => {
    if (!holding) release.current?.();
  }, [holding]);
}

/** Beside the click, and wholly on screen. */
export function besideClick(at: { x: number; y: number }, width: number, height = 230): { top: number; left: number } {
  return {
    top: Math.max(8, Math.min(at.y + 12, window.innerHeight - height)),
    left: Math.max(8, Math.min(at.x - 24, window.innerWidth - width - 8)),
  };
}
