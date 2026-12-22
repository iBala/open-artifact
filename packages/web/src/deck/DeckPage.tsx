/**
 * A deck for somebody signed in, the page the type registry opens.
 *
 * - An editor edits, or switches to suggesting; a commenter looks and may
 *   suggest. Somebody who can only view gets the reader: the live document
 *   holds notes and suggestions, which are not theirs to receive.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CommentThread } from '@open-artifact/shared';
import { slideTitle, type Deck, type DeckOp, type Element, type ElementType, type LayoutName } from '@open-artifact/deck';
import type { LiveEditorProps } from '../types/registry';
import { endpoints } from '../api';
import { Composer, mentionNoteFor, useMentionCandidates } from '../components/Comments';
import { besideClick, draftInProgress } from '../components/pick';
import { useAiStatus } from '../doc/collab/useAiStatus';
import { withBase } from '../base-path';
import { Canvas, type Editing } from './Canvas';
import { DeckReader } from './DeckReader';
import { Filmstrip } from './Filmstrip';
import { Inspector, LayoutGrid } from './Inspector';
import { Present } from './Present';
import { AskAi, History, Suggestions } from './SidePanels';
import { SlideView, fitWidth, useSize } from './SlideView';
import { Toolbar, Tool } from './Toolbar';
import type { TextControls } from './TextEditor';
import type { Point } from './geometry';
import { CLIP_TYPE, newElementOps, newSlideOp, nextElement, pasteOps, readClip, type Clip } from './commands';
import { deckApi, problemOf } from './api';
import { nameOf } from './names';
import { useDeck, usePeers, type Mode } from './useDeck';
import './deck.css';

type Side = 'settings' | 'suggestions' | 'ai' | 'history';
const NARROW = '(max-width: 860px)';

export default function DeckPage(props: LiveEditorProps) {
  const may = props.artifact.youMay;
  const narrow = useMedia(NARROW);
  const thread = props.threads.find((one) => one.id === props.activeThreadId) ?? null;
  // On a phone a deck is read, presented and commented on, not edited.
  if (narrow || (!may?.edit && !may?.comment)) {
    return <DeckReader artifactId={props.artifact.id} thread={thread} revealCount={props.revealCount} {...(props.canComment ? { comments: { on: props.commenting, isOwner: props.isOwner, onPosted: (id) => { props.onThreadsChanged(); props.onRevealThread(id); } } } : {})} {...(props.onTitle ? { onTitle: props.onTitle } : {})} />;
  }
  return <DeckEditor {...props} canEdit={may.edit} />;
}

function useMedia(query: string): boolean {
  const [matches, setMatches] = useState(() => typeof matchMedia === 'function' && matchMedia(query).matches);
  useEffect(() => {
    if (typeof matchMedia !== 'function') return;
    const list = matchMedia(query);
    const read = () => setMatches(list.matches);
    list.addEventListener('change', read);
    return () => list.removeEventListener('change', read);
  }, [query]);
  return matches;
}

const slideOf = (thread: CommentThread) => (thread.anchor.kind === 'slide' ? thread.anchor : null);
const isTyping = (target: EventTarget | null) => target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName));

function DeckEditor({ artifact, person, onTitle, threads, activeThreadId, revealCount, canComment, commenting, isOwner, onRevealThread, onThreadsChanged, canEdit }: LiveEditorProps & { canEdit: boolean }) {
  const [mode, setMode] = useState<Mode>(canEdit ? 'editing' : 'viewing');
  const store = useDeck(artifact.id, person, mode);
  const { deck, current, live, apply } = store;
  const [slideId, setSlideId] = useState<string | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [editing, setEditing] = useState<Editing>(null);
  const [active, setActive] = useState<Set<string>>(new Set());
  const [side, setSide] = useState<Side>('settings');
  const [version, setVersion] = useState<Deck | null>(null);
  const [presenting, setPresenting] = useState(false);
  /** The comment box: closed, in its corner, or beside what was clicked. */
  const [composing, setComposing] = useState<boolean | { x: number; y: number }>(false);
  const [note, setNote] = useState<string | null>(null);
  const [leaving, setLeaving] = useState<Mode | null>(null);
  const controls = useRef<TextControls | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const file = useRef<HTMLInputElement>(null);
  const picking = useRef<{ for: 'element'; id: string } | { for: 'new' } | { for: 'background' }>({ for: 'new' });
  const ai = useAiStatus();
  const candidates = useMentionCandidates(artifact.id, canComment && composing !== false);
  const writable = mode !== 'viewing';
  const { setProblem } = store;

  const lastIndex = useRef(0);
  const found = deck?.slides.findIndex((slide) => slide.id === slideId) ?? -1;
  // The slide on screen may be deleted by somebody else: stay where it was.
  const index = found >= 0 ? found : Math.min(lastIndex.current, (deck?.slides.length ?? 1) - 1);
  const slide = deck?.slides[index] ?? null;
  useEffect(() => { if (index >= 0) lastIndex.current = index; }, [index]);
  const chosen = useMemo(() => slide?.elements.filter((el) => selected.includes(el.id)) ?? [], [slide, selected]);
  const peers = usePeers(live, person.id, slide?.id ?? null);

  const title = current?.title;
  useEffect(() => { if (title) onTitle?.(title); }, [title, onTitle]);
  useEffect(() => {
    if (!note) return;
    const timer = window.setTimeout(() => setNote(null), 4000);
    return () => window.clearTimeout(timer);
  }, [note]);
  // Leaving the page would lose a draft nobody has seen.
  const drafted = store.drafted;
  useEffect(() => {
    if (!drafted) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [drafted]);

  const choose = useCallback((id: string | null) => {
    setSlideId(id);
    setSelected([]);
    setEditing(null);
    setComposing(false);
  }, []);

  // --- comments ---
  const open = useMemo(() => threads.filter((thread) => thread.status === 'open' && !thread.anchorLost), [threads]);
  const bySlide = useMemo(() => count(open.map((thread) => slideOf(thread)?.slideId)), [open]);
  const byElement = useMemo(() => count(open.map((thread) => slideOf(thread)?.elementId)), [open]);
  const activeThread = threads.find((thread) => thread.id === activeThreadId);
  const anchor = activeThread && !activeThread.anchorLost ? slideOf(activeThread) : null;
  const revealed = useRef(revealCount);
  useEffect(() => {
    if (revealCount === revealed.current) return;
    revealed.current = revealCount;
    if (anchor) choose(anchor.slideId);
  }, [revealCount, anchor, choose]);
  // Threads attach and detach as things are deleted and brought back; the server says which, once it has settled.
  const things = useMemo(() => current?.slides.map((one) => one.id + one.elements.map((el) => el.id).join()).join(';'), [current]);
  const before = useRef(things);
  useEffect(() => {
    if (before.current === things) return;
    const first = before.current === undefined;
    before.current = things;
    if (first || !threads.length) return;
    const timer = window.setTimeout(onThreadsChanged, 2500);
    return () => window.clearTimeout(timer);
  }, [things, threads.length, onThreadsChanged]);

  // --- pictures ---
  const upload = useCallback(async (blob: Blob, name: string): Promise<string | null> => {
    setNote('Adding the picture…');
    try {
      const { src } = await deckApi.image(artifact.id, blob, name);
      setNote(null);
      return src;
    } catch (error) {
      setNote(null);
      setProblem(problemOf(error, 'The picture did not upload. Try again.'));
      return null;
    }
  }, [artifact.id, setProblem]);
  const slideNow = useRef(slide);
  slideNow.current = slide;
  const addPicture = async (blob: Blob, name: string, at?: Point) => {
    const target = slideNow.current;
    if (!target) return;
    const [src, size] = await Promise.all([upload(blob, name), sizeOf(blob)]);
    if (!src) return;
    const fit = Math.min(1, 900 / size.width, 700 / size.height);
    const w = Math.round(size.width * fit);
    const h = Math.round(size.height * fit);
    const waiting = target.elements.some((el) => el.type === 'image' && !el.props.src);
    const middle = at ?? { x: 960, y: 540 };
    const made = newElementOps(target, 'image', { src, alt: '' }, waiting && !at ? undefined : { x: Math.round(middle.x - w / 2), y: Math.round(middle.y - h / 2), w, h });
    if (apply(made.ops)) setSelected([made.id]);
  };
  const pick = (what: typeof picking.current) => {
    picking.current = what;
    file.current?.click();
  };
  const picked = async (blob: File) => {
    const what = picking.current;
    if (what.for === 'new') return addPicture(blob, blob.name);
    const at = slide;
    const src = await upload(blob, blob.name);
    if (!src || !at) return;
    apply([what.for === 'element' ? { op: 'update_element', id: what.id, props: { src } } : { op: 'update_slide', id: at.id, background: { ...at.background, image: src } }]);
  };

  // --- doing things ---
  const addSlide = (layout: LayoutName) => {
    const made = newSlideOp(layout, slide?.id ?? null);
    if (apply([made.op])) choose(made.id);
  };
  const add = (type: ElementType, given?: Record<string, unknown>) => {
    if (!slide) return;
    const made = newElementOps(slide, type, given);
    if (!apply(made.ops)) return;
    setSelected([made.id]);
    if (type === 'text') setEditing({ id: made.id });
  };
  const removeChosen = () => {
    if (chosen.length && apply(chosen.map((el): DeckOp => ({ op: 'delete_element', id: el.id })))) setSelected([]);
  };
  const paste = (elements: Element[]) => {
    if (!slide) return;
    const made = pasteOps(slide, elements);
    if (apply(made.ops)) setSelected(made.ids);
  };

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (presenting || isTyping(event.target)) return;
    const command = event.metaKey || event.ctrlKey;
    const key = event.key.toLowerCase();
    const act = (work: () => void) => {
      event.preventDefault();
      work();
    };
    if (command && key === 'z') return act(event.shiftKey ? store.redo : store.undo);
    if (command && key === 'y') return act(store.redo);
    if (command && event.key === 'Enter') return act(() => setPresenting(true));
    if (command && event.altKey && event.code === 'KeyM') return act(() => canComment && setComposing(true));
    if (!(event.target as HTMLElement).closest('[data-oa-canvas]')) return;
    if (event.key === 'PageDown' || (!chosen.length && (event.key === 'ArrowDown' || event.key === 'ArrowRight'))) return act(() => deck?.slides[index + 1] && choose(deck.slides[index + 1]!.id));
    if (event.key === 'PageUp' || (!chosen.length && (event.key === 'ArrowUp' || event.key === 'ArrowLeft'))) return act(() => deck?.slides[index - 1] && choose(deck.slides[index - 1]!.id));
    if (event.key === 'Tab' && slide) {
      // Tab walks the objects, then leaves the slide.
      const next = nextElement(slide, chosen[0]?.id ?? null, event.shiftKey ? -1 : 1);
      const wrapped = chosen.length > 0 && next === nextElement(slide, null, event.shiftKey ? -1 : 1);
      if (!next || wrapped) return setSelected([]);
      return act(() => setSelected([next]));
    }
    // While commenting, Escape is the way out of that.
    if (event.key === 'Escape') return commenting ? undefined : act(() => setSelected([]));
    if (!writable) return;
    if (command && key === 'a') return act(() => setSelected(slide?.elements.map((el) => el.id) ?? []));
    if (!chosen.length) return;
    if (command && key === 'd') return act(() => paste(chosen));
    if (event.key === 'Backspace' || event.key === 'Delete') return act(removeChosen);
    if (event.key === 'Enter' || event.key === 'F2') {
      const el = chosen[0]!;
      if (chosen.length === 1 && el.type === 'image') return act(() => pick({ for: 'element', id: el.id }));
      if (chosen.length === 1 && ['text', 'shape', 'code', 'table'].includes(el.type)) return act(() => setEditing({ id: el.id, ...(el.type === 'table' ? { cell: [0, 0] as [number, number] } : {}) }));
    }
    if (command && (event.key === ']' || event.key === '[')) return act(() => apply(chosen.map((el): DeckOp => ({ op: 'arrange_element', id: el.id, to: event.key === ']' ? (event.shiftKey ? 'front' : 'forward') : event.shiftKey ? 'back' : 'backward' }))));
    const by = event.shiftKey ? 20 : 2;
    const move = { ArrowLeft: [-by, 0], ArrowRight: [by, 0], ArrowUp: [0, -by], ArrowDown: [0, by] }[event.key];
    if (move) act(() => apply([{ op: 'set_frames', items: chosen.map((el) => ({ id: el.id, x: el.frame.x + move[0]!, y: el.frame.y + move[1]! })) }]));
  };

  const onCopy = (event: React.ClipboardEvent, cut: boolean) => {
    if (isTyping(event.target) || !chosen.length) return;
    event.preventDefault();
    event.clipboardData.setData(CLIP_TYPE, JSON.stringify({ from: artifact.id, elements: chosen } satisfies Clip));
    event.clipboardData.setData('text/plain', chosen.map((el) => ('text' in el.props ? el.props.text : '')).filter(Boolean).join('\n\n'));
    if (cut && writable) removeChosen();
  };
  const onPaste = (event: React.ClipboardEvent) => {
    if (isTyping(event.target) || !writable || !slide) return;
    const clip = readClip(event.clipboardData.getData(CLIP_TYPE));
    const pictures = [...event.clipboardData.files].filter((one) => one.type.startsWith('image/'));
    const words = event.clipboardData.getData('text/plain').trim();
    if (!clip && !pictures.length && !words) return;
    event.preventDefault();
    if (clip) void bringPictures(clip, artifact.id, upload).then(paste, () => setProblem('That could not be pasted.'));
    else if (pictures.length) pictures.forEach((one) => void addPicture(one, one.name || 'picture'));
    else {
      const made = newElementOps(slide, 'text', { text: words.slice(0, 20_000) }, { x: 360, y: 390, w: 1200, h: 300 });
      if (apply(made.ops)) setSelected([made.id]);
    }
  };

  const changeMode = (next: Mode) => {
    if (next === mode) return;
    if (store.drafted) return setLeaving(next);
    setEditing(null);
    setMode(next);
  };
  const send = async (then?: Mode) => {
    if (!(await store.sendDraft())) return;
    setNote(canEdit ? 'Added to the suggestions' : 'Sent to the editors as a suggestion');
    setLeaving(null);
    setMode(then ?? (canEdit ? 'suggesting' : 'viewing'));
  };

  if (live?.status === 'refused') return <p className="oa-deck-gone" role="alert">This deck is no longer shared with you, or it was deleted.</p>;
  if (!deck) return <div className="oa-deck-page" aria-busy="true" aria-label="Loading the deck"><div className="oa-deck-loading" /></div>;

  const suggestions = current?.suggestions ?? [];
  const showSide = side !== 'settings' || writable;
  const suggested = new Set(suggestions.flatMap((one) => one.slides));
  return (
    <div className="oa-deck-page" ref={root} data-oa-deck={artifact.id} data-mode={mode} onKeyDown={onKeyDown} onCopy={(event) => onCopy(event, false)} onCut={(event) => onCopy(event, true)} onPaste={onPaste}>
      <div className="oa-deck-bar">
        <Toolbar
          {...{ deck, slide, chosen, active, controls, apply, writable }}
          typing={editing !== null && chosen.length === 1 && (chosen[0]!.type === 'text' || chosen[0]!.type === 'shape')}
          onAddSlide={addSlide}
          onAdd={add}
          onImage={() => pick({ for: 'new' })}
          onUndo={store.undo}
          onRedo={store.redo}
          canUndo={store.canUndo}
          canRedo={store.canRedo}
          onComment={canComment && slide ? () => setComposing(true) : null}
        />
        <span className="oa-deck-status" role="status">{live && (live.status === 'offline' ? 'Offline. Changes save when you reconnect.' : live.status === 'saving' ? 'Saving…' : '')}</span>
        {peers.length > 0 && (
          <div className="oa-deck-peers" aria-label={`Also here: ${peers.map((peer) => peer.name).join(', ')}`}>
            {peers.slice(0, 4).map((peer) => <button key={peer.id} type="button" style={{ background: peer.color }} title={`${peer.name}: go to their slide`} onClick={() => peer.slide && choose(peer.slide)}>{peer.name.slice(0, 1).toUpperCase()}</button>)}
            {peers.length > 4 && <span>+{peers.length - 4}</span>}
          </div>
        )}
        {suggestions.length > 0 && <button type="button" className="oa-deck-pill" aria-pressed={side === 'suggestions'} onClick={() => setSide(side === 'suggestions' ? 'settings' : 'suggestions')}>{suggestions.length} suggestion{suggestions.length === 1 ? '' : 's'}</button>}
        <div className="oa-deck-choice" role="radiogroup" aria-label="Mode">
          {((canEdit ? ['editing', 'suggesting'] : ['viewing', 'suggesting']) as Mode[]).map((one) => <button key={one} type="button" role="radio" aria-checked={mode === one} onClick={() => changeMode(one)}>{one[0]!.toUpperCase() + one.slice(1)}</button>)}
        </div>
        {ai.available && mode === 'editing' && <Tool label="Ask AI" pressed={side === 'ai'} onClick={() => setSide(side === 'ai' ? 'settings' : 'ai')}><span className="oa-ai-name">✦ Ask AI</span></Tool>}
        <Tool label="History" pressed={side === 'history'} onClick={() => setSide(side === 'history' ? 'settings' : 'history')}>History</Tool>
        <button type="button" className="oa-deck-primary" disabled={!deck.slides.length} onClick={() => setPresenting(true)} title="Present (⌘Enter)">Present</button>
      </div>

      {store.problem && <p className="oa-deck-notice is-problem" role="alert">{store.problem}<button type="button" onClick={() => setProblem(null)}>Dismiss</button></p>}
      {note && <p className="oa-deck-toast" role="status">{note}</p>}
      {(store.drafted > 0 || leaving) && (
        <p className="oa-deck-notice" role="status">
          {store.drafted} change{store.drafted === 1 ? '' : 's'} only you can see
          <button type="button" className="oa-deck-primary" onClick={() => void send(leaving ?? undefined)}>Send as a suggestion</button>
          <button type="button" onClick={() => { store.discardDraft(); if (leaving) setMode(leaving); setLeaving(null); }}>Discard</button>
        </p>
      )}

      <div className="oa-deck-body">
        {deck.slides.length > 0 && !version && (
          <Filmstrip deck={deck} current={slide?.id ?? ''} onChoose={choose} writable={writable} apply={apply} peers={peers} comments={bySlide} suggested={suggested} />
        )}
        <main className="oa-deck-main">
          {version ? (
            <VersionPreview deck={version} />
          ) : slide ? (
            <>
              <Canvas
                deck={deck}
                slide={slide}
                number={index + 1}
                writable={writable}
                selected={selected}
                onSelect={setSelected}
                editing={editing}
                onEditing={setEditing}
                apply={apply}
                controls={controls}
                onActive={setActive}
                onPickImage={(id) => pick({ for: 'element', id })}
                onDropFiles={(files, at) => writable && files.filter((one) => one.type.startsWith('image/')).forEach((one) => void addPicture(one, one.name, at))}
                commented={byElement}
                highlighted={anchor?.slideId === slide.id ? anchor.elementId : null}
                onPick={commenting && canComment ? (id, at) => {
                  if (composing && draftInProgress()) return;
                  setEditing(null);
                  setSelected(id ? [id] : []);
                  setComposing(at);
                } : null}
                onComment={(id) => { const thread = open.find((one) => slideOf(one)?.elementId === id); if (thread) onRevealThread(thread.id); }}
              />
              {composing && (
                <div data-oa-composer="" className={`oa-deck-comment${composing === true ? '' : ' is-beside'}`} style={composing === true ? undefined : besideClick(composing, 300)} role="dialog" aria-label="Comment">
                  <p>{chosen.length === 1 ? `On ${nameOf(chosen[0]!)}` : `On slide ${index + 1}${slideTitle(slide) ? `: ${slideTitle(slide)}` : ''}`}</p>
                  <Composer
                    placeholder={ai.available ? 'Comment, or @AI to ask the AI' : 'Comment'}
                    mentionCandidates={candidates}
                    assistants={ai.available ? ['AI', 'agent'] : ['agent']}
                    isArtifactOwner={isOwner}
                    onCancel={() => setComposing(false)}
                    onSubmit={async (body) => {
                      const thread = await endpoints.startThread(artifact.id, body, { slideId: slide.id, ...(chosen.length === 1 ? { elementId: chosen[0]!.id } : {}) });
                      setNote(mentionNoteFor(thread.mentions));
                      setComposing(false);
                      onThreadsChanged();
                      onRevealThread(thread.id);
                    }}
                  />
                </div>
              )}
              <Notes key={slide.id} value={slide.notes} writable={writable} onChange={(notes) => apply([{ op: 'set_notes', slide: slide.id, notes }])} />
            </>
          ) : (
            <div className="oa-deck-empty">
              <h2>{writable ? 'Start with a slide' : 'There is nothing in this deck yet'}</h2>
              {writable && <LayoutGrid deck={deck} onChoose={addSlide} />}
              {ai.available && mode === 'editing' && <button type="button" className="oa-deck-wide" onClick={() => setSide('ai')}><span className="oa-ai-name">✦ Draft it with AI</span></button>}
            </div>
          )}
        </main>
        {showSide && side === 'settings' && slide && <Inspector deck={deck} slide={slide} chosen={chosen} apply={apply} artifactId={artifact.id} live={mode === 'editing'} onPickImage={(id) => pick({ for: 'element', id })} onPickBackground={() => pick({ for: 'background' })} onProblem={setProblem} />}
        {side === 'suggestions' && current && <Suggestions deck={current} canDecide={mode === 'editing'} apply={apply} onShow={choose} onClose={() => setSide('settings')} />}
        {side === 'ai' && <AskAi artifactId={artifact.id} deck={deck} slide={slide} apply={apply} onClose={() => setSide('settings')} />}
        {side === 'history' && <History artifactId={artifact.id} canEdit={canEdit} onPreview={setVersion} onClose={() => setSide('settings')} />}
      </div>

      <input ref={file} type="file" accept="image/png,image/jpeg,image/gif,image/webp" hidden onChange={(event) => { const one = event.target.files?.[0]; event.target.value = ''; if (one) void picked(one); }} />
      {presenting && <Present deck={deck} from={slide?.id ?? null} onClose={(at) => { setPresenting(false); if (at) choose(at); }} />}
    </div>
  );
}

