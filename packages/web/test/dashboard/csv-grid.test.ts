import { describe, expect, it } from 'vitest';
import type { Widget } from '@open-artifact/dashboard';
import { csvFileName, toCsv } from '../../src/dashboard/csv';
import { moveRect, placeWithPush, resizeRect } from '../../src/dashboard/editor/grid-math';

describe('toCsv', () => {
  it('quotes what needs quoting', () => {
    const csv = toCsv([{ key: 'a', label: 'Name' }, { key: 'b', label: 'Note, with comma' }], [{ a: 'x "y"', b: 'line\nbreak' }, { a: null, b: 3 }]);
    expect(csv).toBe('Name,"Note, with comma"\r\n"x ""y""","line\nbreak"\r\n,3\r\n');
  });

  it('keeps formulas out of spreadsheets', () => {
    expect(toCsv([{ key: 'a', label: 'A' }], [{ a: '=HYPERLINK("x")' }, { a: '+1' }, { a: -5 }])).toBe('A\r\n"\'=HYPERLINK(""x"")"\r\n\'+1\r\n-5\r\n');
  });

  it('makes a file name from a title', () => {
    expect(csvFileName('Open POs (North)')).toBe('open-pos-north.csv');
    expect(csvFileName(undefined)).toBe('data.csv');
  });
});

const w = (id: string, x: number, y: number, ww: number, h: number, section_id?: string): Widget => ({ id, type: 'divider', layout: { x, y, w: ww, h }, props: {}, ...(section_id ? { section_id } : {}) });

describe('grid math', () => {
  it('moves within the 12 columns', () => {
    expect(moveRect({ x: 10, y: 0, w: 2, h: 1 }, 5, -3)).toEqual({ x: 10, y: 0, w: 2, h: 1 });
    expect(moveRect({ x: 2, y: 4, w: 2, h: 1 }, -5, 2)).toEqual({ x: 0, y: 6, w: 2, h: 1 });
  });

  it('resizes from an edge, at least one cell, never past the grid', () => {
    expect(resizeRect({ x: 8, y: 0, w: 2, h: 2 }, 'e', 9, 9)).toEqual({ x: 8, y: 0, w: 4, h: 2 });
    expect(resizeRect({ x: 0, y: 0, w: 2, h: 2 }, 's', 9, -5)).toEqual({ x: 0, y: 0, w: 2, h: 1 });
    expect(resizeRect({ x: 0, y: 0, w: 2, h: 2 }, 'se', -5, 100)).toEqual({ x: 0, y: 0, w: 1, h: 48 });
  });

  it('pushes covered widgets down, cascading, within the same section only', () => {
    const widgets = [w('w:a', 0, 0, 6, 2), w('w:b', 0, 2, 6, 2), w('w:c', 0, 4, 6, 2), w('w:d', 6, 0, 6, 2), w('w:s', 0, 0, 6, 2, 's:x')];
    const out = placeWithPush(widgets, 'w:d', { x: 0, y: 1, w: 6, h: 2 });
    const by = Object.fromEntries(out.map((c) => [c.id, c.rect]));
    expect(by['w:d']).toEqual({ x: 0, y: 1, w: 6, h: 2 });
    expect(by['w:a']).toEqual({ x: 0, y: 3, w: 6, h: 2 });
    expect(by['w:b']).toEqual({ x: 0, y: 5, w: 6, h: 2 });
    expect(by['w:c']).toEqual({ x: 0, y: 7, w: 6, h: 2 });
    expect(by['w:s']).toBeUndefined();
  });

  it('reports only the moved widget when nothing is in the way', () => {
    const out = placeWithPush([w('w:a', 0, 0, 6, 2), w('w:b', 6, 0, 6, 2)], 'w:a', { x: 0, y: 3, w: 6, h: 2 });
    expect(out).toEqual([{ id: 'w:a', rect: { x: 0, y: 3, w: 6, h: 2 } }]);
  });
});
