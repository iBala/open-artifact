/** The one row above the slide: add things, then format what is chosen. */

import { useRef, useState, type ReactNode } from 'react';
import { SHAPES, renderSlide, type Deck, type DeckOp, type Element, type ElementType, type LayoutName, type Slide } from '@open-artifact/deck';
import { Popover } from '../components/folders/Menu';
import { Icon } from './icons';
import { LayoutGrid } from './Inspector';
import type { TextControls } from './TextEditor';
import type { MarkName } from './rich-text';
import { toggleList } from './commands';

const MARKS: Array<[MarkName, string, string, string]> = [['bold', 'B', 'Bold', '⌘B'], ['italic', 'I', 'Italic', '⌘I'], ['underline', 'U', 'Underline', '⌘U'], ['strike', 'S', 'Strikethrough', '⌘⇧X'], ['code', '<>', 'Code', '⌘E']];

export function Tool({ icon, label, onClick, disabled, pressed, children }: { icon?: string; label: string; onClick: () => void; disabled?: boolean; pressed?: boolean; children?: ReactNode }) {
  return (
    <button type="button" className="oa-deck-tool" title={label} aria-label={label} aria-pressed={pressed} disabled={disabled} onMouseDown={(event) => event.preventDefault()} onClick={onClick}>
      {icon && <Icon name={icon} />}
      {children}
    </button>
  );
}

function Drop({ icon, label, width, children, text }: { icon: string; label: string; width: number; text?: string; children: (close: () => void) => ReactNode }) {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLSpanElement>(null);
  return (
    <span ref={anchor}>
      <Tool icon={icon} label={label} pressed={open} onClick={() => setOpen((on) => !on)}>{text}</Tool>
      <Popover anchor={anchor.current} open={open} onClose={() => setOpen(false)} label={label} side="below" width={width}>
        {children(() => setOpen(false))}
      </Popover>
    </span>
  );
}

export function Toolbar({ deck, slide, chosen, typing, active, controls, apply, onAddSlide, onAdd, onImage, onUndo, onRedo, canUndo, canRedo, writable, onComment }: {
  deck: Deck;
  slide: Slide | null;
  chosen: Element[];
  typing: boolean;
  active: Set<string>;
  controls: { current: TextControls | null };
  apply: (ops: DeckOp[]) => boolean;
  onAddSlide: (layout: LayoutName) => void;
  onAdd: (type: ElementType, props?: Record<string, unknown>) => void;
  onImage: () => void;
  onUndo: () => void;
  onRedo: () => void;
  canUndo: boolean;
  canRedo: boolean;
  writable: boolean;
  onComment: (() => void) | null;
}) {
  const words = chosen.filter((el): el is Element & { type: 'text' | 'shape' } => el.type === 'text' || el.type === 'shape');
  const formatting = typing || words.length > 0;
  const mark = (name: MarkName) => {
    if (typing) return controls.current?.toggle(name);
    // On a whole box: weight and slant are its style; the rest wraps its words.
    apply(words.map((el): DeckOp => {
      if (name === 'bold') return { op: 'update_element', id: el.id, style: { weight: el.style?.weight === 'bold' || (!el.style?.weight && el.role === 'title') ? 'regular' : 'bold' } };
      if (name === 'italic') return { op: 'update_element', id: el.id, style: { italic: el.style?.italic ? null : true } };
      return { op: 'set_text', id: el.id, text: wrapLines(el.props.text, name) };
    }));
  };
  const list = (kind: 'bullet' | 'number') => (typing ? controls.current?.list(kind) : apply(words.map((el): DeckOp => ({ op: 'set_text', id: el.id, text: toggleList(el.props.text, kind) }))));
  const pressed = (name: MarkName) => (typing ? active.has(name) : words.length > 0 && words.every((el) => (name === 'bold' ? el.style?.weight === 'bold' : name === 'italic' ? el.style?.italic === true : false)));

  return (
    <div className="oa-deck-tools" role="toolbar" aria-label="Deck tools" data-oa-text-tools="">
      {writable && (
        <>
          <Drop icon="plus" label="Add a slide" text="Slide" width={356}>
            {(close) => <LayoutGrid deck={deck} onChoose={(layout) => { close(); onAddSlide(layout); }} />}
          </Drop>
          <Tool icon="undo" label="Undo" disabled={!canUndo} onClick={onUndo} />
          <Tool icon="redo" label="Redo" disabled={!canRedo} onClick={onRedo} />
          <i />
          <Tool icon="text" label="Text box" disabled={!slide} onClick={() => onAdd('text')} />
          <Drop icon="shape" label="Shape" width={196}>
            {(close) => (
              <div className="oa-deck-shapes">
                {SHAPES.map((shape) => <button key={shape} type="button" title={shape} aria-label={shape} disabled={!slide} onClick={() => { close(); onAdd('shape', { shape }); }} dangerouslySetInnerHTML={{ __html: shapeIcon(shape) }} />)}
              </div>
            )}
          </Drop>
          <Tool icon="line" label="Line" disabled={!slide} onClick={() => onAdd('line')} />
          <Tool icon="image" label="Picture" disabled={!slide} onClick={onImage} />
          <Tool icon="table" label="Table" disabled={!slide} onClick={() => onAdd('table')} />
          <Tool icon="chart" label="Chart" disabled={!slide} onClick={() => onAdd('chart')} />
          <Tool icon="stat" label="Big number" disabled={!slide} onClick={() => onAdd('stat')} />
          <Tool icon="code" label="Code" disabled={!slide} onClick={() => onAdd('code')} />
          {formatting && (
            <>
              <i />
              {MARKS.map(([name, glyph, label, key]) => <Tool key={name} label={`${label} (${key})`} pressed={pressed(name)} onClick={() => mark(name)}><span className={`is-${name}`}>{glyph}</span></Tool>)}
              <Tool icon="bullet" label="Bullets" pressed={typing && active.has('bullet')} onClick={() => list('bullet')} />
              <Tool icon="number" label="Numbers" pressed={typing && active.has('number')} onClick={() => list('number')} />
              {typing && <LinkTool controls={controls} active={active.has('link')} />}
            </>
          )}
        </>
      )}
      {onComment && (
        <>
          {writable && <i />}
          <Tool icon="comment" label={chosen.length === 1 ? 'Comment on this object' : 'Comment on this slide'} onClick={onComment}>{writable ? null : 'Comment'}</Tool>
        </>
      )}
    </div>
  );
}

