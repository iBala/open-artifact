import { describe, expect, it } from 'vitest';
import type { JSONContent } from '@tiptap/core';
import {
  docToHtml,
  docToMarkdown,
  embedFor,
  formatAttrs,
  headingsOf,
  linkedIdsOf,
  markdownToDoc,
  parseAttrs,
  sanitizeDoc,
  searchEmoji,
  subPageIdsOf,
} from '../src/index.js';

const roundTrip = (md: string) => docToMarkdown(markdownToDoc(md)).trim();
const types = (md: string) => (markdownToDoc(md).content ?? []).map((b) => b.type);

describe('directive attributes', () => {
  it('reads bare, quoted and escaped values', () => {
    expect(parseAttrs('{emoji=💡 color=blue title="A \\"quoted\\" title" open}')).toEqual({
      emoji: '💡',
      color: 'blue',
      title: 'A "quoted" title',
      open: '',
    });
  });

  it('quotes only when needed and leaves out empty values', () => {
    expect(formatAttrs({ id: 'art_x1', title: 'Two words', empty: '', none: null })).toBe('{id=art_x1 title="Two words"}');
  });
});

describe('extended Markdown', () => {
  it('reads every container and leaf', () => {
    expect(
      types(
        [
          ':::callout{emoji=⚠️ color=red}\nCareful.\n:::',
          ':::toggle{title="More"}\nHidden.\n:::',
          ':::columns\n:::column\nA\n:::\n:::column\nB\n:::\n:::',
          '::toc',
          '::embed{url="https://youtu.be/dQw4w9WgXcQ"}',
          '::bookmark{url=https://example.com}',
          '::doc{id=art_abcd1234}',
          '::page{id=art_child123}',
          '::artifact{id=art_html1234}',
          '::video{src=/api/assets/ast_v1234}',
          '$$\nx^2\n$$',
        ].join('\n\n'),
      ),
    ).toEqual(['callout', 'toggle', 'columns', 'toc', 'embed', 'bookmark', 'docLink', 'subPage', 'artifactEmbed', 'video', 'blockMath']);
  });

  it('nests same-fence containers like brackets, as agents tend to write them', () => {
    const doc = markdownToDoc(':::columns\n:::column\n:::callout{color=green}\nInside.\n:::\n:::\n:::column\nRight.\n:::\n:::');
    const columns = doc.content?.[0];
    expect(columns?.type).toBe('columns');
    expect(columns?.content?.map((c) => c.type)).toEqual(['column', 'column']);
    expect(columns?.content?.[0]?.content?.[0]?.type).toBe('callout');
  });

  it('writes deeper fences outside, so nested output reads unambiguously and round-trips', () => {
    const md = roundTrip(':::columns\n:::column\n:::callout\nInside.\n:::\n:::\n:::column\nRight.\n:::\n:::');
    expect(md.split('\n')[0]).toBe(':::::columns');
    expect(roundTrip(md)).toBe(md);
  });

  it('pads columns to at least two and keeps at most five', () => {
    const doc = markdownToDoc(':::columns\n:::column\nOnly one.\n:::\n:::');
    expect(doc.content?.[0]?.content).toHaveLength(2);
  });

  it('keeps a toggle heading level', () => {
    expect(roundTrip(':::toggle{title="Details" level=2}\nBody.\n:::')).toBe(':::toggle{title=Details level=2}\nBody.\n:::');
  });

  it('round-trips inline mentions, dates, colours and maths', () => {
    const md = 'Ask @[Ada](ada@example.com) by @date(2026-12-20) about :color[red]{color=red}, :hl[green]{color=green}, ==yellow== and $x^2$.';
    expect(roundTrip(md)).toBe(md);
  });

  it('leaves prices alone rather than reading them as maths', () => {
    const doc = markdownToDoc('It costs $5 and $10 a month.');
    expect(JSON.stringify(doc)).not.toContain('inlineMath');
  });

  it('reads emoji shortcodes as the emoji, and leaves unknown ones as typed', () => {
    expect(roundTrip('Ship it :rocket: at 10:30:00 :notacode:')).toBe('Ship it 🚀 at 10:30:00 :notacode:');
  });

  it('keeps an image’s size and alignment through ::image', () => {
    const md = '::image{src=/api/assets/ast_img1 alt=Chart caption="By month" width=480 align=center}';
    expect(roundTrip(md)).toBe(md);
    expect(roundTrip('![Plain](https://example.com/a.png)')).toBe('![Plain](https://example.com/a.png)');
  });
});

