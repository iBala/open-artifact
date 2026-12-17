import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { JSONContent } from '@tiptap/core';
import {
  blockIdsOf,
  docNodeFromJSON,
  docToMarkdown,
  docToYDoc,
  markdownToDoc,
  yDocToDoc,
} from '../src/index.js';

const corpusDir = join(import.meta.dirname, 'corpus');
const corpus = readdirSync(corpusDir)
  .filter((f) => f.endsWith('.md'))
  .sort()
  .map((name) => ({ name, source: readFileSync(join(corpusDir, name), 'utf8') }));

/** Removes block ids, so two parses of the same text compare equal. */
function withoutIds(node: JSONContent): JSONContent {
  const next: JSONContent = { ...node };
  if (next.attrs && 'blockId' in next.attrs) {
    next.attrs = Object.fromEntries(Object.entries(next.attrs).filter(([key]) => key !== 'blockId'));
  }
  if (next.content) next.content = next.content.map(withoutIds);
  return next;
}

/** Words and numbers in a Markdown source, ignoring syntax characters. */
function words(markdown: string): string[] {
  return (markdown.match(/[\p{L}\p{N}]+/gu) ?? []).map((w) => w.toLowerCase());
}

function multiset(list: string[]) {
  const m = new Map<string, number>();
  for (const w of list) m.set(w, (m.get(w) ?? 0) + 1);
  return m;
}

describe('Markdown round-trip over the corpus', () => {
  it('has a realistic corpus', () => {
    expect(corpus.length).toBeGreaterThanOrEqual(15);
  });

  for (const { name, source } of corpus) {
    describe(name, () => {
      const doc1 = markdownToDoc(source);
      const md1 = docToMarkdown(doc1);
      const doc2 = markdownToDoc(md1);
      const md2 = docToMarkdown(doc2);

      it('is stable after the first normalisation', () => {
        expect(md2).toBe(md1);
        expect(withoutIds(doc2)).toEqual(withoutIds(doc1));
      });

      it('loses no words', () => {
        const before = multiset(words(source));
        const after = multiset(words(md1));
        const missing = [...before].filter(([w, n]) => (after.get(w) ?? 0) < n).map(([w]) => w);
        expect(missing).toEqual([]);
      });

      it('fits the schema and gives every top-level block a unique id', () => {
        expect(() => docNodeFromJSON(doc1)).not.toThrow();
        const ids = blockIdsOf(doc1);
        expect(ids.every((id) => /^[0-9a-z]{8}$/.test(id))).toBe(true);
        expect(new Set(ids).size).toBe(ids.length);
      });

      it('survives a Y.Doc round-trip unchanged', () => {
        const back = yDocToDoc(docToYDoc(doc1));
        expect(docNodeFromJSON(back).toJSON()).toEqual(docNodeFromJSON(doc1).toJSON());
      });

      it('keeps every block id through Markdown with ids', () => {
        const withIds = docToMarkdown(doc1, { withIds: true });
        const reparsed = markdownToDoc(withIds);
        expect(blockIdsOf(reparsed)).toEqual(blockIdsOf(doc1));
        expect(docToMarkdown(reparsed)).toBe(md1);
      });
    });
  }
});
