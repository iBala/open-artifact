/**
 * The deck being edited: the live document, the changes made here, and undo.
 *
 * An editor's changes are applied to this browser's copy at once and travel
 * over the live connection. Somebody suggesting works on a private draft
 * instead, and sends it whole.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as Y from 'yjs';
import { YKEYS, applyOps, planOps, yDocToDeck, type Deck, type DeckOp, type OpAuthor, type Slide } from '@open-artifact/deck';
import { caretColorFor, useLiveDoc, type LiveDoc } from '../doc/live';
import { deckApi, problemOf } from './api';

const LOCAL = { source: 'deck-editor' };
export type Mode = 'viewing' | 'editing' | 'suggesting';

/** Keeps the objects of slides that did not change, so only changed slides are drawn again. */
export function shareSlides(before: Deck | null, next: Deck): Deck {
  if (!before) return next;
  const old = new Map(before.slides.map((slide) => [slide.id, slide]));
  const same = <T,>(a: T, b: T): T => (JSON.stringify(a) === JSON.stringify(b) ? a : b);
  return {
    ...next,
    theme: same(before.theme, next.theme),
    settings: same(before.settings, next.settings),
    slides: next.slides.map((slide) => { const was = old.get(slide.id); return was ? same<Slide>(was, slide) : slide; }),
  };
}

interface Draft { base: Deck; batches: DeckOp[][]; deck: Deck }

export interface DeckStore {
  live: LiveDoc | null;
  /** What is on screen: the live deck, or the draft while suggesting. */
  deck: Deck | null;
  /** The live deck, whatever is being drafted. */
  current: Deck | null;
  /** Makes a change; false when it could not be made (and `problem` says why). */
  apply: (ops: DeckOp[]) => boolean;
  undo: () => void;
  redo: () => void;
  canUndo: boolean;
  canRedo: boolean;
  drafted: number;
  sendDraft: () => Promise<boolean>;
  discardDraft: () => void;
  problem: string | null;
  setProblem: (problem: string | null) => void;
}