describe('sanitizing new blocks', () => {
  const clean = (doc: JSONContent) => sanitizeDoc(doc);
  const docOf = (...content: JSONContent[]): JSONContent => ({ type: 'doc', content });

  it('turns an embed from an unknown host into a bookmark, and drops a script URL', () => {
    const { doc, report } = clean(
      docOf(
        { type: 'embed', attrs: { url: 'https://evil.example/frame' } },
        { type: 'embed', attrs: { url: 'javascript:alert(1)' } },
      ),
    );
    expect(doc.content?.map((b) => b.type)).toEqual(['bookmark']);
    expect(report.droppedBlocks).toBe(1);
  });

  it('drops media from other schemes, and links to malformed ids', () => {
    const { doc } = clean(
      docOf(
        { type: 'video', attrs: { src: 'http://insecure.example/v.mp4' } },
        { type: 'file', attrs: { src: '/api/assets/ast_ok12' } },
        { type: 'docLink', attrs: { id: '../../etc' } },
        { type: 'artifactEmbed', attrs: { id: 'art_good1234', slug: '"><script>' } },
      ),
    );
    expect(doc.content?.map((b) => [b.type, b.attrs?.slug ?? null])).toEqual([
      ['file', null],
      ['artifactEmbed', null],
    ]);
  });

  it('keeps a container valid when everything inside it was dropped', () => {
    const { doc } = clean(docOf({ type: 'callout', attrs: {}, content: [{ type: 'bookmark', attrs: { url: 'data:x' } }] }));
    expect(doc.content?.[0]?.content).toEqual([{ type: 'paragraph' }]);
  });

  it('turns a malformed mention into plain text', () => {
    const { doc } = clean(docOf({ type: 'paragraph', content: [{ type: 'mention', attrs: { name: 'Bob', email: 'not an email' } }] }));
    expect(doc.content?.[0]?.content).toEqual([{ type: 'text', text: '@Bob' }]);
  });
});

describe('embeds', () => {
  it('builds embed URLs only on provider hosts', () => {
    expect(embedFor('https://www.youtube.com/watch?v=dQw4w9WgXcQ')?.src).toBe('https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ');
    expect(embedFor('https://vimeo.com/76979871')?.src).toBe('https://player.vimeo.com/video/76979871');
    expect(embedFor('https://www.loom.com/share/0123456789abcdef0123')?.provider).toBe('Loom');
    expect(embedFor('https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOpQrStUvWxYz/edit')?.src).toContain('/preview');
    expect(embedFor('https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC')?.src).toContain('/embed/track/');
    expect(embedFor('https://youtube.com.evil.example/watch?v=x')).toBeNull();
    expect(embedFor('javascript:alert(1)')).toBeNull();
  });
});

describe('rendering to HTML', () => {
  const resolve = (id: string) => (id === 'art_linked12' ? { slug: 'slugslug12', title: 'Linked doc' } : null);

  it('renders blocks with anchors, and only allowlisted markup', () => {
    const html = docToHtml(
      markdownToDoc(
        [
          '# Title',
          ':::callout{emoji=💡 color=blue}\nTip <script>alert(1)</script>\n:::',
          '::doc{id=art_linked12}',
          '::embed{url="https://youtu.be/dQw4w9WgXcQ"}',
          '```ts\nconst a = 1;\n```',
          '$$\nx^2\n$$',
          '[bad](javascript:alert(1)) and [good](https://example.com)',
        ].join('\n\n'),
      ),
      { resolve },
    );
    expect(html).toMatch(/<h1 id="b-[0-9a-z]+">Title<\/h1>/);
    expect(html).toContain('class="oa-callout"');
    expect(html).not.toContain('<script>');
    expect(html).toContain('href="/a/slugslug12"');
    expect(html).toContain('Linked doc');
    expect(html).toContain('https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ');
    expect(html).toContain('sandbox=');
    expect(html).toContain('hljs-keyword');
    expect(html).toContain('class="katex');
    expect(html).not.toContain('javascript:');
    expect(html).toContain('href="https://example.com"');
  });

  it('lists headings for contents and ::toc, toggle headings included', () => {
    const doc = markdownToDoc('# A\n\n## B\n\n:::toggle{title=C level=3}\nx\n:::\n\n::toc');
    expect(headingsOf(doc).map((h) => [h.level, h.text])).toEqual([
      [1, 'A'],
      [2, 'B'],
      [3, 'C'],
    ]);
    expect(docToHtml(doc)).toContain('<nav class="oa-toc"');
  });

  it('finds linked and sub-page ids', () => {
    const doc = markdownToDoc('::doc{id=art_aaaa1111}\n\n::page{id=art_bbbb2222}\n\n::artifact{id=art_cccc3333}');
    expect(linkedIdsOf(doc).sort()).toEqual(['art_aaaa1111', 'art_bbbb2222', 'art_cccc3333']);
    expect(subPageIdsOf(doc)).toEqual(['art_bbbb2222']);
  });
});

describe('emoji search', () => {
  it('finds by shortcode prefix first', () => {
    expect(searchEmoji('rocke')[0]?.emoji).toBe('🚀');
  });
});
