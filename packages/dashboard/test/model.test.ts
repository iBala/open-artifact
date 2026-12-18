import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import {
  applyOps,
  checkLiveUpdate,
  colorToCss,
  columnRefs,
  createDashboard,
  dashboardRevision,
  emptyDashboard,
  GUIDE_EXAMPLE,
  isId,
  isSafeImageSrc,
  isSafeLink,
  kindOfId,
  newId,
  parseStructure,
  readYDoc,
  resolveTheme,
  safeLink,
  structureRevision,
  structureToYDoc,
  themeToCssVars,
  validateDashboard,
  writeStructure,
  YKEYS,
  yDocToStructure,
  type DashboardStructure,
} from '../src/index.js';

const author = { id: 'u1', kind: 'user' as const, name: 'Bala' };
const built = (): DashboardStructure => {
  const r = createDashboard({ title: 'PO health', ops: [...GUIDE_EXAMPLE, { op: 'add_section', id: 's:more', title: 'More', kind: 'tab' }, { op: 'add_widget', id: 'w:note', type: 'text', section_id: 's:more', props: { markdown: '**Note**' } }] }, { author, now: new Date('2026-12-17T00:00:00Z') });
  expect(r.errors).toEqual([]);
  return r.structure;
};

describe('ids', () => {
  it('makes prefixed random ids and recognises them', () => {
    const id = newId('w');
    expect(id).toMatch(/^w:[0-9a-z]{8}$/);
    expect(newId('w')).not.toBe(id);
    expect(isId('w', id)).toBe(true);
    expect(isId('f', id)).toBe(false);
    expect(isId('d', 'd:po')).toBe(true);
    expect(isId('d', 'd:PO')).toBe(false);
    expect(isId('w', 'w:')).toBe(false);
    expect(kindOfId('s:x1')).toBe('s');
    expect(kindOfId('b:x1')).toBeNull();
  });
});

describe('theme', () => {
  it('layers workspace and dashboard overrides on the default', () => {
    const t = resolveTheme({ colors: { accent: '#111111' }, radius: 'lg' }, { colors: { negative: '#222222' }, mode: 'dark' });
    expect(t.colors.accent).toBe('#111111');
    expect(t.colors.negative).toBe('#222222');
    expect(t.colors.positive).toBe('#059669');
    expect(t).toMatchObject({ mode: 'dark', radius: 'lg', density: 'comfortable' });
  });

  it('becomes CSS variables, and colours become hex or variables only', () => {
    const vars = themeToCssVars(resolveTheme());
    expect(vars['--oa-accent']).toBe('#3141f5');
    expect(vars['--oa-palette-1']).toBe('#3141f5');
    expect(vars['--oa-palette-12']).toBe('#eab308');
    expect(vars['--oa-radius']).toBe('8px');
    expect(colorToCss('#abc')).toBe('#abc');
    expect(colorToCss('palette-3')).toBe('var(--oa-palette-3)');
  });
});

describe('the engine entry carries the viewer helpers', () => {
  it('exports the same theme, layout and order helpers as the main entry', async () => {
    const engine = await import('../src/engine.js');
    const main = await import('../src/index.js');
    for (const name of ['DEFAULT_THEME', 'FONT_FAMILIES', 'resolveTheme', 'themeToCssVars', 'colorToCss', 'readingOrder', 'GRID_COLUMNS', 'MOBILE_COLUMNS', 'CORE_WIDGET_TYPES', 'isCoreWidgetType'] as const) {
      expect(engine[name], name).toBeDefined();
      expect(main[name], name).toBe(engine[name]);
    }
  });

  it('lists exactly the catalogue’s core tier as the v1 renderer set', async () => {
    const { CORE_WIDGET_TYPES, isCoreWidgetType, WIDGET_TYPES, WIDGET_INFO } = await import('../src/index.js');
    const core = WIDGET_TYPES.filter((t) => WIDGET_INFO[t].tier === 'core').sort();
    expect([...CORE_WIDGET_TYPES].sort()).toEqual(core);
    expect(isCoreWidgetType('bar')).toBe(true);
    expect(isCoreWidgetType('pivot')).toBe(false);
    expect(isCoreWidgetType('nope')).toBe(false);
  });

  it('keeps the colour message’s example a colour the schema accepts', async () => {
    const { Color, DEFAULT_THEME } = await import('../src/index.js');
    const bad = Color.safeParse('blue');
    expect(bad.success).toBe(false);
    const example = /like "(#[0-9a-fA-F]+)"/.exec(bad.error!.issues[0]!.message)![1]!;
    expect(example).toBe(DEFAULT_THEME.colors.accent);
    expect(Color.safeParse(example).success).toBe(true);
  });
});

