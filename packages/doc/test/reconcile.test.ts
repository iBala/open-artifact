import { describe, it, expect } from 'vitest';
import type * as Y from 'yjs';
import { applyMarkdownToYDoc, blockIdsOf, carryBlockIds, docToYDoc, markdownToDoc, yDocToDoc } from '../src/index.js';

const ids = (markdown: string) => blockIdsOf(markdownToDoc(markdown));

describe('carryBlockIds', () => {
  const before = markdownToDoc('# Plan\n\nFirst.\n\nSecond.\n\nThird.');
  const old = blockIdsOf(before);

  it('keeps the ids of unchanged blocks and of a block edited in place', () => {
    const next = carryBlockIds(before, markdownToDoc('# Plan\n\nFirst.\n\nSecond, changed.\n\nThird.'));
    expect(blockIdsOf(next)).toEqual(old);
  });

  it('gives an inserted block a fresh id and keeps the rest', () => {
    const next = blockIdsOf(carryBlockIds(before, markdownToDoc('# Plan\n\nFirst.\n\nNew.\n\nSecond.\n\nThird.')));
    expect(next[0]).toBe(old[0]);
    expect(next[1]).toBe(old[1]);
    expect(old).not.toContain(next[2]);
    expect(next.slice(3)).toEqual(old.slice(2));
  });

  it('drops the id of a deleted block and keeps the order of the others', () => {
    const next = blockIdsOf(carryBlockIds(before, markdownToDoc('# Plan\n\nFirst.\n\nThird.')));
    expect(next).toEqual([old[0], old[1], old[3]]);
  });

  it('follows a block that moved', () => {
    const next = blockIdsOf(carryBlockIds(before, markdownToDoc('# Plan\n\nThird.\n\nFirst.\n\nSecond.')));
    expect(next[0]).toBe(old[0]);
    expect(new Set(next)).toEqual(new Set(old));
  });

  it('honours ids written out as markers', () => {
    const marked = `<!-- b:${old[3]} -->\nThird, moved up.\n\n# Plan`;
    const next = blockIdsOf(carryBlockIds(before, markdownToDoc(marked)));
    expect(next[0]).toBe(old[3]);
    expect(new Set(next).size).toBe(next.length);
  });

  it('does not pair a block with one of another type', () => {
    const next = blockIdsOf(carryBlockIds(before, markdownToDoc('# Plan\n\nFirst.\n\n- a list now\n\nThird.')));
    expect(next[2]).not.toBe(old[2]);
    expect(ids('x')).toHaveLength(1);
  });

  it('is what a Markdown replacement of a live doc does', () => {
    const ydoc: Y.Doc = docToYDoc(before);
    applyMarkdownToYDoc(ydoc, '# Plan\n\nFirst!\n\nSecond.\n\nThird.');
    expect(blockIdsOf(yDocToDoc(ydoc))).toEqual(old);
  });
});
