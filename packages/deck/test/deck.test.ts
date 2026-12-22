import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import {
  DECK_GUIDE,
  LAYOUTS,
  PRESETS,
  applyOps,
  checkDeck,
  checkLiveUpdate,
  contrast,
  deckFromMarkdown,
  deckFromSnapshot,
  deckRevision,
  deckSnapshot,
  deckToMarkdown,
  deckToYDoc,
  emptyDeck,
  fitText,
  formatValue,
  parseText,
  planOps,
  previewSuggestion,
  ranksFor,
  readDeck,
  readYDoc,
  renderSlide,
  textOf,
  ticks,
  viewerDeck,
  yDocToDeck,
  type ApplyOptions,
  type Deck,
  type LayoutName,
} from '../src/index.js';

const ada = { id: 'usr_ada', kind: 'user' as const, name: 'Ada' };
const direct: ApplyOptions = { mode: 'direct', author: ada };

function deckWith(...ops: unknown[]): Deck {
  const result = planOps(emptyDeck('Test'), ops, direct);
  if (!result.ok) throw new Error(result.errors.map((e) => e.message).join('\n'));
  return result.deck;
}
const run = (deck: Deck, ...ops: unknown[]) => planOps(deck, ops, direct);
const two = () =>
  deckWith(
    { op: 'add_slide', id: 's:one', layout: 'title', content: { title: 'Hello', subtitle: 'World' } },
    { op: 'add_slide', id: 's:two', layout: 'title_content', content: { title: 'Points', body: { type: 'text', id: 'e:body', props: { text: '- a\n- b' } } }, notes: 'secret note' },
  );

describe('text', () => {
  it('reads marks, lists, links and colours', () => {
    const [p, bullet, nested, num] = parseText('**Bold** *it* ~~no~~ `x*y` <u>u</u> [a](https://a.co) [red]{accent}\n- one\n  - two\n3. three');
    expect(p!.runs.find((r) => r.bold)?.text).toBe('Bold');
    expect(p!.runs.find((r) => r.code)?.text).toBe('x*y');
    expect(p!.runs.find((r) => r.href)?.href).toBe('https://a.co');
    expect(p!.runs.find((r) => r.color)?.color).toBe('accent');
    expect([bullet!.kind, nested!.level, num!.number]).toEqual(['bullet', 1, 3]);
  });
  it('drops unsafe links but keeps their words', () => {
    expect(parseText('[x](javascript:alert(1))')[0]!.runs).toEqual([{ text: 'x' }]);
  });
  it.each(['**a** b *c* ***d***', '- x\n  - y **z**\n1. n', 'a \\* b \\[c\\]', '<u>**mix**</u> [link](https://x.co/a) [c]{#ff0000}', '\\- not a list', '3 * 4 * 5 = 60', '2 < 3 and `code`'])('survives a round trip: %s', (source) => {
    const once = parseText(source);
    expect(parseText(textOf(once))).toEqual(once);
  });
  it('leaves stray marks as they are', () => {
    expect(parseText('3 * 4 ** 2')[0]!.runs).toEqual([{ text: '3 * 4 ** 2' }]);
  });
});

describe('fitting', () => {
  const options = { size: 60, lineHeight: 1.2, font: 'sans' as const, shrink: true };
  it('keeps short text at its size and shrinks long text', () => {
    expect(fitText(parseText('Short'), { w: 1000, h: 200 }, options).size).toBe(60);
    const long = fitText(parseText('Long words here '.repeat(20)), { w: 1000, h: 200 }, options);
    expect(long.size).toBeLessThan(60);
    expect(long.height).toBeLessThanOrEqual(201);
  });
  it('says when it cannot fit', () => {
    expect(fitText(parseText('word '.repeat(2000)), { w: 400, h: 100 }, options).overflow).toBe(true);
  });
});

