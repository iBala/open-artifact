/**
 * The "/" menu, in two columns as signed off, and the small prompts some
 * blocks need first: a link, a doc to point at, a person, a sub-page title.
 */

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import type { Editor } from '@tiptap/react';
import { embedFor } from '@open-artifact/doc';
import { endpoints, type SearchHit } from '../api';
import {
  BLOCK_COMMANDS,
  GROUPS_LEFT,
  GROUPS_RIGHT,
  matchCommands,
  suggestedCommands,
  type BlockCommand,
  type CommandGroup,
} from './commands';
import { BlockIcon } from './icons';
import { viewOf } from '../types/registry';

/** Where a floating menu sits: below the caret, or above it when there is no room. */
export function useFloatingStyle(anchor: { left: number; top: number; bottom: number }, deps: unknown[]): {
  ref: React.RefObject<HTMLDivElement | null>;
  style: CSSProperties;
} {
  const ref = useRef<HTMLDivElement>(null);
  const [style, setStyle] = useState<CSSProperties>({ top: anchor.bottom + 6, left: anchor.left, visibility: 'hidden' });
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const { height, width } = element.getBoundingClientRect();
    const below = anchor.bottom + 6;
    const fitsBelow = below + height < window.innerHeight - 8;
    const top = fitsBelow ? below : Math.max(8, anchor.top - height - 6);
    const left = Math.max(8, Math.min(anchor.left, window.innerWidth - width - 8));
    setStyle({ top, left, visibility: 'visible' });
    // The caller's deps are what changes the menu's size.
  }, [anchor.left, anchor.top, anchor.bottom, ...deps]);
  return { ref, style };
}

interface Section {
  group: CommandGroup | 'Suggested';
  commands: BlockCommand[];
}