function LinkTool({ controls, active }: { controls: { current: TextControls | null }; active: boolean }) {
  const [address, setAddress] = useState<string | null>(null);
  if (address === null) {
    return <Tool icon="link" label={active ? 'Remove link' : 'Link'} pressed={active} onClick={() => (active ? controls.current?.link(null) : controls.current?.hasSelection() && setAddress('https://'))} />;
  }
  const whole = /^(https?:\/\/|mailto:|tel:)\S+$/i.test(address);
  return (
    <form className="oa-deck-link" onSubmit={(event) => { event.preventDefault(); if (whole) { controls.current?.link(address); setAddress(null); } }}>
      <input autoFocus value={address} onChange={(event) => setAddress(event.target.value.trim())} aria-label="Link address" onKeyDown={(event) => { if (event.key === 'Escape') { event.stopPropagation(); setAddress(null); } }} />
      <button type="submit" disabled={!whole}>Link</button>
    </form>
  );
}

const WRAP: Record<string, [string, string]> = { underline: ['<u>', '</u>'], strike: ['~~', '~~'], code: ['`', '`'] };
/** Puts a mark round every line's words, or takes it off when they all have it. */
export function wrapLines(text: string, name: string): string {
  const [open, close] = WRAP[name]!;
  const lines = text.split('\n').map((line) => /^(\s*(?:[-+*•]|\d{1,3}[.)])\s+)?(.*)$/.exec(line)!.slice(1) as [string | undefined, string]);
  const all = lines.every(([, words]) => !words || (words.startsWith(open) && words.endsWith(close) && words.length > open.length + close.length));
  return lines.map(([lead = '', words]) => lead + (!words ? '' : all ? words.slice(open.length, -close.length) : open + words + close)).join('\n');
}

const shapeIcon = (shape: string): string =>
  renderSlide({ theme: { preset: 'studio', colors: { accent: '#8a94a3', background: '#ffffff' } }, settings: { slide_numbers: false, footer: '', transition: 'none' } }, { id: 's:icon', layout: 'blank', notes: '', elements: [{ id: 'e:icon', type: 'shape', frame: { x: 0, y: 0, w: 30, h: 26 }, props: { shape: shape as never, text: '' } }] }).match(/<svg[\s\S]*?<\/svg>/)?.[0].replace('position:absolute;inset:0;', '') ?? '';