describe('operations', () => {
  it('fills slots, and gives every slide and element an id', () => {
    const deck = two();
    expect(deck.slides.map((s) => s.elements.map((e) => e.role))).toEqual([['title', 'subtitle'], ['title', 'body']]);
    expect(deck.slides[1]!.elements[1]!.frame).toEqual(LAYOUTS.title_content.slots[1]!.frame);
  });
  it('is all or nothing', () => {
    const deck = two();
    const result = run(deck, { op: 'rename', title: 'New' }, { op: 'delete_slide', id: 's:tow' });
    expect(result.ok).toBe(false);
    expect(result.errors[0]!.message).toContain('did you mean "s:two"');
    expect(result.deck.title).toBe('Test');
  });
  it.each([
    [{ op: 'add_slde' }, 'did you mean "add_slide"'],
    [{ op: 'add_slide', layout: 'title', content: { body: 'x' } }, 'its slots are "kicker", "title", "subtitle"'],
    [{ op: 'add_element', slide: 's:one', element: { type: 'text', text: 'x' } }, 'put it in props'],
    [{ op: 'add_element', slide: 's:one', element: { type: 'grph' } }, 'is not an element type'],
    [{ op: 'add_element', slide: 's:one', element: { type: 'image', props: { src: 'https://x.co/a.png' } } }, 'add_deck_image'],
    [{ op: 'add_slide', layout: 'title_content', content: { body: { type: 'chart', props: { kind: 'bar', categories: ['a'], series: [{ name: 's', values: [1] }] } } } }, 'takes text, not a chart'],
    [{ op: 'update_element', id: 'e:body', style: { colour: 'red' } }, 'colour'],
    [{ op: 'update_element', id: 'e:body', style: { color: 'red' } }, 'theme colour'],
    [{ op: 'replace_text', find: 'zzz', replace: 'y' }, 'not on any slide'],
    [{ op: 'add_element', slide: 's:two', element: { type: 'text', role: 'body', props: { text: 'x' } } }, 'already has a body'],
  ])('explains a mistake: %j', (op, text) => {
    const result = run(two(), op);
    expect(result.ok).toBe(false);
    expect(result.errors.map((e) => e.message).join('\n')).toContain(text);
  });
  it('merges props and style, and null clears', () => {
    const styled = run(two(), { op: 'update_element', id: 'e:body', style: { size: 40, color: 'accent' } }).deck;
    const cleared = run(styled, { op: 'update_element', id: 'e:body', style: { size: null } }).deck;
    expect(cleared.slides[1]!.elements[1]!.style).toEqual({ color: 'accent' });
  });
  it('never loses content when the layout changes', () => {
    const everything = ['title', 'body', 'body_2', 'body_3'];
    for (const layout of Object.keys(LAYOUTS) as LayoutName[]) {
      const deck = deckWith({ op: 'add_slide', id: 's:x', layout: 'three_column', content: Object.fromEntries(everything.map((r) => [r, `text ${r}`])) });
      const changed = run(deck, { op: 'change_layout', id: 's:x', layout, placeholders: true }).deck.slides[0]!;
      const words = changed.elements.map((e) => (e.props as { text?: string }).text).filter(Boolean).sort();
      expect(words).toEqual(everything.map((r) => `text ${r}`).sort());
      const back = run({ ...deck, slides: [changed] }, { op: 'change_layout', id: 's:x', layout: 'three_column' }).deck.slides[0]!;
      expect(back.elements.filter((e) => (e.props as { text?: string }).text)).toHaveLength(4);
    }
  });
  it('moves, duplicates and restacks', () => {
    let deck = run(two(), { op: 'move_slide', id: 's:two', after: null }, { op: 'duplicate_slide', id: 's:two', new_id: 's:copy' }).deck;
    expect(deck.slides.map((s) => s.id)).toEqual(['s:two', 's:copy', 's:one']);
    expect(deck.slides[1]!.elements.map((e) => e.id)).not.toContain('e:body');
    deck = run(deck, { op: 'arrange_element', id: 'e:body', to: 'back' }).deck;
    expect(deck.slides[0]!.elements[0]!.id).toBe('e:body');
  });
  it('refuses a stale revision and honours a dry run', () => {
    const deck = two();
    expect(planOps(deck, [{ op: 'rename', title: 'x' }], { ...direct, base_revision: 'old' }).errors[0]!.rule).toBe('stale_revision');
    const ydoc = deckToYDoc(deck);
    expect(applyOps(ydoc, [{ op: 'rename', title: 'x' }], { ...direct, dry_run: true }).ok).toBe(true);
    expect(yDocToDeck(ydoc).title).toBe('Test');
  });
  it('keeps the logo when the preset changes, and drops the old colours', () => {
    const logo = '/api/assets/ast_logo1';
    const deck = run(two(), { op: 'set_theme', theme: { colors: { accent: '#ff0000' }, logo } }).deck;
    expect(run(deck, { op: 'set_theme', theme: { preset: 'plum' } }).deck.theme).toEqual({ preset: 'plum', logo });
  });
});

