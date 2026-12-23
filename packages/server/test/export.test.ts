import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { existsSync } from 'node:fs';
import mammoth from 'mammoth';
import { toPlainMarkdown } from '../src/export/markdown.js';
import { docToDocx, imageSize } from '../src/export/docx.js';
import { closePdfBrowser } from '../src/export/pdf.js';
import { createTestServer, signIn, jsonBody, type TestServer, type SignedInUser, type PublishedArtifact } from './helpers/server.js';

const LOCAL_CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const CHROME = process.env.CHROMIUM_PATH ?? (existsSync(LOCAL_CHROME) ? LOCAL_CHROME : null);

const PIXEL = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);

const CONTENT = [
  '# Launch plan',
  '',
  'We ship **Smart Reorder** on *Monday*. Read the [brief](https://example.com/brief).',
  '',
  '## Steps',
  '',
  '1. Freeze the release',
  '2. Tell support',
  '',
  '- [x] Write notes',
  '- [ ] Record demo',
  '',
  '| Owner | Task |',
  '| --- | --- |',
  '| Ada | Notes |',
  '',
  '```ts',
  'const ready = true;',
  '```',
  '',
  '<script>alert(1)</script>',
  '',
].join('\n');

let server: TestServer;
let owner: SignedInUser;
let reader: SignedInUser;
let stranger: SignedInUser;
let doc: PublishedArtifact;

beforeEach(async () => {
  server = createTestServer({ SIGNUP_MODE: 'open', ...(CHROME ? { CHROMIUM_PATH: CHROME } : {}) });
  owner = await signIn(server, 'owner@example.com');
  reader = await signIn(server, 'reader@example.com');
  stranger = await signIn(server, 'stranger@example.com');
  doc = await owner.publish({ type: 'doc', content: CONTENT });
  await owner.as(`/api/artifacts/${doc.id}/sharing/people`, jsonBody({ email: 'reader@example.com' }));
});

afterEach(() => server.close());

const exportAs = (who: SignedInUser | null, query: string) =>
  who ? who.as(`/api/artifacts/${doc.id}/export?${query}`) : server.request(`/api/artifacts/${doc.id}/export?${query}`);

