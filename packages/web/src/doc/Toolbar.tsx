/**
 * The dark toolbar over a selection, and the bar over a table being edited.
 */

import { useEffect, useRef, useState } from 'react';
import type { Editor } from '@tiptap/react';
import { BubbleMenu } from '@tiptap/react/menus';
import { HIGHLIGHT_COLORS, TEXT_COLORS } from '@open-artifact/doc';
import { turnBlockInto } from './BlockHandle';
import { BlockIcon } from './icons';
import {
  appendTableColumn,
  appendTableRow,
  moveTableColumn,
  moveTableRow,
  tableContext,
  type TableContext,
} from './table-ops';

export interface SelectionRange {
  from: number;
  to: number;
  text: string;
}

const TURN = [
  ['text', 'Text'],
  ['h1', 'Heading 1'],
  ['h2', 'Heading 2'],
  ['h3', 'Heading 3'],
  ['bullets', 'Bulleted list'],
  ['numbers', 'Numbered list'],
  ['tasks', 'To-do list'],
  ['quote', 'Quote'],
  ['callout', 'Callout'],
  ['code', 'Code'],
] as const;

function blockLabel(editor: Editor): string {
  if (editor.isActive('heading', { level: 1 })) return 'Heading 1';
  if (editor.isActive('heading', { level: 2 })) return 'Heading 2';
  if (editor.isActive('heading', { level: 3 })) return 'Heading 3';
  if (editor.isActive('taskList')) return 'To-do';
  if (editor.isActive('bulletList')) return 'Bullets';
  if (editor.isActive('orderedList')) return 'Numbers';
  if (editor.isActive('callout')) return 'Callout';
  if (editor.isActive('blockquote')) return 'Quote';
  return 'Text';
}