describe('link safety', () => {
  it('allows only http, https, mailto and tel links', () => {
    expect(isSafeLink('https://erp.example.com/po/1')).toBe(true);
    expect(isSafeLink('mailto:a@b.co')).toBe(true);
    expect(isSafeLink('tel:+911234')).toBe(true);
    expect(isSafeLink('javascript:alert(1)')).toBe(false);
    expect(isSafeLink('JaVaScRiPt:alert(1)')).toBe(false);
    expect(isSafeLink('java\tscript:alert(1)')).toBe(false);
    expect(isSafeLink('data:text/html,x')).toBe(false);
    expect(isSafeLink('/relative')).toBe(false);
    expect(isSafeLink('https://')).toBe(false);
    expect(isSafeLink(42)).toBe(false);
    expect(safeLink(' https://a.co ')).toBe('https://a.co');
    expect(safeLink('vbscript:x')).toBeNull();
    expect(isSafeImageSrc('/api/assets/ast_1234')).toBe(true);
    expect(isSafeImageSrc('/api/assets/../x')).toBe(false);
    expect(isSafeImageSrc('https://cdn.example.com/a.png')).toBe(true);
  });
});

describe('Y.Doc', () => {
  it('round-trips a structure exactly', () => {
    const structure = built();
    const ydoc = structureToYDoc(structure);
    const back = yDocToStructure(ydoc);
    expect(back).toEqual(structure);
    expect(structureRevision(back)).toBe(structureRevision(structure));
    // And through a Yjs update, as a browser would receive it.
    const other = new Y.Doc();
    Y.applyUpdate(other, Y.encodeStateAsUpdate(ydoc));
    expect(yDocToStructure(other)).toEqual(structure);
  });

  it('keeps rows out of the Y.Doc', () => {
    const ydoc = structureToYDoc(built());
    const json = JSON.stringify(ydoc.toJSON());
    expect(json).not.toContain('PO-1');
    expect(json).toContain('"row_count":3');
    expect(Y.encodeStateAsUpdate(ydoc).length).toBeLessThan(100 * 1024);
  });

  it('uses one Y.Map per widget, so concurrent edits to different fields both land', () => {
    const a = structureToYDoc(built());
    const b = new Y.Doc();
    Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
    applyOps(a, [{ op: 'update_widget', id: 'w:orders', title: 'From A' }], { mode: 'direct', author });
    applyOps(b, [{ op: 'move_widget', id: 'w:orders', layout: { x: 0, y: 20 } }], { mode: 'direct', author });
    Y.applyUpdate(a, Y.encodeStateAsUpdate(b));
    Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
    const wa = yDocToStructure(a).widgets.find((w) => w.id === 'w:orders')!;
    expect(wa.title).toBe('From A');
    expect(wa.layout.y).toBe(20);
    expect(yDocToStructure(b)).toEqual(yDocToStructure(a));
  });

  it('writes minimal diffs: an unchanged structure makes no update', () => {
    const structure = built();
    const ydoc = structureToYDoc(structure);
    let updates = 0;
    ydoc.on('update', () => (updates += 1));
    writeStructure(ydoc, structure);
    expect(updates).toBe(0);
  });

  it('lays out the documented keys', () => {
    const ydoc = structureToYDoc(built());
    expect(ydoc.getMap(YKEYS.root).get('title')).toBe('PO health');
    expect(ydoc.getMap(YKEYS.widgets).get('w:orders')).toBeInstanceOf(Y.Map);
    expect(ydoc.getArray(YKEYS.sectionOrder).toArray()).toEqual(['s:more']);
    expect(ydoc.getArray(YKEYS.datasetOrder).toArray()).toEqual(['d:po']);
  });

  it('reads leniently: an invalid entry is dropped and named, the rest survives', () => {
    const ydoc = structureToYDoc(built());
    const junk = new Y.Map<unknown>();
    ydoc.getMap(YKEYS.widgets).set('w:junk', junk);
    junk.set('type', 'nonsense');
    ydoc.getMap(YKEYS.root).set('theme', { colors: { accent: 'url(evil)' } });
    const { structure, dropped } = readYDoc(ydoc);
    expect(dropped.sort()).toEqual(['theme', 'w:junk']);
    expect(structure.widgets.map((w) => w.id)).toContain('w:orders');
    expect(structure.theme).toEqual({});
  });

  it('reads an empty Y.Doc as an untitled empty dashboard', () => {
    expect(yDocToStructure(new Y.Doc())).toEqual({ ...emptyDashboard('Untitled dashboard') });
  });
});

