/**
 * The "+ ⋮⋮" beside each block: "+" adds a block below, the grip drags the
 * block, and a click on the grip opens what can be done to it.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import type { Editor } from '@tiptap/react';
import type { Node as PmNode } from '@tiptap/pm/model';
import { DragHandle } from '@tiptap/extension-drag-handle-react';
import { CALLOUT_COLORS, HIGHLIGHT_COLORS, TEXT_COLORS } from '@open-artifact/doc';
import { BlockIcon } from './icons';

export interface BlockTarget {
  blockId: string | null;
  from: number;
  to: number;
  text: string;
}

type Turn = 'text' | 'h1' | 'h2' | 'h3' | 'bullets' | 'numbers' | 'tasks' | 'toggle' | 'quote' | 'callout' | 'code';

const TURN_INTO: { id: Turn; label: string; icon: string }[] = [
  { id: 'text', label: 'Text', icon: 'Aa' },
  { id: 'h1', label: 'Heading 1', icon: 'H1' },
  { id: 'h2', label: 'Heading 2', icon: 'H2' },
  { id: 'h3', label: 'Heading 3', icon: 'H3' },
  { id: 'bullets', label: 'Bulleted list', icon: '•' },
  { id: 'numbers', label: 'Numbered list', icon: '1.' },
  { id: 'tasks', label: 'To-do list', icon: '☑' },
  { id: 'toggle', label: 'Toggle list', icon: '▸' },
  { id: 'quote', label: 'Quote', icon: '❝' },
  { id: 'callout', label: 'Callout', icon: '💡' },
  { id: 'code', label: 'Code', icon: '</>' },
];

/** Which "turn into" a block already is, for the tick. */
function currentTurn(node: PmNode): Turn | null {
  switch (node.type.name) {
    case 'paragraph':
      return 'text';
    case 'heading':
      return `h${Number(node.attrs.level)}` as Turn;
    case 'bulletList':
      return 'bullets';
    case 'orderedList':
      return 'numbers';
    case 'taskList':
      return 'tasks';
    case 'toggle':
      return 'toggle';
    case 'blockquote':
      return 'quote';
    case 'callout':
      return 'callout';
    case 'codeBlock':
      return 'code';
    default:
      return null;
  }
}

/** Turns the block at `pos` into another kind, keeping its words. */
export function turnBlockInto(editor: Editor, pos: number, target: Turn): void {
  const node = editor.state.doc.nodeAt(pos);
  if (!node) return;
  const end = pos + node.nodeSize;
  const wrappers = ['callout', 'toggle', 'blockquote'];

  // Out of a wrapper first, so every target starts from plain blocks.
  if (wrappers.includes(node.type.name)) {
    const inner: object[] = [];
    if (node.type.name === 'toggle' && node.attrs.title) inner.push({ type: 'paragraph', content: [{ type: 'text', text: String(node.attrs.title) }] });
    node.forEach((child) => inner.push(child.toJSON() as object));
    editor.chain().focus().insertContentAt({ from: pos, to: end }, inner).run();
    if (target === 'text') return;
    const first = editor.state.doc.nodeAt(pos);
    if (first) turnBlockInto(editor, pos, target);
    return;
  }

  const chain = editor.chain().focus().setTextSelection({ from: pos + 1, to: Math.max(pos + 1, end - 1) });
  switch (target) {
    case 'text':
      if (node.type.name === 'bulletList') chain.toggleBulletList();
      else if (node.type.name === 'orderedList') chain.toggleOrderedList();
      else if (node.type.name === 'taskList') chain.toggleTaskList();
      else chain.setParagraph();
      break;
    case 'h1':
    case 'h2':
    case 'h3':
      chain.setHeading({ level: Number(target[1]) as 1 | 2 | 3 });
      break;
    case 'bullets':
      chain.toggleBulletList();
      break;
    case 'numbers':
      chain.toggleOrderedList();
      break;
    case 'tasks':
      chain.toggleTaskList();
      break;
    case 'code':
      chain.setCodeBlock();
      break;
    case 'quote':
    case 'callout':
    case 'toggle': {
      const json = node.toJSON() as { attrs?: Record<string, unknown> };
      if (json.attrs) delete json.attrs.blockId;
      const replacement =
        target === 'quote'
          ? { type: 'blockquote', content: [json] }
          : target === 'callout'
            ? { type: 'callout', attrs: { emoji: '💡', color: 'blue' }, content: [json] }
            : { type: 'toggle', attrs: { title: node.isTextblock ? node.textContent : '' }, content: node.isTextblock ? [{ type: 'paragraph' }] : [json] };
      editor.chain().focus().insertContentAt({ from: pos, to: end }, replacement).run();
      return;
    }
  }
  chain.run();
}