export function SelectionToolbar({
  editor,
  linkRequest,
  onAskAI,
  onComment,
  onSuggest,
}: {
  editor: Editor;
  /** Bumped by ⌘K, to open the link field. */
  linkRequest: number;
  onAskAI?: (range: SelectionRange) => void;
  onComment?: (range: SelectionRange) => void;
  onSuggest?: (range: SelectionRange) => void;
}) {
  const [linking, setLinking] = useState(false);
  const [href, setHref] = useState('');
  const [open, setOpen] = useState<'turn' | 'colour' | null>(null);

  useEffect(() => {
    if (linkRequest === 0 || editor.state.selection.empty) return;
    setHref((editor.getAttributes('link').href as string | undefined) ?? '');
    setLinking(true);
  }, [linkRequest, editor]);

  const range = (): SelectionRange => {
    const { from, to } = editor.state.selection;
    return { from, to, text: editor.state.doc.textBetween(from, to, '\n') };
  };

  const mark = (name: string, label: string, glyph: string, toggle: () => void, className = '') => (
    <button
      type="button"
      className={`oa-tool${editor.isActive(name) ? ' is-on' : ''}${className}`}
      aria-label={label}
      aria-pressed={editor.isActive(name)}
      title={label}
      onMouseDown={(event) => event.preventDefault()}
      onClick={toggle}
    >
      {glyph}
    </button>
  );

  return (
    <BubbleMenu
      editor={editor}
      className="oa-toolbar"
      shouldShow={({ editor: current, state }) =>
        current.isEditable &&
        !state.selection.empty &&
        !current.isActive('codeBlock') &&
        !current.isActive('image') &&
        // A whole block picked by its handle is not a text selection.
        !('node' in state.selection)
      }
      options={{ onHide: () => (setLinking(false), setOpen(null)) }}
    >
      {linking ? (
        <form
          className="oa-toolbar-link"
          onSubmit={(event) => {
            event.preventDefault();
            const value = href.trim();
            if (value) editor.chain().focus().extendMarkRange('link').setLink({ href: /^[a-z]+:|^\/|^#/i.test(value) ? value : `https://${value}` }).run();
            else editor.chain().focus().unsetLink().run();
            setLinking(false);
          }}
        >
          <input
            autoFocus
            value={href}
            onChange={(event) => setHref(event.target.value)}
            placeholder="Paste a link, or a doc’s address"
            aria-label="Link address"
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                setLinking(false);
                editor.commands.focus();
              }
            }}
          />
        </form>
      ) : (
        <>
          {onAskAI && (
            <>
              <button type="button" className="oa-tool oa-tool-ai" onMouseDown={(e) => e.preventDefault()} onClick={() => onAskAI(range())}>
                ✦ Ask AI
              </button>
              <span className="oa-toolbar-sep" aria-hidden="true" />
            </>
          )}
          <span className="oa-tool-wrap">
            <button
              type="button"
              className="oa-tool oa-tool-text"
              aria-haspopup="menu"
              aria-expanded={open === 'turn'}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => setOpen(open === 'turn' ? null : 'turn')}
            >
              {blockLabel(editor)} <span aria-hidden="true">▾</span>
            </button>
            {open === 'turn' && (
              <div className="oa-menu oa-tool-menu" role="menu">
                {TURN.map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    role="menuitem"
                    className="oa-menu-row"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => {
                      const pos = editor.state.selection.$from.before(1);
                      turnBlockInto(editor, pos, id);
                      setOpen(null);
                    }}
                  >
                    {label}
                  </button>
                ))}
              </div>
            )}
          </span>
          <span className="oa-toolbar-sep" aria-hidden="true" />
          {mark('bold', 'Bold (⌘B)', 'B', () => editor.chain().focus().toggleBold().run(), ' oa-tool-b')}
          {mark('italic', 'Italic (⌘I)', 'I', () => editor.chain().focus().toggleItalic().run(), ' oa-tool-i')}
          {mark('underline', 'Underline (⌘U)', 'U', () => editor.chain().focus().toggleUnderline().run(), ' oa-tool-u')}
          {mark('strike', 'Strikethrough', 'S', () => editor.chain().focus().toggleStrike().run(), ' oa-tool-s')}
          {mark('code', 'Inline code', '</>', () => editor.chain().focus().toggleCode().run())}
          {mark('link', 'Link (⌘K)', '🔗', () => {
            setHref((editor.getAttributes('link').href as string | undefined) ?? '');
            setLinking(true);
          })}
          <span className="oa-tool-wrap">
            <button
              type="button"
              className="oa-tool"
              aria-label="Colour"
              title="Colour and highlight"
              aria-expanded={open === 'colour'}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => setOpen(open === 'colour' ? null : 'colour')}
            >
              A<span className="oa-tool-underbar" aria-hidden="true" />
            </button>
            {open === 'colour' && (
              <div className="oa-menu oa-tool-menu oa-colour-menu" role="menu">
                <p className="oa-menu-label">Text</p>
                <div className="oa-swatches">
                  <button type="button" className="oa-swatch" aria-label="Default text" onMouseDown={(e) => e.preventDefault()} onClick={() => editor.chain().focus().unsetMark('textColor').run()}>
                    A
                  </button>
                  {TEXT_COLORS.map((color) => (
                    <button
                      key={color}
                      type="button"
                      className="oa-swatch"
                      data-text-color={color}
                      aria-label={`${color} text`}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => editor.chain().focus().setMark('textColor', { color }).run()}
                    >
                      A
                    </button>
                  ))}
                </div>
                <p className="oa-menu-label">Highlight</p>
                <div className="oa-swatches">
                  <button type="button" className="oa-swatch" aria-label="No highlight" onMouseDown={(e) => e.preventDefault()} onClick={() => editor.chain().focus().unsetHighlight().run()}>
                    ∅
                  </button>
                  {HIGHLIGHT_COLORS.map((color) => (
                    <button
                      key={color}
                      type="button"
                      className="oa-swatch oa-swatch-bg"
                      data-color={color}
                      aria-label={`${color} highlight`}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => editor.chain().focus().setHighlight({ color }).run()}
                    />
                  ))}
                </div>
              </div>
            )}
          </span>
          {(onComment || onSuggest) && <span className="oa-toolbar-sep" aria-hidden="true" />}
          {onComment && (
            <button type="button" className="oa-tool oa-tool-text" onMouseDown={(e) => e.preventDefault()} onClick={() => onComment(range())}>
              💬 Comment
            </button>
          )}
          {onSuggest && (
            <button type="button" className="oa-tool" aria-label="Suggest an edit" title="Suggest an edit" onMouseDown={(e) => e.preventDefault()} onClick={() => onSuggest(range())}>
              ✎
            </button>
          )}
        </>
      )}
    </BubbleMenu>
  );
}

// ---------------------------------------------------------------------------
// Table controls
// ---------------------------------------------------------------------------

interface TableRect {
  left: number;
  top: number;
  width: number;
  height: number;
  right: number;
  bottom: number;
}