function VersionPreview({ deck }: { deck: Deck }) {
  const box = useRef<HTMLDivElement>(null);
  const size = useSize(box);
  const width = fitWidth({ width: size.width, height: 4000 });
  return (
    <div className="oa-deck-version oa-scroll" ref={box}>
      {width > 0 && deck.slides.map((slide, i) => <SlideView key={slide.id} deck={deck} slide={slide} width={width} number={i + 1} inert />)}
    </div>
  );
}

function Notes({ value, writable, onChange }: { value: string; writable: boolean; onChange: (notes: string) => void }) {
  const [text, setText] = useState(value);
  const focused = useRef(false);
  const kept = useRef(value);
  const latest = useRef({ text, onChange });
  latest.current = { text, onChange };
  // Somebody else's edit shows, unless it would replace what is being typed.
  useEffect(() => {
    kept.current = value;
    if (!focused.current) setText(value);
  }, [value]);
  const keep = useCallback(() => {
    if (latest.current.text === kept.current) return;
    kept.current = latest.current.text;
    latest.current.onChange(latest.current.text);
  }, []);
  useEffect(() => {
    if (text === kept.current) return;
    const timer = window.setTimeout(keep, 600);
    return () => window.clearTimeout(timer);
  }, [text, keep]);
  useEffect(() => keep, [keep]);
  if (!writable && !value) return null;
  return (
    <textarea
      className="oa-deck-notes oa-scroll"
      aria-label="Speaker notes"
      placeholder="Speaker notes"
      maxLength={20_000}
      readOnly={!writable}
      value={text}
      onFocus={() => (focused.current = true)}
      onBlur={() => { focused.current = false; keep(); }}
      onChange={(event) => setText(event.target.value)}
    />
  );
}

function count(ids: Array<string | null | undefined>): Map<string, number> {
  const map = new Map<string, number>();
  for (const id of ids) if (id) map.set(id, (map.get(id) ?? 0) + 1);
  return map;
}

async function sizeOf(blob: Blob): Promise<{ width: number; height: number }> {
  try {
    const bitmap = await createImageBitmap(blob);
    const size = { width: bitmap.width, height: bitmap.height };
    bitmap.close();
    return size;
  } catch {
    return { width: 800, height: 450 };
  }
}

/** Pictures copied from another deck are stored in this one too: its readers may not see the other. */
async function bringPictures(clip: Clip, here: string, upload: (blob: Blob, name: string) => Promise<string | null>): Promise<Element[]> {
  if (clip.from === here) return clip.elements;
  return Promise.all(
    clip.elements.map(async (el) => {
      if (el.type !== 'image' || !el.props.src) return el;
      const response = await fetch(withBase(el.props.src), { credentials: 'same-origin' });
      const src = response.ok ? await upload(await response.blob(), 'picture') : null;
      return { ...el, props: { ...el.props, src } };
    }),
  );
}
