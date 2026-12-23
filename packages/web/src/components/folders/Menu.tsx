/**
 * A popover menu that can open from inside the sidebar.
 *
 * The sidebar scrolls, and anything absolutely positioned inside a scrolling box
 * is clipped by it, so the menu is placed with fixed coordinates taken from the
 * button that opened it. It behaves the way a menu is expected to: focus moves
 * into it, arrow keys walk the items, Escape and a click outside close it, and
 * focus goes back to the button.
 */

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Glyph } from './icons.js';

export function Popover({
  anchor,
  open,
  onClose,
  label,
  width = 232,
  side = 'right',
  children,
}: {
  anchor: HTMLElement | null;
  open: boolean;
  onClose: () => void;
  label: string;
  width?: number;
  /** Beside the anchor (sidebar rows) or below it (toolbar buttons). */
  side?: 'right' | 'below';
  children: React.ReactNode;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState<{ left: number; top: number } | null>(null);

  useLayoutEffect(() => {
    if (!open || !anchor) return;
    const place = () => {
      const rect = anchor.getBoundingClientRect();
      const height = panel.current?.offsetHeight ?? 0;
      let left = side === 'right' ? rect.right + 6 : rect.right - width;
      let top = side === 'right' ? rect.top - 4 : rect.bottom + 6;
      left = Math.max(8, Math.min(left, window.innerWidth - width - 8));
      if (height) top = Math.max(8, Math.min(top, window.innerHeight - height - 8));
      setPosition({ left, top });
    };
    place();
    // Measured again once drawn, so a tall menu near the bottom moves up.
    const frame = requestAnimationFrame(place);
    window.addEventListener('resize', place);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('resize', place);
    };
  }, [open, anchor, side, width]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (panel.current?.contains(target) || anchor?.contains(target)) return;
      onClose();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        onClose();
        anchor?.focus();
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open, anchor, onClose]);

  // Focus the first thing in the menu once it is placed, unless something in it
  // (a search field) has already claimed focus.
  useEffect(() => {
    if (!open || !position) return;
    const root = panel.current;
    if (!root || root.contains(document.activeElement)) return;
    root.querySelector<HTMLElement>('input, [role="menuitem"], [role="option"]')?.focus();
  }, [open, position]);

  if (!open) return null;

  return (
    <div
      ref={panel}
      role="menu"
      aria-label={label}
      onKeyDown={(event) => {
        if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
        const items = Array.from(
          panel.current?.querySelectorAll<HTMLElement>('[role="menuitem"]:not([disabled]), [role="option"]') ?? [],
        );
        if (items.length === 0) return;
        event.preventDefault();
        const at = items.indexOf(document.activeElement as HTMLElement);
        const next = event.key === 'ArrowDown' ? (at + 1) % items.length : (at - 1 + items.length) % items.length;
        items[next]?.focus();
      }}
      className="oa-pop fixed z-50 overflow-hidden rounded-[--radius] border border-line bg-surface py-1 text-ink shadow-[--shadow-pop]"
      style={{ width, left: position?.left ?? -9999, top: position?.top ?? -9999 }}
    >
      {children}
    </div>
  );
}

export function MenuItem({
  icon,
  iconNode,
  children,
  onSelect,
  tone = 'default',
  hint,
  disabled = false,
}: {
  icon?: React.ComponentProps<typeof Glyph>['name'];
  iconNode?: React.ReactNode;
  children: React.ReactNode;
  onSelect: () => void;
  tone?: 'default' | 'danger';
  hint?: string;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="menuitem"
      disabled={disabled}
      onClick={onSelect}
      className={[
        'mx-1 flex w-[calc(100%-8px)] items-center gap-2.5 rounded-[--radius-sm] px-2 py-[6px] text-left text-[13px] outline-none disabled:opacity-50',
        tone === 'danger'
          ? 'text-danger hover:bg-danger-wash focus-visible:bg-danger-wash'
          : 'text-ink hover:bg-accent hover:text-white focus-visible:bg-accent focus-visible:text-white',
      ].join(' ')}
    >
      {icon ? <Glyph name={icon} size={14} className="opacity-80" /> : iconNode}
      <span className="min-w-0 flex-1 truncate">{children}</span>
      {hint && <span className="text-[11px] opacity-70">{hint}</span>}
    </button>
  );
}

export function MenuSeparator() {
  return <div role="separator" className="my-1 border-t border-line-2" />;
}

export function MenuLabel({ children }: { children: React.ReactNode }) {
  return (
    <div className="px-3 pb-1 pt-1.5 text-[10.5px] font-semibold uppercase tracking-[0.08em] text-ink-3">
      {children}
    </div>
  );
}