export function TableControls({ editor }: { editor: Editor }) {
  const [rect, setRect] = useState<TableRect | null>(null);
  const [ctx, setCtx] = useState<TableContext | null>(null);
  const [openMenu, setOpenMenu] = useState<'row' | 'col' | null>(null);
  const barRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const update = () => {
      if (!editor.isEditable || !editor.isActive('table')) {
        setRect(null);
        setCtx(null);
        setOpenMenu(null);
        return;
      }
      const nextCtx = tableContext(editor);
      if (!nextCtx) {
        setRect(null);
        setCtx(null);
        return;
      }
      const { node } = editor.view.domAtPos(editor.state.selection.from);
      const element = (node instanceof HTMLElement ? node : node.parentElement)?.closest('table');
      if (!element) {
        setRect(null);
        setCtx(null);
        return;
      }
      const r = element.getBoundingClientRect();
      setRect({
        left: r.left,
        top: r.top,
        width: r.width,
        height: r.height,
        right: r.right,
        bottom: r.bottom,
      });
      setCtx(nextCtx);
    };
    update();
    editor.on('selectionUpdate', update);
    editor.on('update', update);
    window.addEventListener('scroll', update, true);
    window.addEventListener('resize', update);
    return () => {
      editor.off('selectionUpdate', update);
      editor.off('update', update);
      window.removeEventListener('scroll', update, true);
      window.removeEventListener('resize', update);
    };
  }, [editor]);

  useEffect(() => {
    if (!openMenu) return;
    const onDown = (event: MouseEvent) => {
      if (barRef.current && !barRef.current.contains(event.target as Node)) setOpenMenu(null);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpenMenu(null);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [openMenu]);

  if (!rect || !ctx) return null;

  const chain = () => editor.chain().focus();
  const runAndClose = (fn: () => boolean) => () => {
    setOpenMenu(null);
    fn();
  };

  const maxLeft = typeof window !== 'undefined' ? Math.max(12, window.innerWidth - 420) : rect.left;
  const barLeft = Math.min(Math.max(12, rect.left), maxLeft);
  const barTop = Math.max(56, rect.top - 42);

  return (
    <>
      <div
        ref={barRef}
        className="oa-table-bar"
        style={{ left: barLeft, top: barTop }}
        role="toolbar"
        aria-label="Table controls"
      >
        <button
          type="button"
          className="oa-table-btn"
          title="Add row below"
          aria-label="Add row below"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => chain().addRowAfter().run()}
        >
          + Row
        </button>
        <button
          type="button"
          className="oa-table-btn"
          title="Add column to the right"
          aria-label="Add column to the right"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => chain().addColumnAfter().run()}
        >
          + Col
        </button>

        <span className="oa-table-sep" aria-hidden="true" />

        <button
          type="button"
          className="oa-table-btn is-icon"
          title="Move row up"
          aria-label="Move row up"
          disabled={!ctx.canMoveRowUp}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => moveTableRow(editor, -1)}
        >
          ↑
        </button>
        <button
          type="button"
          className="oa-table-btn is-icon"
          title="Move row down"
          aria-label="Move row down"
          disabled={!ctx.canMoveRowDown}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => moveTableRow(editor, 1)}
        >
          ↓
        </button>
        <button
          type="button"
          className="oa-table-btn is-icon"
          title="Move column left"
          aria-label="Move column left"
          disabled={!ctx.canMoveColLeft}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => moveTableColumn(editor, -1)}
        >
          ←
        </button>
        <button
          type="button"
          className="oa-table-btn is-icon"
          title="Move column right"
          aria-label="Move column right"
          disabled={!ctx.canMoveColRight}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => moveTableColumn(editor, 1)}
        >
          →
        </button>

        <span className="oa-table-sep" aria-hidden="true" />

        <div className="oa-table-menu-wrap">
          <button
            type="button"
            className={`oa-table-btn${openMenu === 'row' ? ' is-open' : ''}`}
            aria-haspopup="menu"
            aria-expanded={openMenu === 'row'}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setOpenMenu((m) => (m === 'row' ? null : 'row'))}
          >
            Row <span className="oa-table-caret" aria-hidden="true">▾</span>
          </button>
          {openMenu === 'row' && (
            <div className="oa-table-menu" role="menu">
              <button type="button" role="menuitem" onMouseDown={(e) => e.preventDefault()} onClick={runAndClose(() => chain().addRowBefore().run())}>
                Insert row above
              </button>
              <button type="button" role="menuitem" onMouseDown={(e) => e.preventDefault()} onClick={runAndClose(() => chain().addRowAfter().run())}>
                Insert row below
              </button>
              <div className="oa-table-menu-sep" />
              <button type="button" role="menuitem" disabled={!ctx.canMoveRowUp} onMouseDown={(e) => e.preventDefault()} onClick={runAndClose(() => moveTableRow(editor, -1))}>
                Move row up
              </button>
              <button type="button" role="menuitem" disabled={!ctx.canMoveRowDown} onMouseDown={(e) => e.preventDefault()} onClick={runAndClose(() => moveTableRow(editor, 1))}>
                Move row down
              </button>
              <div className="oa-table-menu-sep" />
              <button type="button" role="menuitem" onMouseDown={(e) => e.preventDefault()} onClick={runAndClose(() => chain().toggleHeaderRow().run())}>
                <span>Header row</span>
                {ctx.hasHeaderRow && <span className="oa-table-check">✓</span>}
              </button>
              <button
                type="button"
                role="menuitem"
                className="is-danger"
                disabled={!ctx.canDeleteRow}
                onMouseDown={(e) => e.preventDefault()}
                onClick={runAndClose(() => chain().deleteRow().run())}
              >
                Delete row
              </button>
            </div>
          )}
        </div>

        <div className="oa-table-menu-wrap">
          <button
            type="button"
            className={`oa-table-btn${openMenu === 'col' ? ' is-open' : ''}`}
            aria-haspopup="menu"
            aria-expanded={openMenu === 'col'}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setOpenMenu((m) => (m === 'col' ? null : 'col'))}
          >
            Col <span className="oa-table-caret" aria-hidden="true">▾</span>
          </button>
          {openMenu === 'col' && (
            <div className="oa-table-menu" role="menu">
              <button type="button" role="menuitem" onMouseDown={(e) => e.preventDefault()} onClick={runAndClose(() => chain().addColumnBefore().run())}>
                Insert column left
              </button>
              <button type="button" role="menuitem" onMouseDown={(e) => e.preventDefault()} onClick={runAndClose(() => chain().addColumnAfter().run())}>
                Insert column right
              </button>
              <div className="oa-table-menu-sep" />
              <button type="button" role="menuitem" disabled={!ctx.canMoveColLeft} onMouseDown={(e) => e.preventDefault()} onClick={runAndClose(() => moveTableColumn(editor, -1))}>
                Move column left
              </button>
              <button type="button" role="menuitem" disabled={!ctx.canMoveColRight} onMouseDown={(e) => e.preventDefault()} onClick={runAndClose(() => moveTableColumn(editor, 1))}>
                Move column right
              </button>
              <div className="oa-table-menu-sep" />
              <button type="button" role="menuitem" onMouseDown={(e) => e.preventDefault()} onClick={runAndClose(() => chain().toggleHeaderColumn().run())}>
                <span>Header column</span>
                {ctx.hasHeaderCol && <span className="oa-table-check">✓</span>}
              </button>
              <button
                type="button"
                role="menuitem"
                className="is-danger"
                disabled={!ctx.canDeleteCol}
                onMouseDown={(e) => e.preventDefault()}
                onClick={runAndClose(() => chain().deleteColumn().run())}
              >
                Delete column
              </button>
            </div>
          )}
        </div>

        <span className="oa-table-sep" aria-hidden="true" />

        <button
          type="button"
          className="oa-table-btn is-icon is-danger"
          title="Delete table"
          aria-label="Delete table"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => chain().deleteTable().run()}
        >
          <BlockIcon id="trash" />
        </button>
      </div>

      {/* Bottom edge: 1-click append row */}
      <button
        type="button"
        className="oa-table-edge-row"
        style={{ left: rect.left, top: rect.bottom + 4, width: rect.width }}
        title="Add row"
        aria-label="Add row to bottom of table"
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => appendTableRow(editor)}
      >
        + Add row
      </button>

      {/* Right edge: 1-click append column */}
      <button
        type="button"
        className="oa-table-edge-col"
        style={{ left: rect.right + 4, top: rect.top, height: rect.height }}
        title="Add column"
        aria-label="Add column to right of table"
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => appendTableColumn(editor)}
      >
        +
      </button>
    </>
  );
}