describe('suggestions', () => {
  it('holds a batch, previews it, and accepting makes exactly that', () => {
    const suggested = planOps(two(), [{ op: 'add_slide', after: 's:one', layout: 'quote', content: { quote: 'Hi' } }, { op: 'set_text', id: 'e:body', text: 'new' }], { mode: 'suggest', author: ada });
    expect(suggested.deck.slides).toHaveLength(2);
    const id = suggested.suggestion_id!;
    const preview = previewSuggestion(suggested.deck, id)!;
    const accepted = run(suggested.deck, { op: 'accept_suggestion', id }).deck;
    expect(accepted).toEqual(preview);
    expect(accepted.slides).toHaveLength(3);
    expect(accepted.suggestions).toEqual([]);
    expect(run(suggested.deck, { op: 'reject_suggestion', id }).deck).toEqual(two2(suggested.deck));
  });
  it('says so when it no longer applies', () => {
    const suggested = planOps(two(), [{ op: 'set_text', id: 'e:body', text: 'new' }], { mode: 'suggest', author: ada });
    const gone = run(suggested.deck, { op: 'delete_slide', id: 's:two' }).deck;
    expect(run(gone, { op: 'accept_suggestion', id: suggested.suggestion_id! }).errors[0]!.rule).toBe('suggestion_outdated');
    expect(previewSuggestion(gone, suggested.suggestion_id!)).toBeNull();
  });
  const two2 = (deck: Deck): Deck => ({ ...deck, suggestions: [] });
});

describe('the live document', () => {
  it('round-trips, and moves touch one entry', () => {
    const deck = two();
    const ydoc = deckToYDoc(deck);
    expect(yDocToDeck(ydoc)).toEqual(deck);
    const ranks = ranksFor(['c', 'a', 'b'], (id) => ({ a: 1, b: 2, c: 3 })[id]);
    expect([ranks.get('a'), ranks.get('b')]).toEqual([1, 2]);
    expect(ranks.get('c')).toBeLessThan(1);
  });
  it('merges two people working on the same slide', () => {
    const a = deckToYDoc(two());
    const b = new Y.Doc();
    Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
    applyOps(a, [{ op: 'set_text', id: 'e:body', text: 'typed' }, { op: 'move_slide', id: 's:two', after: null }], direct);
    applyOps(b, [{ op: 'set_frames', items: [{ id: 'e:body', x: 300 }] }, { op: 'add_slide', id: 's:new', layout: 'blank' }], direct);
    const [ua, ub] = [Y.encodeStateAsUpdate(a), Y.encodeStateAsUpdate(b)];
    Y.applyUpdate(a, ub);
    Y.applyUpdate(b, ua);
    expect(yDocToDeck(a)).toEqual(yDocToDeck(b));
    const merged = yDocToDeck(a);
    const body = merged.slides.flatMap((s) => s.elements).find((e) => e.id === 'e:body')!;
    expect([(body.props as { text: string }).text, body.frame.x]).toEqual(['typed', 300]);
    const order = merged.slides.map((s) => s.id);
    expect(order).toHaveLength(3);
    expect(order.indexOf('s:two')).toBeLessThan(order.indexOf('s:one'));
  });
  it('leaves out what is not valid, and an object whose slide is gone', () => {
    const ydoc = deckToYDoc(two());
    const bad = new Y.Map<unknown>([['type', 'script'], ['slide', 's:one'], ['rank', 9]]);
    ydoc.getMap('elements').set('e:bad', bad);
    ydoc.getMap('slides').delete('s:two');
    const { deck, dropped } = readYDoc(ydoc);
    expect(deck.slides).toHaveLength(1);
    expect(dropped).toContain('e:bad');
    expect(dropped).toContain('e:body');
  });
  function updateFrom(change: (doc: Y.Doc) => void): [Y.Doc, Uint8Array] {
    const before = deckToYDoc(two());
    const after = new Y.Doc();
    Y.applyUpdate(after, Y.encodeStateAsUpdate(before));
    const state = Y.encodeStateVector(before);
    change(after);
    return [before, Y.encodeStateAsUpdate(after, state)];
  }
  it('lets editors edit and nobody else', () => {
    const [before, update] = updateFrom((d) => applyOps(d, [{ op: 'rename', title: 'x' }], direct));
    expect(checkLiveUpdate(before, update, 'editor').ok).toBe(true);
    expect(checkLiveUpdate(before, update, 'commenter').ok).toBe(false);
    expect(checkLiveUpdate(before, update, 'viewer').ok).toBe(false);
  });
  it('refuses a remote image, and a suggestion in somebody else’s name', () => {
    const [a, image] = updateFrom((d) => d.getMap('slides').forEach((s) => (s as Y.Map<unknown>).set('background', { image: 'https://evil.example/x.png' })));
    expect(checkLiveUpdate(a, image, 'editor').ok).toBe(false);
    const [b, forged] = updateFrom((d) => d.getMap('suggestions').set('sg:fake', { id: 'sg:fake', author: ada, created_at: '2026-01-01', ops: [], summary: [], slides: [] }));
    expect(checkLiveUpdate(b, forged, 'editor').ok).toBe(false);
  });
});

