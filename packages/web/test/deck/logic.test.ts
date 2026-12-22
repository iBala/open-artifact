import { describe, expect, it } from 'vitest';
import { TextSelection } from '@tiptap/pm/state';
import { emptyDeck, planOps, type Deck, type Element, type LayoutName, LAYOUT_NAMES } from '@open-artifact/deck';
import { align, hitTest, lineBetween, resizeFrame, rotatePoint, centerOf, snapLines, snapMove, turnTowards } from '../../src/deck/geometry';
import { duplicateSlideOp, moveSlideOp, newElementOps, newSlideOp, nextElement, pasteOps, readClip, toggleList } from '../../src/deck/commands';
import { docFromText, setList, stateFor, textFromDoc, toggle } from '../../src/deck/rich-text';

const author = { id: 'u', kind: 'user' as const, name: 'U' };
function run(deck: Deck, ops: unknown[]): Deck {
  const result = planOps(deck, ops, { mode: 'direct', author });
  expect(result.errors).toEqual([]);
  return result.deck;
}
const box = (id: string, x: number, y: number, w = 100, h = 100, rotation?: number) => ({ id, type: 'shape', props: { shape: 'rectangle', text: '' }, frame: { x, y, w, h }, ...(rotation ? { rotation } : {}) }) as Element;

describe('moving and resizing', () => {
  it('snaps a move to the margin and the centre, and leaves far objects alone', () => {
    const lines = snapLines([]);
    expect(snapMove({ x: 115, y: 300, w: 200, h: 90 }, lines, 8)).toMatchObject({ dx: 5, dy: 0, guides: [{ axis: 'x', at: 120 }] });
    expect(snapMove({ x: 300, y: 300, w: 200, h: 90 }, lines, 8).guides).toEqual([]);
  });

  it('resizes from any handle with the opposite side still', () => {
    const start = { x: 100, y: 100, w: 200, h: 100 };
    expect(resizeFrame(start, 'se', { x: 50, y: 20 }).frame).toEqual({ x: 100, y: 100, w: 250, h: 120 });
    expect(resizeFrame(start, 'nw', { x: 50, y: 20 }).frame).toEqual({ x: 150, y: 120, w: 150, h: 80 });
    expect(resizeFrame(start, 'e', { x: 100, y: 99 }, { keep: true }).frame).toMatchObject({ w: 300, h: 150 });
    // Never inside out.
    expect(resizeFrame(start, 'e', { x: -900, y: 0 }).frame).toMatchObject({ x: 100, w: 8 });
  });

  it('keeps the opposite corner of a turned object still on screen', () => {
    const start = { x: 100, y: 100, w: 200, h: 100 };
    const corner = (f: typeof start) => rotatePoint({ x: f.x, y: f.y }, centerOf(f), 30);
    const { frame } = resizeFrame(start, 'se', { x: 60, y: 10 }, { rotation: 30 });
    expect(corner(frame).x).toBeCloseTo(corner(start).x, 0);
    expect(corner(frame).y).toBeCloseTo(corner(start).y, 0);
  });

  it('finds the front-most object, turned ones and thin lines included', () => {
    const line = { id: 'e:line1', type: 'line', props: { flip: false, start: 'none', end: 'none' }, frame: { x: 500, y: 500, w: 100, h: 0 } } as Element;
    const all = [box('e:a', 0, 0), box('e:b', 50, 50), box('e:c', 800, 100, 400, 10, 90), line];
    expect(hitTest(all, { x: 60, y: 60 }, 10)?.id).toBe('e:b');
    expect(hitTest(all, { x: 1000, y: 250 }, 10)?.id).toBe('e:c');
    expect(hitTest(all, { x: 550, y: 506 }, 10)?.id).toBe('e:line1');
    expect(hitTest(all, { x: 1800, y: 1000 }, 10)).toBeNull();
  });

  it('draws a line between any two points, and turns in steps', () => {
    expect(lineBetween({ x: 300, y: 10 }, { x: 100, y: 60 })).toEqual({ frame: { x: 100, y: 10, w: 200, h: 50 }, flip: true, swapped: true });
    expect(turnTowards({ x: 0, y: 0, w: 100, h: 100 }, { x: 200, y: 52 }, false)).toBe(90);
  });

  it('lines objects up and spreads them out', () => {
    const items = [box('e:a', 0, 10), box('e:b', 150, 40), box('e:c', 500, 90)];
    expect(align(items, 'top').map((i) => i.y)).toEqual([10, 10, 10]);
    expect(align(items, 'spread-x').map((i) => i.x)).toEqual([0, 250, 500]);
  });
});