describe('live-edit guard', () => {
  const edit = (base: Y.Doc, fn: (doc: Y.Doc) => void): Uint8Array => {
    const copy = new Y.Doc();
    Y.applyUpdate(copy, Y.encodeStateAsUpdate(base));
    const sv = Y.encodeStateVector(copy);
    fn(copy);
    return Y.encodeStateAsUpdate(copy, sv);
  };

  it('lets an editor move a widget, but not a viewer or commenter', () => {
    const base = structureToYDoc(built());
    const update = edit(base, (d) => (d.getMap(YKEYS.widgets).get('w:orders') as Y.Map<unknown>).set('layout', { x: 0, y: 30, w: 12, h: 6 }));
    expect(checkLiveUpdate(base, update, 'editor')).toEqual({ ok: true });
    expect(checkLiveUpdate(base, update, 'commenter')).toEqual({ ok: false, reason: 'A commenter cannot change the dashboard.' });
    expect(checkLiveUpdate(base, update, 'viewer').ok).toBe(false);
    expect(checkLiveUpdate(base, new Uint8Array([0, 0]), 'viewer').ok).toBe(true);
  });

  it('refuses invalid entries, dataset changes and unsafe content from editors', () => {
    const base = structureToYDoc(built());
    const junk = edit(base, (d) => (d.getMap(YKEYS.widgets).get('w:orders') as Y.Map<unknown>).set('layout', { x: 11, y: 0, w: 12, h: 1 }));
    expect(checkLiveUpdate(base, junk, 'editor')).toEqual({ ok: false, reason: 'The update leaves invalid entries: w:orders.' });
    const repoint = edit(base, (d) => (d.getMap(YKEYS.datasets).get('d:po') as Y.Map<unknown>).set('version', 99));
    expect(checkLiveUpdate(base, repoint, 'owner').reason).toMatch(/Datasets change only through data operations/);
    const unsafe = edit(base, (d) => (d.getMap(YKEYS.widgets).get('w:note') as Y.Map<unknown>).set('props', { markdown: '[x](javascript:alert(1))' }));
    expect(checkLiveUpdate(base, unsafe, 'editor').reason).toMatch(/w:note \(text\): markdown: has 1 link with an unsafe target/);
  });
});

describe('validation', () => {
  it('passes a sound dashboard', () => {
    expect(validateDashboard(built()).filter((i) => i.severity === 'error')).toEqual([]);
  });

  it('finds every kind of problem in a structure built by hand', () => {
    const s = built();
    s.widgets.push({ ...s.widgets[0]!, id: 'w:orders' });
    s.widgets.push({ id: 'w:ctl', type: 'filter', layout: { x: 0, y: 40, w: 3, h: 1 }, props: { filter_id: 'f:gone' } });
    s.widgets.push({ id: 'w:sec', type: 'divider', section_id: 's:gone', layout: { x: 0, y: 41, w: 12, h: 1 }, props: {}, ignore_filters: ['f:gone'] });
    s.widgets.push({ id: 'w:bad', type: 'bar', layout: { x: 0, y: 42, w: 6, h: 4 }, props: { x_key: 1 } });
    s.datasets.push({ id: 'd:pv', name: 'pv', version: 1, schema: [{ key: 'a', type: 'string' }], access: 'per_viewer', row_count: 0, key: 'b' });
    s.mobile_layout = { 'w:none': { x: 0, y: 0, w: 4, h: 1 } };
    const rules = validateDashboard(s).map((i) => `${i.id}:${i.rule}`);
    expect(rules).toEqual(
      expect.arrayContaining([
        'w:orders:duplicate_id',
        'w:ctl:unknown_filter',
        'w:sec:unknown_section',
        'w:sec:unknown_filter',
        'w:bad:invalid_props',
        'd:pv:missing_source',
        'd:pv:unknown_column',
        'w:none:unknown_widget',
      ]),
    );
  });

  it('finds the fields that name columns, by naming rule', () => {
    expect(
      columnRefs({
        x_key: 'a',
        y_keys: ['b', 'c'],
        columns: [{ key: 'd', link_label_key: 'e', badge_colors: { open_key: 'red' } }],
        items: [{ value_key: 'f' }],
        mode: 'stacked',
      }),
    ).toEqual([
      { path: 'x_key', key: 'a' },
      { path: 'y_keys[0]', key: 'b' },
      { path: 'y_keys[1]', key: 'c' },
      { path: 'columns[0].key', key: 'd' },
      { path: 'columns[0].link_label_key', key: 'e' },
      { path: 'items[0].value_key', key: 'f' },
    ]);
  });

  it('parses structures strictly, filling defaults', () => {
    const s = parseStructure({ title: 'T' });
    expect(s.settings).toEqual({ export_allowed: true, ai_mode: 'suggest', refresh_policy: { mode: 'manual', viewer_refresh: false } });
    expect(() => parseStructure({ title: 'T', extra: 1 })).toThrow();
    expect(() => parseStructure({ title: '' })).toThrow();
  });

  it('keeps the revision stable across key order', () => {
    const a = built();
    const b = JSON.parse(JSON.stringify(a, Object.keys(a).reverse())) as DashboardStructure;
    expect(structureRevision({ ...b, ...a })).toBe(structureRevision(a));
    expect(dashboardRevision(structureToYDoc(a))).toBe(structureRevision(a));
  });
});