describe('rendering', () => {
  it('escapes words and checks addresses', () => {
    const deck = deckWith({ op: 'add_slide', layout: 'title', content: { title: '<img src=x onerror=alert(1)> "q"', subtitle: '[x](https://a.co/?a=1&b=2)' } });
    const html = renderSlide(deck, deck.slides[0]!);
    expect(html).not.toContain('<img');
    expect(html).toContain('&lt;img');
    expect(html).toContain('href="https://a.co/?a=1&amp;b=2"');
  });
  it('shows prompts only in the editor', () => {
    const deck = deckWith({ op: 'add_slide', layout: 'title_content', placeholders: true });
    expect(renderSlide(deck, deck.slides[0]!, { placeholders: true })).toContain('Add a title');
    expect(renderSlide(deck, deck.slides[0]!)).not.toContain('Add a title');
  });
  it('draws every kind of chart, gaps and negatives included', () => {
    for (const kind of ['bar', 'line', 'area', 'donut']) {
      for (const extra of [{}, { stacked: true }, { horizontal: true }, { show_values: true }]) {
        const deck = deckWith({ op: 'add_slide', layout: 'visual', content: { visual: { type: 'chart', props: { kind, categories: ['a', 'b', 'c'], series: [{ name: 'x', values: [1, null, -3] }, { name: 'y', values: [0, 5, 2] }], ...extra } } } });
        const html = renderSlide(deck, deck.slides[0]!);
        expect(html).toContain('<svg');
        expect(html).not.toMatch(/NaN|Infinity|undefined/);
      }
    }
  });
  it('formats numbers and picks round axis steps', () => {
    expect([formatValue(1234567, { prefix: '$', compact: true }), formatValue(-0.5), formatValue(1200)]).toEqual(['$1.2M', '−0.5', '1,200']);
    expect(ticks(0, 97)).toEqual([0, 20, 40, 60, 80, 100]);
    expect(ticks(-3, 5)[0]).toBeLessThanOrEqual(-3);
  });
  it('has readable colours in every theme', () => {
    for (const [name, { colors: c }] of Object.entries(PRESETS)) {
      const pairs = [[c.text, c.background], [c.text, c.surface], [c.muted, c.background], [c.on_accent, c.accent], [c.accent, c.background], [c.accent2, c.background], [c.cover_text, c.cover_background], [c.cover_muted, c.cover_background]] as const;
      for (const [a, b] of pairs) expect(contrast(a, b), `${name} ${a} on ${b}`).toBeGreaterThanOrEqual(4.5);
    }
  });
});

describe('layout checks', () => {
  it('finds nothing wrong with plain slides in every layout and theme', () => {
    for (const preset of Object.keys(PRESETS)) {
      const ops = Object.entries(LAYOUTS).map(([layout, l]) => ({ op: 'add_slide', layout, content: Object.fromEntries(l.slots.map((s) => [s.role, s.role === 'number' ? '42%' : 'A few plain words'])) }));
      const deck = deckWith({ op: 'set_theme', theme: { preset } }, ...ops);
      expect(checkDeck(deck).map((p) => p.message)).toEqual([]);
    }
  });
  it('reports overflow, overlap, contrast and things off the slide', () => {
    const deck = deckWith(
      { op: 'add_slide', id: 's:x', layout: 'blank', elements: [
        { type: 'text', props: { text: 'word '.repeat(600) }, frame: { x: 100, y: 100, w: 500, h: 200 } },
        { type: 'text', props: { text: 'over it' }, frame: { x: 120, y: 120, w: 300, h: 80 }, style: { color: 'background' } },
        { type: 'text', props: { text: 'gone' }, frame: { x: 1900, y: 100, w: 300, h: 80 } },
        { type: 'image', props: { src: '/api/assets/ast_1234' } },
      ] },
    );
    expect(new Set(checkDeck(deck).map((p) => p.rule))).toEqual(new Set(['text_overflow', 'overlap', 'low_contrast', 'off_slide', 'missing_alt']));
  });
});

