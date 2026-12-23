/**
 * What surrounds a doc's text: its emoji icon, the quiet line under the
 * title, page settings, the contents strip and the "Linked from" list.
 * Shared by the editor and the reading view, so both look the same.
 */

import { useEffect, useRef, useState } from 'react';
import { Extension } from '@tiptap/core';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import { endpoints, type PageInfo, type PageRef, type PageSettings, type PageSettingsChange } from '../api';
import { Link } from '../router';
import { EmojiPicker } from './EmojiPicker';
import { flash } from './flash';
import { safeDecode } from './safe-urls';
import { viewOf } from '../types/registry';

// ---------------------------------------------------------------------------
// The page's info, kept fresh
// ---------------------------------------------------------------------------

export function usePageInfo(artifactId: string) {
  const [page, setPage] = useState<PageInfo | null>(null);
  useEffect(() => {
    let live = true;
    const load = () =>
      endpoints
        .page(artifactId)
        .then((info) => live && setPage(info))
        .catch(() => undefined);
    void load();
    // Backlinks and sub-pages change as other people write; a minute is fresh enough.
    const timer = window.setInterval(load, 60_000);
    return () => {
      live = false;
      window.clearInterval(timer);
    };
  }, [artifactId]);

  const update = async (input: { icon?: string | null; settings?: PageSettingsChange }) => {
    // Show it at once; the server's answer replaces it.
    setPage((current) =>
      current
        ? {
            ...current,
            ...('icon' in input ? { icon: input.icon ?? null } : {}),
            settings: input.settings ? mergeSettings(current.settings, input.settings) : current.settings,
          }
        : current,
    );
    try {
      setPage(await endpoints.updatePage(artifactId, input));
    } catch {
      setPage(await endpoints.page(artifactId).catch(() => null));
    }
  };
  return { page, update, replace: setPage };
}

/**
 * A settings change as the server will apply it: header and footer merge
 * over what is there, null takes them away. Used to show a change at once.
 */
export function mergeSettings(current: PageSettings, change: PageSettingsChange): PageSettings {
  const { header, footer, ...rest } = change;
  const next: PageSettings = { ...current, ...rest };
  if (header !== undefined) {
    next.header = header === null ? null : { ...(current.header ?? { style: 'modern', logo: null, name: '', tagline: '', details: '', color: '#3141F5' }), ...header };
  }
  if (footer !== undefined) next.footer = footer === null ? null : { ...(current.footer ?? { text: '', pageNumbers: true }), ...footer };
  return next;
}

/** Classes a page's settings put on its column. */
export function pageClasses(settings: PageSettings | undefined): string {
  if (!settings) return '';
  return [
    settings.fullWidth ? 'is-full-width' : '',
    settings.smallText ? 'is-small-text' : '',
    settings.font !== 'sans' ? `is-font-${settings.font}` : '',
  ]
    .filter(Boolean)
    .join(' ');
}

// ---------------------------------------------------------------------------
// Icon and breadcrumb, above the title
// ---------------------------------------------------------------------------

