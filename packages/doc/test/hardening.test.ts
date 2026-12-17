/**
 * Fixes from the PR #29 review: what a doc may frame or link, and suggestions
 * that must not lose content or leave an invalid document behind.
 */

import { describe, expect, it } from 'vitest';
import type { JSONContent } from '@tiptap/core';
import { EditorState } from '@tiptap/pm/state';
import {
  applyOps,
  decideSuggestions,
  docNodeFromJSON,
  docToHtml,
  docToMarkdown,
  docToYDoc,
  embedFor,
  getDocSchema,
  isFramableEmbedSrc,
  isFramablePdfSrc,
  isSafeImageSrc,
  isSafeMediaSrc,
  listSuggestions,
  markdownToDoc,
  yDocToDoc,
  type ApplyOptions,
} from '../src/index.js';

const doc = (...content: JSONContent[]): JSONContent => ({ type: 'doc', content });
const para = (...content: JSONContent[]): JSONContent => ({ type: 'paragraph', content });
const insertMark = (id: string) => ({
  type: 'suggestInsert',
  attrs: { id, authorId: 'u_1', authorKind: 'user', authorName: 'Maya', createdAt: '2026-12-17T00:00:00.000Z', threadId: null },
});

describe('stored assets', () => {
  it('accepts only /api/assets/<id>, with nothing after it', () => {
    expect(isSafeImageSrc('/api/assets/ast_abcd1234')).toBe(true);
    expect(isSafeImageSrc('/api/assets/ast_abcd1234/../../api/me')).toBe(false);
    expect(isSafeImageSrc('/api/assets/../auth/logout')).toBe(false);
    expect(isSafeImageSrc('/api/me')).toBe(false);
    expect(isSafeImageSrc('https://example.com/a.png')).toBe(true);
    expect(isSafeMediaSrc('/api/assets/x/../y')).toBe(false);
  });
});

describe('PDF blocks', () => {
  it('frames only a stored PDF, and shows any other address as a link', () => {
    expect(isFramablePdfSrc('/api/assets/ast_abcd1234')).toBe(true);
    expect(isFramablePdfSrc('https://evil.example/login.pdf')).toBe(false);

    const outside = docToHtml(doc({ type: 'pdf', attrs: { src: 'https://evil.example/login.pdf', name: 'Terms' } }));
    expect(outside).not.toContain('<iframe');
    expect(outside).toContain('href="https://evil.example/login.pdf"');
    expect(outside).toContain('rel="noopener noreferrer nofollow"');

    const stored = docToHtml(doc({ type: 'pdf', attrs: { src: '/api/assets/ast_abcd1234', name: 'Terms' } }));
    expect(stored).toContain('<iframe src="/api/assets/ast_abcd1234"');
    expect(stored).toContain('referrerpolicy="no-referrer"');
  });
});

describe('links', () => {
  it('treats a link with leading spaces as the outside link it is', () => {
    const html = docToHtml(doc(para({ type: 'text', text: 'site', marks: [{ type: 'link', attrs: { href: '  https://example.com' } }] })));
    expect(html).toContain('<a href="https://example.com" rel="noopener noreferrer nofollow">');
  });
});

describe('toggles', () => {
  it('only ever renders heading levels 1 to 3', () => {
    const html = docToHtml(doc({ type: 'toggle', attrs: { title: 'More', level: 9 }, content: [para({ type: 'text', text: 'x' })] }));
    expect(html).not.toMatch(/<h9/);
    expect(html).toContain('<summary>More</summary>');
    expect(docToHtml(doc({ type: 'toggle', attrs: { title: 'More', level: 2 }, content: [para({ type: 'text', text: 'x' })] }))).toMatch(/<h2 /);
  });
});

describe('embeds', () => {
  it('frames maps only from Google’s own hosts', () => {
    expect(embedFor('https://google.evil.com/maps/embed?pb=1')).toBeNull();
    expect(embedFor('https://www.google.evil.com/maps/place/x')).toBeNull();
    expect(embedFor('https://www.google.com/maps/embed?pb=abc')?.src).toBe('https://www.google.com/maps/embed?pb=abc');
    expect(embedFor('https://www.google.co.uk/maps/place/Leeds')?.src).toContain('https://maps.google.com/maps?q=Leeds');
  });

  it('does not throw on a malformed place name', () => {
    expect(() => embedFor('https://www.google.com/maps/place/%E0%A4%A')).not.toThrow();
  });

  it('only ever returns a frame on an allowed https host', () => {
    expect(isFramableEmbedSrc('https://www.youtube-nocookie.com/embed/abc')).toBe(true);
    expect(isFramableEmbedSrc('https://google.evil.com/maps')).toBe(false);
    expect(isFramableEmbedSrc('http://www.google.com/maps')).toBe(false);
  });
});

describe('deciding suggestions', () => {
  const stateOf = (json: JSONContent) => EditorState.create({ schema: getDocSchema(), doc: docNodeFromJSON(json) });

  it('keeps a mention in a block whose text was all a rejected suggestion', () => {
    const state = stateOf(
      doc(
        para({ type: 'text', text: 'Keep me.' }),
        para(
          { type: 'mention', attrs: { email: 'ana@example.com', name: 'Ana' } },
          { type: 'text', text: ' suggested words', marks: [insertMark('s1')] },
        ),
      ),
    );
    const next = state.apply(decideSuggestions(state, 's1', 'reject'));
    const second = next.doc.child(1);
    expect(next.doc.childCount).toBe(2);
    expect(second.firstChild?.type.name).toBe('mention');
    expect(second.textContent).not.toContain('suggested');
  });

  it('leaves a valid document when every block goes, even a quote', () => {
    const state = stateOf(doc({ type: 'blockquote', content: [para({ type: 'text', text: 'All of it', marks: [insertMark('s2')] })] }));
    const next = state.apply(decideSuggestions(state, 's2', 'reject'));
    expect(() => next.doc.check()).not.toThrow();
    expect(next.doc.childCount).toBe(1);
    expect(next.doc.textContent).toBe('');
  });
});

describe('suggestion ids from ops', () => {
  const agent: ApplyOptions['author'] = { id: 'conn_1', kind: 'agent', name: 'Claude Code' };
  const suggest: ApplyOptions = { mode: 'suggest', author: agent };
  const SOURCE = `<!-- b:aaaa1111 -->
We ship in four weeks.

<!-- b:bbbb2222 -->
Price is 22 dollars.
`;

  it('gives a replacement one id, and each op its own', () => {
    const ydoc = docToYDoc(markdownToDoc(SOURCE));
    const result = applyOps(
      ydoc,
      [
        { op: 'setText', id: 'aaaa1111', find: 'four', text: 'three' },
        { op: 'setText', id: 'bbbb2222', find: '22', text: '24' },
      ],
      suggest,
    );
    expect(result.ok).toBe(true);
    expect(result.suggestionIds).toHaveLength(2);

    const state = EditorState.create({ schema: getDocSchema(), doc: docNodeFromJSON(yDocToDoc(ydoc)) });
    const first = listSuggestions(state.doc).filter((s) => s.text === 'four' || s.text === 'three');
    expect(new Set(first.map((s) => s.id)).size).toBe(1);

    // Accepting the first op's id takes its whole replacement, and only it.
    const decided = state.apply(decideSuggestions(state, first[0]!.id, 'accept'));
    const md = docToMarkdown(decided.doc.toJSON(), { suggestions: 'reject' });
    expect(md).toContain('We ship in three weeks.');
    expect(md).toContain('Price is 22 dollars.');
  });
});