describe('snapshots, viewers and reading', () => {
  it('keeps the whole deck in its snapshot, whatever the text holds', () => {
    const deck = run(two(), { op: 'set_text', id: 'e:body', text: '````\n```oa-deck\n{}' }).deck;
    expect(deckFromSnapshot(deckSnapshot(deck))).toEqual(deck);
    expect(deckFromSnapshot('# Just text')).toBeNull();
  });
  it('gives a viewer no notes, suggestions or skipped slides', () => {
    let deck = run(two(), { op: 'add_slide', id: 's:skip', layout: 'title', hidden: true, content: { title: 'Backup slide' } }).deck;
    deck = planOps(deck, [{ op: 'rename', title: 'Hidden idea' }], { mode: 'suggest', author: ada }).deck;
    const seen = deckSnapshot(viewerDeck(deck)) + JSON.stringify(readDeck(viewerDeck(deck), { viewer: true }));
    for (const secret of ['secret note', 'Backup slide', 'Hidden idea']) expect(seen).not.toContain(secret);
  });
  it('reads in outline or by slide', () => {
    const deck = two();
    expect(readDeck(deck, { detail: 'outline' }).slides[1]!.elements[1]).toEqual({ id: 'e:body', type: 'text', role: 'body' });
    expect(readDeck(deck, { slides: ['s:two'] }).slides).toMatchObject([{ number: 2, notes: 'secret note' }]);
    expect(readDeck(deck).revision).toBe(deckRevision(deck));
  });
});

describe('Markdown', () => {
  const source = `# Q3 review\nGrowth held\n\n## Points\n- one\n- two\n\nNotes: say this\n\n## Numbers\n| Month | Rev |\n| --- | --- |\n| Jul | 4 |\n\n## Us and them\n### Us\n- fast\n### Them\n- slow\n\n## Code\n\`\`\`ts\nconst a = 1;\n\`\`\`\n\n![logo](https://x.co/a.png)\n\n---\n\n> Be brief\n\n— Someone`;
  it('picks layouts from what each slide holds', () => {
    const { title, ops, skippedImages } = deckFromMarkdown(source);
    expect(title).toBe('Q3 review');
    expect(ops.map((o) => (o as { layout: string }).layout)).toEqual(['title', 'title_content', 'visual', 'comparison', 'visual', 'quote']);
    expect(ops[1]).toMatchObject({ notes: 'say this' });
    expect(skippedImages).toEqual(['https://x.co/a.png']);
    expect(checkDeck(deckWith(...ops)).filter((p) => p.rule !== 'no_title')).toEqual([]);
  });
  it('splits a slide with too many lines', () => {
    const { ops } = deckFromMarkdown(`## Long\n${Array.from({ length: 20 }, (_, i) => `- item ${i}`).join('\n')}`);
    expect(ops).toHaveLength(3);
  });
  it('writes a deck back out', () => {
    const md = deckToMarkdown(deckWith(...deckFromMarkdown(source).ops), { notes: true });
    for (const part of ['## Points', '- one', 'Notes: say this', '| Jul | 4 |', '### Us', '> Be brief', '```ts']) expect(md).toContain(part);
  });
});

it('the guide’s examples work', () => {
  const [create, edit] = [...DECK_GUIDE.matchAll(/```json\n([\s\S]*?)\n```/g)].map((m) => JSON.parse(m[1]!));
  const made = deckWith({ op: 'set_theme', theme: create.theme }, ...create.slides.map((s: object) => ({ op: 'add_slide', ...s })));
  expect(checkDeck(made)).toEqual([]);
  const target = deckWith(
    { op: 'add_slide', id: 's:intro', layout: 'title_content', content: { body: { type: 'text', id: 'e:k3f9x2ab', props: { text: 'x' } } } },
    { op: 'add_slide', id: 's:plan', layout: 'visual', content: { visual: { type: 'chart', id: 'e:chart1', props: { kind: 'bar', categories: ['a'], series: [{ name: 's', values: [1] }] } } } },
  );
  expect(run(target, ...edit).errors).toEqual([]);
});