describe('export', () => {
  it('gives Markdown as a download', async () => {
    const response = await exportAs(owner, 'format=md');
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/markdown');
    expect(response.headers.get('content-disposition')).toContain('filename="Launch plan.md"');
    const text = await response.text();
    expect(text).toContain('# Launch plan');
    expect(text).toContain('- [x] Write notes');
    expect(text).toContain('| Ada | Notes |');
  });

  it('gives standalone HTML with nothing unsafe in it', async () => {
    const response = await exportAs(owner, 'format=html');
    expect(response.headers.get('content-type')).toContain('text/html');
    const html = await response.text();
    expect(html).toMatch(/^<!DOCTYPE html>/);
    expect(html).toContain('<title>Launch plan</title>');
    expect(html).toContain('<h1');
    expect(html).toContain('<table>');
    expect(html).toContain('href="https://example.com/brief"');
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('alert(1)</script>');
  });

  it('inlines the doc\'s own images in HTML, and never fetches others', async () => {
    const upload = await owner.as(`/api/artifacts/${doc.id}/assets?filename=pixel.png`, {
      method: 'POST',
      headers: { 'content-type': 'image/png' },
      body: new Uint8Array(PIXEL),
    });
    const asset = (await upload.json()) as { url: string };
    const other = await stranger.publish({ type: 'doc', content: '# Theirs' });
    const theirs = await stranger.as(`/api/artifacts/${other.id}/assets?filename=x.png`, {
      method: 'POST',
      headers: { 'content-type': 'image/png' },
      body: new Uint8Array(PIXEL),
    });
    const theirAsset = (await theirs.json()) as { url: string };
    const current = (await (await owner.as(`/api/artifacts/${doc.id}`)).json()) as { version: number };
    await owner.as(`/api/artifacts/${doc.id}`, {
      ...jsonBody({ content: `${CONTENT}\n![mine](${asset.url})\n\n![theirs](${theirAsset.url})\n`, baseVersion: current.version }),
      method: 'PUT',
    });
    const html = await (await exportAs(owner, 'format=html')).text();
    expect(html).toContain('src="data:image/png;base64,');
    expect(html).toContain(`src="${theirAsset.url}"`);
  });

  it('gives a Word file that Word can read back', async () => {
    const response = await exportAs(owner, 'format=docx');
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('wordprocessingml');
    const bytes = Buffer.from(await response.arrayBuffer());
    const { value: html } = await mammoth.convertToHtml({ buffer: bytes });
    expect(html).toContain('<h1>Launch plan</h1>');
    expect(html).toContain('<h2>Steps</h2>');
    expect(html).toContain('<strong>Smart Reorder</strong>');
    expect(html).toContain('<a href="https://example.com/brief">');
    expect(html).toMatch(/<ol><li>Freeze the release<\/li><li>Tell support<\/li><\/ol>/);
    expect(html).toContain('<table>');
    expect(html).toContain('const ready = true;');
  });

  it('can keep or drop Open Artifact directives in Markdown', async () => {
    const current = (await (await owner.as(`/api/artifacts/${doc.id}`)).json()) as { version: number };
    await owner.as(`/api/artifacts/${doc.id}`, {
      ...jsonBody({ content: '# Notes\n\n:::callout{emoji="💡"}\nRemember this.\n:::\n\n::toc\n', baseVersion: current.version }),
      method: 'PUT',
    });
    const plain = await (await exportAs(owner, 'format=md')).text();
    expect(plain).not.toContain(':::');
    expect(plain).not.toContain('::toc');
    expect(plain).toContain('> Remember this.');
    const kept = await (await exportAs(owner, 'format=md&directives=1')).text();
    expect(kept).toContain('::toc');
  });

  it('lets people the doc is shared with export it, and nobody else', async () => {
    expect((await exportAs(reader, 'format=md')).status).toBe(200);
    expect((await exportAs(stranger, 'format=md')).status).toBe(404);
    expect((await exportAs(null, 'format=md')).status).toBe(404);
  });

  it('gives no file to readers when the owner discourages copying, but still to the owner and editors', async () => {
    const editor = await signIn(server, 'editor@example.com');
    await owner.as(`/api/artifacts/${doc.id}/sharing/people`, jsonBody({ email: 'editor@example.com', role: 'editor' }));
    const set = await owner.as(`/api/artifacts/${doc.id}/sharing/verification`, {
      ...jsonBody({ blockCopy: true }),
      method: 'PUT',
    });
    expect(set.status).toBe(200);

    expect((await exportAs(reader, 'format=md')).status).toBe(403);
    expect((await exportAs(owner, 'format=md')).status).toBe(200);
    expect((await exportAs(editor, 'format=md')).status).toBe(200);
  });

  it('lets anyone export a public doc', async () => {
    await owner.as(`/api/artifacts/${doc.id}/sharing/public`, { ...jsonBody({ isPublic: true }), method: 'PUT' });
    expect((await exportAs(null, 'format=md')).status).toBe(200);
  });

  it('refuses an unknown format', async () => {
    expect((await exportAs(owner, 'format=exe')).status).toBe(400);
  });

  it.runIf(CHROME !== null)('prints a PDF', async () => {
    try {
      const response = await exportAs(owner, 'format=pdf&pageSize=Letter');
      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toBe('application/pdf');
      const bytes = Buffer.from(await response.arrayBuffer());
      expect(bytes.subarray(0, 5).toString()).toBe('%PDF-');
    } finally {
      await closePdfBrowser();
    }
  }, 60_000);

  it('says PDF is not available where there is no Chromium', async () => {
    const plain = createTestServer({ SIGNUP_MODE: 'open' });
    try {
      const formats = (await (await plain.request('/api/export/formats')).json()) as { pdf: boolean };
      expect(formats.pdf).toBe(false);
      const person = await signIn(plain, 'p@example.com');
      const mine = await person.publish({ type: 'doc', content: '# x' });
      const response = await person.as(`/api/artifacts/${mine.id}/export?format=pdf`);
      expect(response.status).toBe(400);
      expect(((await response.json()) as { error: { message: string } }).error.message).toMatch(/Print/);
    } finally {
      plain.close();
    }
  });
});