describe('what the buttons do', () => {
  it('adds a slide in every layout whose operations always apply, and replays the same', () => {
    for (const layout of LAYOUT_NAMES as readonly LayoutName[]) {
      const { op, id } = newSlideOp(layout, null);
      const once = run(emptyDeck('T'), [op]);
      expect(once.slides[0]!.id).toBe(id);
      expect(run(emptyDeck('T'), [op]).slides).toEqual(once.slides);
    }
  });

  it('puts a chart in the slot waiting for one, and a picture in the empty picture', () => {
    const { op } = newSlideOp('visual', null);
    let deck = run(emptyDeck('T'), [op]);
    const slot = deck.slides[0]!.elements.find((el) => el.role === 'visual')!;
    const chart = newElementOps(deck.slides[0]!, 'chart');
    deck = run(deck, chart.ops);
    expect(deck.slides[0]!.elements.find((el) => el.id === chart.id)).toMatchObject({ role: 'visual', frame: slot.frame });
    expect(deck.slides[0]!.elements.some((el) => el.id === slot.id)).toBe(false);

    const picture = run(emptyDeck('T'), [newSlideOp('image_right', null).op]).slides[0]!;
    expect(newElementOps(picture, 'image', { src: '/api/assets/abcd' }).id).toBe(picture.elements.find((el) => el.type === 'image')!.id);
  });

  it('pastes beside the original, and copies and moves slides', () => {
    let deck = run(emptyDeck('T'), [newSlideOp('title_content', null).op, newSlideOp('blank', null).op]);
    const slide = deck.slides[1]!;
    const { ops, ids } = pasteOps(slide, [slide.elements[0]!]);
    deck = run(deck, ops);
    const copy = deck.slides[1]!.elements.find((el) => el.id === ids[0])!;
    expect(copy.frame.x).toBe(slide.elements[0]!.frame.x + 40);
    expect(copy.role).toBeUndefined();
    const twin = duplicateSlideOp(deck.slides[1]!);
    deck = run(deck, [twin.op]);
    expect(deck.slides).toHaveLength(3);
    expect(moveSlideOp(deck, deck.slides[0]!.id, 1)).toBeNull();
    const last = deck.slides[2]!.id;
    expect(run(deck, [moveSlideOp(deck, last, 0)]).slides[0]!.id).toBe(last);
    expect(nextElement(slide, null, 1)).toBe(slide.elements.find((el) => el.role === 'title')!.id);
    expect(readClip('hello')).toBeNull();
  });

  it('turns lists on and off without touching the words', () => {
    expect(toggleList('One\nTwo **b**', 'bullet')).toBe('- One\n- Two **b**');
    expect(toggleList('- One\n- Two', 'bullet')).toBe('One\nTwo');
    expect(toggleList('One\nTwo', 'number')).toBe('1. One\n2. Two');
  });
});

describe('typing on a slide', () => {
  it('gives back exactly the text it was given', () => {
    for (const text of ['', 'Plain', '**Bold** and *italic* ~~gone~~ `x`', '- One\n  - Two\n- Three', '1. A\n2. B\n\nAfter', '[site](https://example.com) and [red]{#cc0000} and [brand]{accent}', '<u>under</u>', 'A \\*star\\*']) {
      expect(textFromDoc(docFromText(text)), text).toBe(text);
    }
  });

  it('marks a selection and makes lists', () => {
    let state = stateFor('Hello there', {});
    state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, 1, 6)));
    toggle('bold')(state, (tr) => { state = state.apply(tr); });
    setList('bullet')(state, (tr) => { state = state.apply(tr); });
    expect(textFromDoc(state.doc)).toBe('- **Hello** there');
  });
});