/** Holds the handle on its block while the menu is open. */
function lockHandle(editor: Editor, locked: boolean) {
  if (!editor.isDestroyed) editor.view.dispatch(editor.state.tr.setMeta('lockDragHandle', locked));
}

export function BlockHandle({
  editor,
  onAddBelow,
  onCommentBlock,
  onAskAI,
}: {
  editor: Editor;
  /** "+" was clicked: open the block menu below this block. */
  onAddBelow: (pos: number) => void;
  onCommentBlock?: (target: BlockTarget) => void;
  onAskAI?: (target: BlockTarget) => void;
}) {
  const [current, setCurrent] = useState<{ node: PmNode; pos: number } | null>(null);
  const [menu, setMenu] = useState<{ left: number; top: number } | null>(null);
  const [sub, setSub] = useState<'turn' | 'colour' | null>(null);
  const [copied, setCopied] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const grip = useRef<HTMLButtonElement>(null);

  const close = useCallback(() => {
    setMenu(null);
    setSub(null);
    lockHandle(editor, false);
  }, [editor]);

  useEffect(() => {
    if (!menu) return;
    const onDown = (event: MouseEvent) => {
      if (menuRef.current?.contains(event.target as Node) || grip.current?.contains(event.target as Node)) return;
      close();
    };
    const onKey = (event: KeyboardEvent) => event.key === 'Escape' && close();
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [menu, close]);

  const target = (): BlockTarget | null => {
    if (!current) return null;
    const node = editor.state.doc.nodeAt(current.pos);
    if (!node) return null;
    return {
      blockId: (node.attrs.blockId as string | null) ?? null,
      from: current.pos,
      to: current.pos + node.nodeSize,
      text: node.textContent,
    };
  };

  const act = (run: () => void) => () => {
    run();
    close();
  };

  const node = current ? editor.state.doc.nodeAt(current.pos) : null;
  const turned = node ? currentTurn(node) : null;
  const label = node ? (TURN_INTO.find((t) => t.id === turned)?.label ?? node.type.name) : '';

  const setColour = (kind: 'text' | 'background', color: string | null) => {
    if (!current || !node) return;
    if (node.type.name === 'callout' && kind === 'background') {
      // updateAttributes works on the selection, so select this callout first.
      editor.chain().focus().setNodeSelection(current.pos).updateAttributes('callout', { color: color ?? 'gray' }).run();
      return;
    }
    const chain = editor.chain().focus().setTextSelection({ from: current.pos + 1, to: current.pos + node.nodeSize - 1 });
    if (kind === 'text') (color ? chain.setMark('textColor', { color }) : chain.unsetMark('textColor')).run();
    else (color ? chain.setMark('highlight', { color }) : chain.unsetMark('highlight')).run();
  };

  return (
    <>
      <DragHandle
        editor={editor}
        className="oa-handle"
        onNodeChange={({ node: hovered, pos }) => {
          if (!menu) setCurrent(hovered ? { node: hovered, pos } : null);
        }}
      >
        <button
          type="button"
          className="oa-handle-btn"
          aria-label="Add a block below"
          title="Add a block below"
          onClick={() => current && onAddBelow(current.pos)}
        >
          +
        </button>
        <button
          ref={grip}
          type="button"
          className="oa-handle-btn oa-handle-grip"
          aria-label="Drag to move, or click for options"
          title="Drag to move · Click for options"
          onClick={(event) => {
            if (menu) return close();
            const rect = event.currentTarget.getBoundingClientRect();
            lockHandle(editor, true);
            setMenu({ left: rect.left, top: rect.bottom + 6 });
          }}
        >
          ⋮⋮
        </button>
      </DragHandle>

      {menu && node && current && (
        <div ref={menuRef} className="oa-menu oa-block-menu" style={{ left: menu.left, top: Math.min(menu.top, window.innerHeight - 420) }} role="menu">
          <p className="oa-menu-label">{label}</p>
          <button type="button" role="menuitem" className="oa-menu-row" aria-expanded={sub === 'turn'} onMouseEnter={() => setSub('turn')}>
            <BlockIcon id="turn" /> Turn into <span className="oa-menu-chevron">›</span>
          </button>
          <button type="button" role="menuitem" className="oa-menu-row" aria-expanded={sub === 'colour'} onMouseEnter={() => setSub('colour')}>
            <BlockIcon id="colour" /> Colour <span className="oa-menu-chevron">›</span>
          </button>
          <hr />
          <button
            type="button"
            role="menuitem"
            className="oa-menu-row"
            onMouseEnter={() => setSub(null)}
            onClick={act(() => {
              const json = node.toJSON() as { attrs?: Record<string, unknown> };
              if (json.attrs) delete json.attrs.blockId;
              editor.chain().focus().insertContentAt(current.pos + node.nodeSize, json).run();
            })}
          >
            <BlockIcon id="duplicate" /> Duplicate
          </button>
          {node.attrs.blockId && (
            <button
              type="button"
              role="menuitem"
              className="oa-menu-row"
              onMouseEnter={() => setSub(null)}
              onClick={() => {
                const url = `${window.location.origin}${window.location.pathname}#b-${String(node.attrs.blockId)}`;
                void navigator.clipboard?.writeText(url).then(() => {
                  setCopied(true);
                  window.setTimeout(() => {
                    setCopied(false);
                    close();
                  }, 900);
                });
              }}
            >
              <BlockIcon id="link" /> {copied ? 'Link copied' : 'Copy link to block'}
            </button>
          )}
          {(onCommentBlock || onAskAI) && <hr />}
          {onCommentBlock && (
            <button type="button" role="menuitem" className="oa-menu-row" onMouseEnter={() => setSub(null)} onClick={act(() => target() && onCommentBlock(target()!))}>
              <BlockIcon id="comment" /> Comment
            </button>
          )}
          {onAskAI && (
            <button type="button" role="menuitem" className="oa-menu-row oa-menu-ai" onMouseEnter={() => setSub(null)} onClick={act(() => target() && onAskAI(target()!))}>
              <BlockIcon id="ai" /> Ask AI
            </button>
          )}
          <hr />
          <button
            type="button"
            role="menuitem"
            className="oa-menu-row oa-menu-danger"
            onMouseEnter={() => setSub(null)}
            onClick={act(() => editor.chain().focus().deleteRange({ from: current.pos, to: current.pos + node.nodeSize }).run())}
          >
            <BlockIcon id="trash" /> Delete <kbd className="oa-menu-key">Del</kbd>
          </button>

          {sub === 'turn' && (
            <div className="oa-menu oa-submenu" role="menu">
              <p className="oa-menu-label">Turn into</p>
              {TURN_INTO.map((option) => (
                <button
                  key={option.id}
                  type="button"
                  role="menuitemradio"
                  aria-checked={turned === option.id}
                  className="oa-menu-row"
                  onClick={act(() => turnBlockInto(editor, current.pos, option.id))}
                >
                  <span className="oa-menu-glyph" aria-hidden="true">
                    <BlockIcon id={option.id} />
                  </span>
                  {option.label}
                  {turned === option.id && <span className="oa-menu-check">✓</span>}
                </button>
              ))}
            </div>
          )}
          {sub === 'colour' && (
            <div className="oa-menu oa-submenu" role="menu">
              {node.type.name !== 'callout' && (
                <>
                  <p className="oa-menu-label">Text</p>
                  <div className="oa-swatches">
                    <button type="button" className="oa-swatch" data-text-color="default" aria-label="Default text" onClick={act(() => setColour('text', null))}>
                      A
                    </button>
                    {TEXT_COLORS.map((color) => (
                      <button key={color} type="button" className="oa-swatch" data-text-color={color} aria-label={`${color} text`} onClick={act(() => setColour('text', color))}>
                        A
                      </button>
                    ))}
                  </div>
                </>
              )}
              <p className="oa-menu-label">Background</p>
              <div className="oa-swatches">
                {node.type.name !== 'callout' && (
                  <button type="button" className="oa-swatch" aria-label="No background" onClick={act(() => setColour('background', null))}>
                    ∅
                  </button>
                )}
                {(node.type.name === 'callout' ? CALLOUT_COLORS : HIGHLIGHT_COLORS).map((color) => (
                  <button
                    key={color}
                    type="button"
                    className="oa-swatch oa-swatch-bg"
                    data-color={color}
                    aria-label={`${color} background`}
                    onClick={act(() => setColour('background', color))}
                  />
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </>
  );
}