describe('plain Markdown', () => {
  it('turns directives into the nearest standard Markdown and leaves code alone', () => {
    const source = [
      '# T',
      '',
      ':::callout{emoji="⚠️"}',
      'Careful.',
      ':::',
      '',
      ':::toggle{title="More"}',
      'Hidden detail.',
      ':::',
      '',
      '::embed{url="https://youtube.com/watch?v=1"}',
      '',
      'Ask @[Ada Okafor](ada@example.com) by @date(2027-01-05).',
      '',
      '```md',
      ':::callout',
      '```',
    ].join('\n');
    expect(toPlainMarkdown(source)).toBe(
      [
        '# T',
        '',
        '> ⚠️',
        '> Careful.',
        '',
        '**More**',
        '',
        'Hidden detail.',
        '',
        '[https://youtube.com/watch?v=1](https://youtube.com/watch?v=1)',
        '',
        'Ask Ada Okafor by 2027-01-05.',
        '',
        '```md',
        ':::callout',
        '```',
        '',
      ].join('\n'),
    );
  });
});

describe('image sizes', () => {
  it('reads PNG dimensions', () => {
    expect(imageSize(new Uint8Array(PIXEL))).toEqual({ type: 'png', width: 1, height: 1 });
  });

  it('treats an image claiming no size as unreadable, so Word gets no 0 or NaN size', () => {
    const zero = new Uint8Array(PIXEL);
    new DataView(zero.buffer).setUint32(16, 0);
    expect(imageSize(zero)).toBeNull();
    expect(imageSize(new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0, 0, 0, 0, 0]))).toBeNull();
  });
});

describe('plain Markdown for the rest of the doc blocks', () => {
  it('keeps media as links, doc links as titles and coloured text as text', () => {
    const source = [
      '::video{src="https://cdn.example/demo.mp4" name="Demo"}',
      '',
      '::page{id=abc title="Customer interviews"}',
      '',
      '::toc',
      '',
      'This is :color[urgent]{color=red}.',
    ].join('\n');
    expect(toPlainMarkdown(source)).toBe('[Demo](https://cdn.example/demo.mp4)\n\nCustomer interviews\n\nThis is urgent.\n');
  });
});

describe('DOCX columns and callout layout', () => {
  it('renders multi-column signature blocks as a borderless fixed-width Word table', async () => {
    const bytes = await docToDocx(
      {
        type: 'doc',
        content: [
          { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Execution' }] },
          {
            type: 'columns',
            content: [
              {
                type: 'column',
                content: [
                  { type: 'paragraph', content: [{ type: 'text', marks: [{ type: 'bold' }], text: 'LAGOM LABS PRIVATE LIMITED' }] },
                  { type: 'paragraph', content: [{ type: 'text', text: 'Name: Ravishankar Ramachandran' }] },
                ],
              },
              {
                type: 'column',
                content: [
                  { type: 'paragraph', content: [{ type: 'text', marks: [{ type: 'bold' }], text: 'Applied AI Studio' }] },
                  { type: 'paragraph', content: [{ type: 'text', text: 'Name: Balakumaran Panneerselvam' }] },
                ],
              },
            ],
          },
        ],
      },
      { title: 'Mutual NDA', loadImage: async () => null },
    );

    const html = (await mammoth.convertToHtml({ buffer: Buffer.from(bytes) })).value;
    expect(html).toContain('<table><tr><td>');
    expect(html).toContain('LAGOM LABS PRIVATE LIMITED');
    expect(html).toContain('Applied AI Studio');
    expect(html.match(/<td>/g)).toHaveLength(2);
  });
});
