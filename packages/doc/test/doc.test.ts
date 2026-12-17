import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import {
  applyMarkdownToYDoc,
  blockIdsOf,
  docToMarkdown,
  docToYDoc,
  extractTitle,
  isSafeHref,
  isSafeImageSrc,
  markdownToDoc,
  parseMarkdown,
  plainText,
  yDocToDoc,
} from '../src/index.js';

describe('safety', () => {
  it('allows only http, https, mailto, tel and in-app links', () => {
    expect(isSafeHref('https://a.com')).toBe(true);
    expect(isSafeHref('mailto:a@b.com')).toBe(true);
    expect(isSafeHref('tel:+4412')).toBe(true);
    expect(isSafeHref('/a/some-doc')).toBe(true);
    expect(isSafeHref('#section')).toBe(true);
    expect(isSafeHref('javascript:alert(1)')).toBe(false);
    expect(isSafeHref('data:text/html,x')).toBe(false);
    expect(isSafeHref('//evil.com')).toBe(false);
  });

  it('allows stored assets and http(s) images only', () => {
    expect(isSafeImageSrc('/api/assets/ast_abc123')).toBe(true);
    expect(isSafeImageSrc('https://cdn.x/a.png')).toBe(true);
    expect(isSafeImageSrc('data:image/png;base64,AAA')).toBe(false);
    expect(isSafeImageSrc('file:///etc/passwd')).toBe(false);
  });

  it('drops unsafe links and images on parse and says so', () => {
    const result = parseMarkdown('[x](javascript:alert(1)) and ![i](data:image/png;base64,AAAA)\n');
    expect(result.droppedLinks + result.droppedImages).toBeGreaterThanOrEqual(1);
    expect(JSON.stringify(result.doc)).not.toContain('javascript:');
    expect(JSON.stringify(result.doc)).not.toContain('data:image');
  });
});

describe('titles and text', () => {
  it('takes the first H1', () => {
    expect(extractTitle(markdownToDoc('Intro line\n\n# The title\n'))).toBe('The title');
  });
  it('falls back to the first line', () => {
    expect(extractTitle(markdownToDoc('Just a note\n\nmore'))).toBe('Just a note');
  });
  it('is null for an empty doc', () => {
    expect(extractTitle(markdownToDoc(''))).toBeNull();
  });
  it('gives plain text, one line per block', () => {
    expect(plainText(markdownToDoc('# A\n\nB **c**\n\n- d\n'))).toBe('A\nB c\nd');
  });
});

describe('live Y.Doc updates', () => {
  it('replacing Markdown keeps the ids of blocks that came back with their markers', () => {
    const ydoc = docToYDoc(markdownToDoc('# Title\n\nFirst para\n\nSecond para\n'));
    const before = yDocToDoc(ydoc);
    const md = docToMarkdown(before, { withIds: true }).replace('Second para', 'Second para, edited');
    applyMarkdownToYDoc(ydoc, md);
    const after = yDocToDoc(ydoc);
    expect(blockIdsOf(after)).toEqual(blockIdsOf(before));
    expect(docToMarkdown(after)).toContain('Second para, edited');
  });

  it('merges a server edit with a concurrent remote edit to another block', () => {
    const base = docToYDoc(markdownToDoc('# T\n\nAlpha\n\nBeta\n'));
    const remote = new Y.Doc();
    Y.applyUpdate(remote, Y.encodeStateAsUpdate(base));

    // A person edits "Alpha" on their copy...
    const personJson = yDocToDoc(remote);
    const personMd = docToMarkdown(personJson, { withIds: true }).replace('Alpha', 'Alpha by person');
    applyMarkdownToYDoc(remote, personMd, 'person');
    // ...while the server (an agent) edits "Beta" on its copy.
    const serverMd = docToMarkdown(yDocToDoc(base), { withIds: true }).replace('Beta', 'Beta by agent');
    applyMarkdownToYDoc(base, serverMd, 'agent');

    Y.applyUpdate(base, Y.encodeStateAsUpdate(remote));
    Y.applyUpdate(remote, Y.encodeStateAsUpdate(base));
    const a = docToMarkdown(yDocToDoc(base));
    expect(a).toBe(docToMarkdown(yDocToDoc(remote)));
    expect(a).toContain('Alpha by person');
    expect(a).toContain('Beta by agent');
  });
});

describe('Markdown text escapes', () => {
  it('keeps a bare ampersand readable and angle brackets literal', () => {
    const md = docToMarkdown(markdownToDoc('Harbour & Co and `a & b` and <x>\n'));
    expect(md).toBe('Harbour & Co and `a & b` and &lt;x&gt;\n');
    expect(docToMarkdown(markdownToDoc(md))).toBe(md);
  });
});