export function SlashMenu({
  editor,
  at,
  query,
  onRun,
  onClose,
  showSearch = false,
}: {
  editor: Editor;
  /** Document position the menu hangs from. */
  at: number;
  /** What was typed after "/", or the palette's own search. */
  query: string;
  onRun: (command: BlockCommand) => void;
  onClose: () => void;
  /** The ⌘/ palette has its own search box; the "/" menu searches as you type. */
  showSearch?: boolean;
}) {
  const [own, setOwn] = useState('');
  const search = showSearch ? own : query;
  const [active, setActive] = useState(0);
  const list = useRef<HTMLDivElement | null>(null);

  const { columns, flat } = useMemo(() => {
    if (search.trim()) {
      const matches = matchCommands(search);
      return { columns: [[{ group: 'Suggested' as const, commands: matches }]], flat: matches };
    }
    const byGroup = (groups: CommandGroup[]): Section[] =>
      groups.map((group) => ({ group, commands: BLOCK_COMMANDS.filter((command) => command.group === group) }));
    const left: Section[] = [{ group: 'Suggested', commands: suggestedCommands() }, ...byGroup(GROUPS_LEFT)];
    const right = byGroup(GROUPS_RIGHT);
    return { columns: [left, right], flat: [...left, ...right].flatMap((section) => section.commands) };
  }, [search]);

  useEffect(() => setActive(0), [search]);

  // Keys go to the menu while it is open, before the editor sees them.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const count = Math.max(flat.length, 1);
      if (event.key === 'ArrowDown') setActive((index) => (index + 1) % count);
      else if (event.key === 'ArrowUp') setActive((index) => (index - 1 + count) % count);
      else if (event.key === 'Enter' && flat[active]) onRun(flat[active]);
      else if (event.key === 'Escape') onClose();
      else return;
      event.preventDefault();
      event.stopPropagation();
    };
    const target: HTMLElement | Window = showSearch ? window : editor.view.dom;
    target.addEventListener('keydown', onKey as EventListener, true);
    return () => target.removeEventListener('keydown', onKey as EventListener, true);
  }, [editor, flat, active, onRun, onClose, showSearch]);

  useEffect(() => {
    list.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [active]);

  // A click anywhere else closes it.
  useEffect(() => {
    const onDown = (event: MouseEvent) => {
      if (list.current && !list.current.contains(event.target as Node)) onClose();
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [onClose]);

  const coords = editor.view.coordsAtPos(Math.min(at, editor.state.doc.content.size));
  const { ref, style } = useFloatingStyle(coords, [flat.length, search]);
  const setRefs = (element: HTMLDivElement | null) => {
    list.current = element;
    ref.current = element;
  };

  const single = search.trim() !== '';
  let index = -1;
  return (
    <div
      ref={setRefs}
      className={`oa-menu oa-slash${single ? ' is-single' : ''}`}
      style={style}
      role="listbox"
      aria-label="Blocks"
    >
      <div className="oa-slash-search">
        <span aria-hidden="true">⌕</span>
        {showSearch ? (
          <input autoFocus value={own} onChange={(event) => setOwn(event.target.value)} placeholder="Type to filter blocks" aria-label="Filter blocks" />
        ) : (
          <span className={query ? 'oa-slash-query' : 'oa-slash-placeholder'}>{query || 'Type to filter blocks'}</span>
        )}
      </div>
      {flat.length === 0 ? (
        <p className="oa-menu-empty">No block called “{search}”</p>
      ) : (
        <div className="oa-slash-columns">
          {columns.map((sections, column) => (
            <div key={column} className="oa-slash-column">
              {sections.map((section) => (
                <div key={section.group}>
                  {!single && <p className="oa-menu-label">{section.group}</p>}
                  {section.commands.map((command) => {
                    index += 1;
                    const mine = index;
                    return (
                      <button
                        key={`${section.group}-${command.id}`}
                        type="button"
                        role="option"
                        aria-selected={mine === active}
                        className="oa-menu-item"
                        onMouseEnter={() => setActive(mine)}
                        onMouseDown={(event) => event.preventDefault()}
                        onClick={() => onRun(command)}
                      >
                        <span className="oa-menu-icon" aria-hidden="true">
                          <BlockIcon id={command.id} />
                        </span>
                        <span className="oa-menu-name">{command.label}</span>
                        {single && <span className="oa-menu-hint">{command.hint}</span>}
                        {command.shortcut && <kbd className="oa-menu-key">{command.shortcut}</kbd>}
                      </button>
                    );
                  })}
                </div>
              ))}
            </div>
          ))}
        </div>
      )}
      <div className="oa-slash-foot">
        <span>
          <kbd>↑↓</kbd> navigate <kbd>↵</kbd> insert <kbd>esc</kbd> close
        </span>
        <span>Type “/table” to jump</span>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Prompts
// ---------------------------------------------------------------------------

export type PromptKind =
  | { kind: 'url'; block: 'embed' | 'bookmark'; prompt: string }
  | { kind: 'doc'; block: 'docLink' | 'artifactEmbed' }
  | { kind: 'mention' }
  | { kind: 'subPage' };

export function InsertPrompt({
  editor,
  at,
  need,
  currentId,
  onInsert,
  onSubPage,
  onClose,
}: {
  editor: Editor;
  at: number;
  need: PromptKind;
  /** The doc being edited, so it is not offered as a link to itself. */
  currentId: string;
  onInsert: (content: object | object[]) => void;
  onSubPage: (title: string) => void;
  onClose: () => void;
}) {
  const [value, setValue] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [active, setActive] = useState(0);
  const root = useRef<HTMLDivElement | null>(null);
  const coords = editor.view.coordsAtPos(Math.min(at, editor.state.doc.content.size));
  const { ref, style } = useFloatingStyle(coords, [hits.length, error]);

  useEffect(() => {
    const onDown = (event: MouseEvent) => {
      if (root.current && !root.current.contains(event.target as Node)) onClose();
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [onClose]);

  // Docs to point at, as you type.
  useEffect(() => {
    if (need.kind !== 'doc') return;
    let live = true;
    const timer = window.setTimeout(() => {
      void endpoints
        .search(value.trim() || ' ')
        .then(({ results }) => {
          if (!live) return;
          const wanted = results.filter(
            (hit) => hit.id !== currentId && (need.block === 'docLink' ? true : !viewOf(hit.type).live || viewOf(hit.type).embeddable === true),
          );
          setHits(wanted);
          setActive(0);
        })
        .catch(() => live && setHits([]));
    }, 120);
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [value, need, currentId]);

  const pickDoc = (hit: SearchHit) =>
    onInsert(
      need.kind === 'doc' && need.block === 'artifactEmbed'
        ? { type: 'artifactEmbed', attrs: { id: hit.id, slug: hit.slug, height: 420 } }
        : [{ type: 'docLink', attrs: { id: hit.id, title: hit.title } }],
    );

  const submit = () => {
    const text = value.trim();
    if (need.kind === 'url') {
      let url: URL;
      try {
        url = new URL(/^https?:\/\//i.test(text) ? text : `https://${text}`);
      } catch {
        setError('That isn’t a link.');
        return;
      }
      if (need.block === 'embed' && !embedFor(url.href)) {
        // Not a provider we frame: keep it as a bookmark rather than refuse.
        onInsert({ type: 'bookmark', attrs: { url: url.href } });
        return;
      }
      onInsert({ type: need.block, attrs: { url: url.href } });
    } else if (need.kind === 'mention') {
      const match = /^(?:(.+?)\s*<)?([^\s<>@]+@[^\s<>@]+\.[^\s<>@]+)>?$/.exec(text);
      if (!match) {
        setError('Type their email address.');
        return;
      }
      const email = match[2]!.toLowerCase();
      const name = match[1]?.trim() || email.split('@')[0]!;
      onInsert([{ type: 'mention', attrs: { name, email } }, { type: 'text', text: ' ' }]);
    } else if (need.kind === 'subPage') {
      onSubPage(text);
    } else if (hits[active]) {
      pickDoc(hits[active]);
    }
  };

  const placeholder =
    need.kind === 'url'
      ? need.prompt
      : need.kind === 'mention'
        ? 'Their email, or Name <email>'
        : need.kind === 'subPage'
          ? 'Sub-page title'
          : need.block === 'docLink'
            ? 'Search for a doc to link'
            : 'Search for an artifact to embed';

  return (
    <div
      ref={(element) => {
        root.current = element;
        ref.current = element;
      }}
      className="oa-menu oa-prompt"
      style={style}
      role="dialog"
      aria-label={placeholder}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <input
          autoFocus
          value={value}
          placeholder={placeholder}
          aria-label={placeholder}
          onChange={(event) => {
            setValue(event.target.value);
            setError(null);
          }}
          onKeyDown={(event) => {
            if (event.key === 'Escape') onClose();
            if (need.kind === 'doc' && event.key === 'ArrowDown') {
              event.preventDefault();
              setActive((i) => Math.min(i + 1, hits.length - 1));
            }
            if (need.kind === 'doc' && event.key === 'ArrowUp') {
              event.preventDefault();
              setActive((i) => Math.max(i - 1, 0));
            }
          }}
        />
        {need.kind !== 'doc' && (
          <button type="submit" className="oa-prompt-go">
            {need.kind === 'subPage' ? 'Create' : 'Insert'}
          </button>
        )}
      </form>
      {error && <p className="oa-prompt-error">{error}</p>}
      {need.kind === 'doc' && (
        <div className="oa-prompt-hits">
          {hits.length === 0 && <p className="oa-menu-empty">Nothing found{value ? ` for “${value}”` : ''}.</p>}
          {hits.map((hit, index) => (
            <button
              key={hit.id}
              type="button"
              className="oa-menu-item"
              aria-selected={index === active}
              onMouseEnter={() => setActive(index)}
              onClick={() => pickDoc(hit)}
            >
              <span className="oa-menu-icon" aria-hidden="true">
                {hit.icon ?? viewOf(hit.type).icon}
              </span>
              <span className="oa-menu-name">{hit.title}</span>
              <span className="oa-menu-key">{viewOf(hit.type).label}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