export function useDeck(artifactId: string, person: { id: string; name: string }, mode: Mode): DeckStore {
  const live = useLiveDoc(artifactId);
  const ydoc = live?.ydoc ?? null;
  const [current, setCurrent] = useState<Deck | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [undone, setUndone] = useState<DeckOp[][]>([]);
  const [problem, setProblem] = useState<string | null>(null);
  const [history, setHistory] = useState({ undo: false, redo: false });
  const manager = useRef<Y.UndoManager | null>(null);
  const lastKind = useRef('');
  const author: OpAuthor = useMemo(() => ({ id: person.id, kind: 'user', name: person.name }), [person.id, person.name]);

  const synced = live?.synced ?? false;
  useEffect(() => {
    setCurrent(null);
    setDraft(null);
    setUndone([]);
    if (!ydoc || !synced) return;
    let frame = 0;
    const read = () => {
      frame = 0;
      setCurrent((before) => shareSlides(before, yDocToDeck(ydoc)));
    };
    const later = (_: Uint8Array, origin: unknown) => {
      // A change made here shows in the same frame; others' are gathered up.
      if (origin === LOCAL || origin === manager.current) {
        cancelAnimationFrame(frame);
        read();
      } else if (!frame) frame = requestAnimationFrame(read);
    };
    const undoing = new Y.UndoManager(Object.values(YKEYS).map((key) => ydoc.getMap(key)), { trackedOrigins: new Set([LOCAL]), captureTimeout: 350 });
    manager.current = undoing;
    const said = () => setHistory({ undo: undoing.canUndo(), redo: undoing.canRedo() });
    for (const event of ['stack-item-added', 'stack-item-popped', 'stack-cleared'] as const) undoing.on(event, said);
    said();
    ydoc.on('update', later);
    read();
    return () => {
      cancelAnimationFrame(frame);
      ydoc.off('update', later);
      undoing.destroy();
      manager.current = null;
    };
  }, [ydoc, synced]);

  const awareness = live?.provider.awareness ?? null;
  useEffect(() => {
    awareness?.setLocalStateField('user', { id: person.id, name: person.name, color: caretColorFor(person.id) });
  }, [awareness, person.id, person.name]);

  const suggesting = mode === 'suggesting';
  const state = useRef({ current, draft, mode, undone });
  state.current = { current, draft, mode, undone };

  const apply = useCallback(
    (ops: DeckOp[]): boolean => {
      const { current: deck, draft: open, mode: now } = state.current;
      if (!ydoc || !deck || !ops.length || now === 'viewing') return false;
      const options = { mode: 'direct' as const, author };
      // One undo per action. A run of the same one (nudging, dragging a colour) is one action.
      const kind = JSON.stringify(ops.map((op) => [op.op, 'id' in op ? op.id : 'slide' in op ? op.slide : 'items' in op ? op.items.map((item) => item.id) : '']));
      if (kind !== lastKind.current) manager.current?.stopCapturing();
      lastKind.current = kind;
      const result = now === 'suggesting' ? planOps(open?.deck ?? deck, ops, options) : applyOps(ydoc, ops, options, LOCAL);
      if (!result.ok) {
        setProblem(result.errors[0]?.message ?? 'That change could not be made.');
        return false;
      }
      setProblem(null);
      if (now === 'suggesting') {
        const next = { base: open?.base ?? deck, batches: [...(open?.batches ?? []), ops], deck: shareSlides(open?.deck ?? deck, result.deck) };
        state.current.draft = next;
        setDraft(next);
        setUndone([]);
      }
      return true;
    },
    [ydoc, author],
  );

  const replay = (base: Deck, batches: DeckOp[][]): Draft | null => {
    if (!batches.length) return null;
    let deck = base;
    for (const ops of batches) deck = planOps(deck, ops, { mode: 'direct', author }).deck;
    return { base, batches, deck };
  };
  const undo = () => {
    if (!suggesting) return void manager.current?.undo();
    if (!draft) return;
    setUndone([...undone, draft.batches.at(-1)!]);
    setDraft(replay(draft.base, draft.batches.slice(0, -1)));
  };
  const redo = () => {
    if (!suggesting) return void manager.current?.redo();
    const last = undone.at(-1);
    if (!last || !current) return;
    setUndone(undone.slice(0, -1));
    setDraft(replay(draft?.base ?? current, [...(draft?.batches ?? []), last]));
  };

  const discardDraft = () => {
    setDraft(null);
    setUndone([]);
  };
  const sendDraft = async () => {
    if (!draft) return false;
    try {
      await deckApi.suggest(artifactId, draft.batches.flat());
      discardDraft();
      setProblem(null);
      return true;
    } catch (error) {
      setProblem(problemOf(error, 'Your suggestion did not reach the server. Check your connection and try again.'));
      return false;
    }
  };

  return {
    live,
    current,
    deck: suggesting && draft ? draft.deck : current,
    apply,
    undo,
    redo,
    canUndo: suggesting ? draft !== null : history.undo,
    canRedo: suggesting ? undone.length > 0 : history.redo,
    drafted: draft?.batches.length ?? 0,
    sendDraft,
    discardDraft,
    problem,
    setProblem,
  };
}

export interface Peer { id: string; name: string; color: string; slide: string | null }

/** Who else has the deck open, and which slide they are on. */
export function usePeers(live: LiveDoc | null, selfId: string, slide: string | null): Peer[] {
  const awareness = live?.provider.awareness ?? null;
  const [peers, setPeers] = useState<Peer[]>([]);
  useEffect(() => {
    awareness?.setLocalStateField('slide', slide);
  }, [awareness, slide]);
  useEffect(() => {
    if (!awareness) return;
    const read = () => {
      const seen = new Map<string, Peer>();
      awareness.getStates().forEach((value, key) => {
        const user = value.user as Partial<Peer> | undefined;
        if (key === awareness.clientID || !user?.name || !user.id || user.id === selfId) return;
        seen.set(user.id, { id: user.id, name: user.name, color: user.color ?? '#5E6A7D', slide: typeof value.slide === 'string' ? value.slide : null });
      });
      setPeers([...seen.values()]);
    };
    read();
    awareness.on('change', read);
    return () => awareness.off('change', read);
  }, [awareness, selfId]);
  return peers;
}
