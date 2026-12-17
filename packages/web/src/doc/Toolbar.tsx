/**
 * The dark toolbar over a selection, and the bar over a table being edited.
 */

import { useEffect, useState } from 'react';
import type { Editor } from '@tiptap/react';
import { BubbleMenu } from '@tiptap/react/menus';
import { HIGHLIGHT_COLORS, TEXT_COLORS } from '@open-artifact/doc';
import { turnBlockInto } from './BlockHandle';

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

export function TableControls({ editor }: { editor: Editor }) {
  const [box, setBox] = useState<{ left: number; top: number } | null>(null);

  useEffect(() => {
    const update = () => {
      if (!editor.isEditable || !editor.isActive('table')) return setBox(null);
      const { node } = editor.view.domAtPos(editor.state.selection.from);
      const element = (node instanceof HTMLElement ? node : node.parentElement)?.closest('table');
      if (!element) return setBox(null);
      const rect = element.getBoundingClientRect();
      setBox({ left: rect.left, top: rect.top - 40 });
    };
    update();
    editor.on('selectionUpdate', update);
    editor.on('update', update);
    window.addEventListener('scroll', update, true);
    return () => {
      editor.off('selectionUpdate', update);
      editor.off('update', update);
      window.removeEventListener('scroll', update, true);
    };
  }, [editor]);

  if (!box) return null;
  const button = (label: string, glyph: string, run: () => boolean) => (
    <button type="button" className="oa-tool oa-tool-text" title={label} aria-label={label} onMouseDown={(e) => e.preventDefault()} onClick={run}>
      {glyph}
    </button>
  );
  const chain = () => editor.chain().focus();
  return (
    <div className="oa-toolbar oa-table-bar" style={{ left: box.left, top: Math.max(56, box.top) }} role="toolbar" aria-label="Table">
      {button('Add a row above', '↑ Row', () => chain().addRowBefore().run())}
      {button('Add a row below', '↓ Row', () => chain().addRowAfter().run())}
      {button('Add a column to the left', '← Col', () => chain().addColumnBefore().run())}
      {button('Add a column to the right', '→ Col', () => chain().addColumnAfter().run())}
      <span className="oa-toolbar-sep" aria-hidden="true" />
      {button('Delete this row', '− Row', () => chain().deleteRow().run())}
      {button('Delete this column', '− Col', () => chain().deleteColumn().run())}
      <span className="oa-toolbar-sep" aria-hidden="true" />
      {button('Header row on or off', 'Header row', () => chain().toggleHeaderRow().run())}
      {button('Header column on or off', 'Header col', () => chain().toggleHeaderColumn().run())}
      <span className="oa-toolbar-sep" aria-hidden="true" />
      {button('Delete the table', '🗑', () => chain().deleteTable().run())}
    </div>
  );
}