export function PageTop({
  page,
  editable,
  onIcon,
}: {
  page: PageInfo | null;
  editable: boolean;
  onIcon: (icon: string | null) => void;
}) {
  const [picking, setPicking] = useState(false);
  const icon = page?.icon ?? null;
  return (
    <div className="oa-page-top">
      {page?.parent && (
        <Link to={`/a/${page.parent.slug}`} className="oa-page-parent">
          <span aria-hidden="true">{page.parent.icon ?? '▤'}</span> {page.parent.title}
        </Link>
      )}
      {icon ? (
        <button type="button" className="oa-page-icon" aria-label="Change the icon" disabled={!editable} onClick={() => setPicking(true)}>
          {icon}
        </button>
      ) : (
        editable && (
          <button type="button" className="oa-page-add-icon" onClick={() => setPicking(true)}>
            ☺ Add icon
          </button>
        )
      )}
      {picking && (
        <EmojiPicker
          className="oa-page-icon-picker"
          onPick={(emoji) => {
            onIcon(emoji);
            setPicking(false);
          }}
          onRemove={icon ? () => (onIcon(null), setPicking(false)) : undefined}
          onClose={() => setPicking(false)}
        />
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// The quiet line under the title, drawn inside the editor after the first heading
// ---------------------------------------------------------------------------

const metaKey = new PluginKey('oaMetaLine');

/** A line under the doc's title that the editor never lets anyone type into. */
export function metaLineExtension(element: HTMLElement) {
  return Extension.create({
    name: 'oaMetaLine',
    addProseMirrorPlugins() {
      return [
        new Plugin({
          key: metaKey,
          props: {
            decorations(state) {
              const first = state.doc.firstChild;
              if (!first || first.type.name !== 'heading') return DecorationSet.empty;
              return DecorationSet.create(state.doc, [
                Decoration.widget(first.nodeSize, () => element, { side: -1, key: 'meta', ignoreSelection: true }),
              ]);
            },
          },
        }),
      ];
    },
  });
}

export function metaText(page: PageInfo | null, personId: string | null, now = Date.now()): string {
  if (!page) return '';
  const who = page.updatedBy && page.updatedBy.id === personId ? 'You' : (page.updatedBy?.name ?? 'Someone');
  return `${who} updated ${timeAgo(page.updatedAt, now)}`;
}

export function timeAgo(iso: string, now = Date.now()): string {
  const seconds = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (seconds < 45) return 'just now';
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? '' : 's'} ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} hour${hours === 1 ? '' : 's'} ago`;
  const days = Math.round(hours / 24);
  if (days < 30) return `${days} day${days === 1 ? '' : 's'} ago`;
  return new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

// ---------------------------------------------------------------------------
// Page settings
// ---------------------------------------------------------------------------

export function PageSettingsMenu({
  page,
  onChange,
  onDesign,
}: {
  page: PageInfo;
  onChange: (settings: PageSettingsChange) => void;
  /** Opens the page design panel: brand, letterhead, footer, watermark. */
  onDesign?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (event: MouseEvent) => root.current && !root.current.contains(event.target as Node) && setOpen(false);
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open]);
  const { settings } = page;
  const toggle = (key: 'fullWidth' | 'smallText' | 'locked', label: string, hint?: string) => (
    <button type="button" role="menuitemcheckbox" aria-checked={settings[key]} className="oa-menu-row oa-setting" onClick={() => onChange({ [key]: !settings[key] })}>
      <span>
        {label}
        {hint && <span className="oa-setting-hint">{hint}</span>}
      </span>
      <span className={`oa-switch${settings[key] ? ' is-on' : ''}`} aria-hidden="true" />
    </button>
  );
  return (
    <div ref={root} className="oa-page-settings">
      <button type="button" className="oa-doc-ghost" aria-label="Page settings" aria-expanded={open} title="Page settings" onClick={() => setOpen((v) => !v)}>
        ⋯
      </button>
      {open && (
        <div className="oa-menu oa-settings-menu" role="menu">
          {onDesign && (
            <>
              <button
                type="button"
                role="menuitem"
                className="oa-menu-row oa-setting oa-design-entry"
                onClick={() => {
                  setOpen(false);
                  onDesign();
                }}
              >
                <span>
                  Brand and page design
                  <span className="oa-setting-hint">Letterhead, footer, watermark, printed page</span>
                </span>
                <span aria-hidden="true">›</span>
              </button>
              <hr />
            </>
          )}
          <p className="oa-menu-label">Style</p>
          <div className="oa-fonts" role="radiogroup" aria-label="Font">
            {(['sans', 'serif', 'mono'] as const).map((font) => (
              <button key={font} type="button" role="radio" aria-checked={settings.font === font} className={`oa-font oa-font-${font}`} onClick={() => onChange({ font })}>
                <span className="oa-font-sample">Ag</span>
                {font === 'sans' ? 'Default' : font === 'serif' ? 'Serif' : 'Mono'}
              </button>
            ))}
          </div>
          {toggle('smallText', 'Small text')}
          {toggle('fullWidth', 'Full width')}
          <hr />
          {toggle('locked', 'Lock page', 'Nobody can edit until it is unlocked')}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Contents strip
// ---------------------------------------------------------------------------

export interface ContentsItem {
  key: string;
  level: number;
  text: string;
  element: () => HTMLElement | null;
}

/**
 * A dash per heading beside the page, the current section in the accent.
 * Hovering directly over the dashes opens the full outline after a brief
 * hover-intent pause so brushing past the margin never flashes it open.
 */
export function ContentsStrip({ items }: { items: ContentsItem[] }) {
  const [current, setCurrent] = useState(0);
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const openTimer = useRef<number | undefined>(undefined);
  const closeTimer = useRef<number | undefined>(undefined);

  useEffect(() => {
    const onScroll = () => {
      let index = 0;
      items.forEach((item, i) => {
        const top = item.element()?.getBoundingClientRect().top;
        if (top !== undefined && top < 140) index = i;
      });
      setCurrent(index);
    };
    onScroll();
    window.addEventListener('scroll', onScroll, true);
    return () => window.removeEventListener('scroll', onScroll, true);
  }, [items]);

  useEffect(
    () => () => {
      window.clearTimeout(openTimer.current);
      window.clearTimeout(closeTimer.current);
    },
    [],
  );

  if (items.length < 2) return null;
  const top = Math.min(...items.map((item) => item.level));
  const jump = (item: ContentsItem) => {
    const element = item.element();
    if (!element) return;
    element.scrollIntoView({ behavior: 'smooth', block: 'start' });
    flash(element);
    setOpen(false);
  };

  const scheduleOpen = () => {
    window.clearTimeout(closeTimer.current);
    if (open) return;
    window.clearTimeout(openTimer.current);
    openTimer.current = window.setTimeout(() => setOpen(true), 180);
  };

  const keepOpen = () => {
    window.clearTimeout(openTimer.current);
    window.clearTimeout(closeTimer.current);
  };

  const scheduleClose = () => {
    window.clearTimeout(openTimer.current);
    window.clearTimeout(closeTimer.current);
    closeTimer.current = window.setTimeout(() => setOpen(false), 180);
  };

  return (
    <nav
      className="oa-contents"
      aria-label="Contents"
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          window.clearTimeout(openTimer.current);
          setOpen(false);
        }
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && open) {
          event.stopPropagation();
          window.clearTimeout(openTimer.current);
          window.clearTimeout(closeTimer.current);
          setOpen(false);
          triggerRef.current?.focus();
        }
      }}
    >
      <div className="oa-contents-anchor">
        <button
          ref={triggerRef}
          type="button"
          className="oa-contents-trigger"
          aria-label="Contents"
          aria-expanded={open}
          onClick={() => {
            keepOpen();
            setOpen((was) => !was);
          }}
          onMouseEnter={scheduleOpen}
          onMouseLeave={scheduleClose}
        >
          <ul className="oa-contents-dashes" aria-hidden="true">
            {items.map((item, index) => (
              <li key={item.key} data-level={item.level - top + 1} className={index === current ? 'is-current' : undefined} />
            ))}
          </ul>
        </button>
        {open && (
          <div className="oa-contents-pop" onMouseEnter={keepOpen} onMouseLeave={scheduleClose}>
            <p className="oa-menu-label">Contents</p>
            <ul>
              {items.map((item, index) => (
                <li key={item.key} data-level={item.level - top + 1}>
                  <button type="button" className={index === current ? 'is-current' : undefined} onClick={() => jump(item)}>
                    {item.text}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </nav>
  );
}

// ---------------------------------------------------------------------------
// Linked from
// ---------------------------------------------------------------------------

/** Sub-pages the text does not already show as a card, so none is ever lost. */
export function SubPages({ pages, shown }: { pages: PageRef[]; shown: Set<string> }) {
  const rest = pages.filter((page) => !shown.has(page.id) && !shown.has(page.slug));
  if (rest.length === 0) return null;
  return (
    <section className="oa-subpages" aria-label="Sub-pages">
      <ul>
        {rest.map((page) => (
          <li key={page.id}>
            <Link to={`/a/${page.slug}`} className="oa-doclink">
              <span className="oa-doclink-icon" aria-hidden="true">
                {page.icon ?? '▤'}
              </span>
              <span>{page.title}</span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function Backlinks({ links }: { links: PageRef[] }) {
  if (links.length === 0) return null;
  return (
    <section className="oa-backlinks" aria-label="Linked from">
      <p className="oa-menu-label">Linked from</p>
      <ul>
        {links.map((link) => (
          <li key={link.id}>
            <Link to={`/a/${link.slug}`} className="oa-backlink">
              <span aria-hidden="true">{link.icon ?? viewOf(link.type).icon}</span> {link.title}
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Scrolls to and flashes the block a "#b-…" link points at, once it exists. */
export function useBlockAnchor(root: () => HTMLElement | null, ready: boolean) {
  useEffect(() => {
    if (!ready) return;
    const go = () => {
      const hash = safeDecode(window.location.hash.slice(1));
      if (!hash.startsWith('b-')) return;
      const id = hash.slice(2);
      const element = root()?.querySelector<HTMLElement>(`[data-block-id="${CSS.escape(id)}"], [id="${CSS.escape(hash)}"]`);
      if (!element) return;
      element.scrollIntoView({ block: 'center' });
      flash(element);
    };
    const timer = window.setTimeout(go, 150);
    window.addEventListener('hashchange', go);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('hashchange', go);
    };
  }, [root, ready]);
}
