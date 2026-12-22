/** Typing in a text box or shape, in place, looking as it will on the slide. */

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type MutableRefObject } from 'react';
import { EditorView } from '@tiptap/pm/view';
import type { EditorState } from '@tiptap/pm/state';
import { FONTS, colorOf, fitText, lookOf, paletteOf, textBoxOf, type Deck, type ElementOf, type Slide } from '@open-artifact/deck';
import { activeMarks, parasOf, setColor, setLink, setList, stateFor, textFromDoc, toggle, type MarkName } from './rich-text';

export interface TextControls {
  toggle: (name: MarkName) => void;
  list: (kind: 'bullet' | 'number') => void;
  link: (href: string | null) => void;
  color: (color: string | null) => void;
  hasSelection: () => boolean;
}

export function TextEditor({ deck, slide, element, controls, onActive, onDone }: {
  deck: Deck;
  slide: Slide;
  element: ElementOf<'text'> | ElementOf<'shape'>;
  controls: MutableRefObject<TextControls | null>;
  onActive: (active: Set<string>) => void;
  /** `text` is null when nothing was changed. */
  onDone: (text: string | null) => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<EditorState | null>(null);
  const done = useRef(onDone);
  done.current = onDone;
  const active = useRef(onActive);
  active.current = onActive;

  useEffect(() => {
    const node = host.current;
    if (!node) return;
    const start = element.props.text;
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      const text = textFromDoc(view.state.doc);
      done.current(text === textFromDoc(stateFor(start, {}).doc) ? null : text);
    };
    const view: EditorView = new EditorView(node, {
      state: stateFor(start, { Escape: () => (finish(), true), 'Mod-Enter': () => (finish(), true) }),
      attributes: { 'aria-label': 'Slide text', role: 'textbox', 'aria-multiline': 'true', class: 'oa-deck-typing' },
      dispatchTransaction: (tr) => {
        const next = view.state.apply(tr);
        view.updateState(next);
        setState(next);
        active.current(activeMarks(next));
      },
      handleDOMEvents: {
        blur: (_, event) => {
          const to = (event as FocusEvent).relatedTarget as Element | null;
          // The toolbar's own fields (a link's address) work on this text.
          if (!to?.closest('[data-oa-text-tools]')) finish();
          return false;
        },
      },
    });
    const run = (command: Parameters<typeof stateFor>[1][string]) => {
      command(view.state, view.dispatch, view);
      view.focus();
    };
    controls.current = {
      toggle: (name) => run(toggle(name)),
      list: (kind) => run(setList(kind)),
      link: (href) => run(setLink(href)),
      color: (color) => run(setColor(color)),
      hasSelection: () => !view.state.selection.empty,
    };
    setState(view.state);
    active.current(activeMarks(view.state));
    view.focus();
    document.getSelection()?.selectAllChildren(view.dom);
    return () => {
      finish();
      controls.current = null;
      view.destroy();
    };
    // One editor per object; its text is only read at the start.
  }, [element.id]);

  const palette = useMemo(() => paletteOf(deck, slide), [deck, slide]);
  const look = lookOf(deck, slide, element, palette);
  const box = textBoxOf(element, look);
  const paras = useMemo(() => (state ? parasOf(state.doc) : []), [state]);
  const { size } = fitText(paras, box, { size: look.size, lineHeight: look.lineHeight, font: look.font, bold: look.bold, shrink: look.shrink });

  // Colours by name are only known here.
  useLayoutEffect(() => {
    host.current?.querySelectorAll<HTMLElement>('[data-color]').forEach((span) => (span.style.color = colorOf(span.dataset.color, palette, palette.text)));
  });

  const { x, y, w, h } = element.frame;
  return (
    <div style={{ position: 'absolute', left: x, top: y, width: w, height: h, transform: element.rotation ? `rotate(${element.rotation}deg)` : undefined }} onPointerDown={(event) => event.stopPropagation()} onDoubleClick={(event) => event.stopPropagation()}>
      {element.type === 'text' && <div style={{ position: 'absolute', inset: 0, background: look.fill ?? undefined, borderRadius: look.radius, boxShadow: look.stroke && look.strokeWidth ? `inset 0 0 0 ${look.strokeWidth}px ${look.stroke}` : undefined }} />}
      <div
        className="oa-deck-textbox"
        style={{
          left: box.x, top: box.y, width: box.w, minHeight: box.h,
          justifyContent: look.valign === 'middle' ? 'center' : look.valign === 'bottom' ? 'flex-end' : 'flex-start',
          fontFamily: FONTS[look.font].css, fontSize: size, lineHeight: look.lineHeight, fontWeight: look.weight, fontStyle: look.italic ? 'italic' : undefined,
          color: look.color, textAlign: look.align, ['--mark' as string]: palette.accent, ['--mono' as string]: FONTS.mono.css, ['--code' as string]: palette.surface,
        }}
        ref={host}
      />
    </div>
  );
}
