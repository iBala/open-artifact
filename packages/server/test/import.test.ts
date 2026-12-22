import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  Document,
  ExternalHyperlink,
  HeadingLevel,
  ImageRun,
  Packer,
  Paragraph,
  Table,
  TableCell,
  TableRow,
  TextRun,
} from 'docx';
import { googleDocId, fetchGoogleDoc, textToMarkdown } from '../src/import/sources.js';
import { htmlToMarkdown } from '../src/import/html-to-markdown.js';
import { checkDocxArchive } from '../src/import/zip-guard.js';
import { createLimiter } from '../src/import/limit.js';
import { IMPORT_MAX_BYTES } from '../src/import/service.js';
import { createTestServer, signIn, jsonBody, type TestServer, type SignedInUser } from './helpers/server.js';

/** The smallest valid PNG: one transparent pixel. */
const PIXEL = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);

async function wordFixture(): Promise<Uint8Array> {
  const doc = new Document({
    numbering: {
      config: [{ reference: 'steps', levels: [{ level: 0, format: 'decimal', text: '%1.' }] }],
    },
    sections: [
      {
        children: [
          new Paragraph({ heading: HeadingLevel.HEADING_1, children: [new TextRun('Quarterly plan')] }),
          new Paragraph({
            children: [
              new TextRun('We will '),
              new TextRun({ text: 'ship', bold: true }),
              new TextRun(' the '),
              new TextRun({ text: 'editor', italics: true }),
              new TextRun(' and read the '),
              new ExternalHyperlink({ link: 'https://example.com/spec', children: [new TextRun('spec')] }),
              new TextRun('.'),
            ],
          }),
          new Paragraph({ heading: HeadingLevel.HEADING_2, children: [new TextRun('Goals')] }),
          new Paragraph({ text: 'Faster ordering', bullet: { level: 0 } }),
          new Paragraph({ text: 'Fewer stock-outs', bullet: { level: 0 } }),
          new Paragraph({ heading: HeadingLevel.HEADING_5, children: [new TextRun('Deep detail')] }),
          new Table({
            rows: [
              new TableRow({ children: [new TableCell({ children: [new Paragraph('Metric')] }), new TableCell({ children: [new Paragraph('Target')] })] }),
              new TableRow({ children: [new TableCell({ children: [new Paragraph('Stock-outs')] }), new TableCell({ children: [new Paragraph('4%')] })] }),
            ],
          }),
          new Paragraph({ children: [new ImageRun({ type: 'png', data: PIXEL, transformation: { width: 10, height: 10 } })] }),
        ],
      },
    ],
  });
  return new Uint8Array(await Packer.toBuffer(doc));
}

interface ImportResponse {
  artifact: { id: string; type: string; title: string; content: string; url: string };
  report: {
    source: { name: string; kind: string };
    counts: { headings: number; tables: number; images: number; links: number; words: number };
    changes: { what: string; became: string; count: number }[];
  };
}

describe('importing over HTTP', () => {
  let server: TestServer;
  let owner: SignedInUser;

  beforeEach(async () => {
    server = createTestServer({ SIGNUP_MODE: 'open', ASSETS_PATH: '' });
    owner = await signIn(server, 'owner@example.com');
  });

  afterEach(() => server.close());

  const upload = (filename: string, body: Uint8Array | string) =>
    owner.as(`/api/import?filename=${encodeURIComponent(filename)}`, {
      method: 'POST',
      headers: { 'content-type': 'application/octet-stream' },
      body: typeof body === 'string' ? body : new Uint8Array(body),
    });

  it('turns a Word file into a doc, with its image stored on the doc', async () => {
    const response = await upload('Quarterly plan.docx', await wordFixture());
    expect(response.status).toBe(201);
    const { artifact, report } = (await response.json()) as ImportResponse;
    expect(artifact.type).toBe('doc');
    expect(artifact.title).toBe('Quarterly plan');
    expect(artifact.content).toContain('# Quarterly plan');
    expect(artifact.content).toContain('**ship**');
    expect(artifact.content).toContain('*editor*');
    expect(artifact.content).toContain('[spec](https://example.com/spec)');
    expect(artifact.content).toMatch(/^- Faster ordering$/m);
    expect(artifact.content).toContain('### Deep detail');
    expect(artifact.content).toMatch(/\| Metric \| Target \|/);
    expect(artifact.content).toMatch(/!\[[^\]]*\]\(\/api\/assets\/[\w-]+\)/);
    expect(report.counts).toMatchObject({ headings: 3, tables: 1, images: 1, links: 1 });
    expect(report.changes).toContainEqual(expect.objectContaining({ what: 'Heading 5', became: 'Became Heading 3' }));

    const assets = (await (await owner.as(`/api/artifacts/${artifact.id}/assets`)).json()) as { assets: unknown[] };
    expect(assets.assets).toHaveLength(1);
  });

  it('accepts multipart form uploads into a folder', async () => {
    const folder = (await (await owner.as('/api/folders', jsonBody({ name: 'Imports' }))).json()) as { id: string };
    const form = new FormData();
    form.set('file', new File(['# Notes\n\n- [ ] Call Ada\n'], 'notes.md', { type: 'text/markdown' }));
    const response = await owner.as(`/api/import?folderId=${folder.id}`, { method: 'POST', body: form });
    expect(response.status).toBe(201);
    const { artifact } = (await response.json()) as ImportResponse;
    expect(artifact.content).toContain('- [ ] Call Ada');
    const listing = (await (await owner.as('/api/folders')).json()) as { items: { artifactId: string; folderId: string }[] };
    expect(listing.items).toContainEqual(expect.objectContaining({ artifactId: artifact.id, folderId: folder.id }));
  });

  it('refuses a multipart upload that grows past the cap without saying its length', async () => {
    const chunk = new Uint8Array(1024 * 1024);
    let sent = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent > IMPORT_MAX_BYTES + 2 * chunk.byteLength) return controller.close();
        sent += chunk.byteLength;
        controller.enqueue(chunk);
      },
    });
    const response = await owner.as('/api/import', {
      method: 'POST',
      headers: { 'content-type': 'multipart/form-data; boundary=x' },
      body,
      duplex: 'half',
    } as RequestInit);
    expect(response.status).toBe(413);
    // It stopped reading soon after the cap, not at the end of the stream.
    expect(sent).toBeLessThanOrEqual(IMPORT_MAX_BYTES + 3 * chunk.byteLength);
  });

  it('imports HTML safely', async () => {
    const response = await upload(
      'page.html',
      '<html><head><title>x</title><script>alert(1)</script></head><body><h2>Hello</h2><p onclick="x()">Hi <a href="javascript:alert(1)">there</a></p><iframe src="https://evil.example"></iframe></body></html>',
    );
    const { artifact, report } = (await response.json()) as ImportResponse;
    expect(artifact.content).toContain('## Hello');
    expect(artifact.content).toContain('Hi there');
    expect(artifact.content).not.toMatch(/script|javascript|onclick|iframe/i);
    expect(report.changes).toContainEqual(expect.objectContaining({ what: 'Embedded frame' }));
  });

  it('imports plain text as literal paragraphs, titled from the file', async () => {
    const response = await upload('ideas.txt', 'First idea\nstill first\n\n# not a heading\n\n- not a list');
    const { artifact } = (await response.json()) as ImportResponse;
    expect(artifact.title).toBe('ideas');
    expect(artifact.content).toContain('\\# not a heading');
    expect(artifact.content).toContain('\\- not a list');
  });

  it('refuses files it cannot import, and says what it can', async () => {
    const response = await upload('slides.key', 'x');
    expect(response.status).toBe(400);
    const { message } = ((await response.json()) as { error: { message: string } }).error;
    expect(message).toContain('.docx');
    expect(message).toContain('.pptx');
  });

  it('says plainly when .doc needs LibreOffice', async () => {
    const response = await upload('old.doc', 'not really a doc');
    expect(response.status).toBe(400);
    expect(((await response.json()) as { error: { message: string } }).error.message).toMatch(/\.docx/);
  });

  it('refuses a damaged Word file and leaves nothing behind', async () => {
    const response = await upload('broken.docx', 'PK\u0003\u0004 not really');
    expect(response.status).toBe(400);
    const list = (await (await owner.as('/api/artifacts')).json()) as { artifacts: unknown[] };
    expect(list.artifacts).toHaveLength(0);
  });

  it('needs a person', async () => {
    const response = await server.request('/api/import?filename=a.md', { method: 'POST', body: '# hi' });
    expect(response.status).toBe(401);
  });

  it('refuses a link that is not a Google Doc', async () => {
    const response = await owner.as('/api/import/google-doc', jsonBody({ url: 'http://169.254.169.254/latest/meta-data' }));
    expect(response.status).toBe(400);
  });
});

describe('Google Docs links', () => {
  const ID = '1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789';

  it('accepts the shapes Google uses', () => {
    for (const url of [
      `https://docs.google.com/document/d/${ID}/edit`,
      `https://docs.google.com/document/d/${ID}/edit?usp=sharing`,
      `https://docs.google.com/document/d/${ID}`,
      `https://docs.google.com/document/u/0/d/${ID}/edit#heading=h.1`,
      `  https://docs.google.com/document/d/${ID}/view  `,
    ]) {
      expect(googleDocId(url)).toBe(ID);
    }
  });

  it('refuses anything that could send the server somewhere else', () => {
    for (const url of [
      `http://docs.google.com/document/d/${ID}/edit`,
      `https://docs.google.com.evil.example/document/d/${ID}/edit`,
      `https://evil.example/docs.google.com/document/d/${ID}`,
      `https://user:pass@docs.google.com/document/d/${ID}/edit`,
      `https://docs.google.com:8443/document/d/${ID}/edit`,
      `https://docs.google.com/spreadsheets/d/${ID}/edit`,
      `https://docs.google.com/document/d/short/edit`,
      `https://docs.google.com/document/d/${ID}%2F..%2F..%2Fx/edit`,
      'file:///etc/passwd',
      'not a url',
      42,
      null,
    ]) {
      expect(() => googleDocId(url), String(url)).toThrow();
    }
  });

  it('follows only Google redirects', async () => {
    const seen: string[] = [];
    const fakeFetch = (async (input: string | URL | Request) => {
      seen.push(String(input));
      return new Response(null, { status: 302, headers: { location: 'http://10.0.0.1/steal' } });
    }) as typeof fetch;
    await expect(fetchGoogleDoc(ID, 1024, fakeFetch)).rejects.toThrow(/anyone with the link/);
    expect(seen).toEqual([`https://docs.google.com/document/d/${ID}/export?format=docx`]);
  });

  it('treats a sign-in page as a private doc', async () => {
    const fakeFetch = (async () =>
      new Response('<html>Sign in</html>', { status: 200, headers: { 'content-type': 'text/html' } })) as typeof fetch;
    await expect(fetchGoogleDoc(ID, 1024, fakeFetch)).rejects.toThrow(/anyone with the link/);
  });

  it('stops reading a doc that is too large', async () => {
    const big = new Uint8Array(4096);
    const fakeFetch = (async () =>
      new Response(big, {
        status: 200,
        headers: { 'content-type': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' },
      })) as typeof fetch;
    await expect(fetchGoogleDoc(ID, 1024, fakeFetch)).rejects.toThrow(/larger/);
  });

  it('keeps a file name with a stray % instead of failing', async () => {
    const fakeFetch = (async () =>
      new Response(new Uint8Array([0x50, 0x4b, 1, 2]), {
        status: 200,
        headers: {
          'content-type': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
          'content-disposition': "attachment; filename*=UTF-8''Growth%20100%.docx",
        },
      })) as typeof fetch;
    expect((await fetchGoogleDoc(ID, 1024, fakeFetch)).title).toBe('Growth%20100%');
  });

  it('returns the bytes and Google\'s file name', async () => {
    const fakeFetch = (async () =>
      new Response(new Uint8Array([0x50, 0x4b, 1, 2]), {
        status: 200,
        headers: {
          'content-type': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
          'content-disposition': "attachment; filename=\"Roadmap.docx\"; filename*=UTF-8''Roadmap%202027.docx",
        },
      })) as typeof fetch;
    const result = await fetchGoogleDoc(ID, 1024, fakeFetch);
    expect(result.title).toBe('Roadmap 2027');
    expect(result.bytes.byteLength).toBe(4);
  });
});

describe('Word files that unpack too large', () => {
  /** Offset of the first central directory entry in a ZIP. */
  const firstCentralEntry = (bytes: Uint8Array) => {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    for (let at = bytes.length - 22; at >= 0; at -= 1) {
      if (view.getUint32(at, true) === 0x06054b50) return view.getUint32(at + 16, true);
    }
    throw new Error('no end record');
  };

  it('passes an ordinary Word file', async () => {
    const bytes = await wordFixture();
    expect(() => checkDocxArchive(bytes)).not.toThrow();
  });

  it('refuses one whose entries claim more than the limit once unpacked', async () => {
    const bytes = new Uint8Array(await wordFixture());
    const entry = firstCentralEntry(bytes);
    new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).setUint32(entry + 24, 0x7fffffff, true);
    expect(() => checkDocxArchive(bytes)).toThrow(/unpacks to more/);
  });

  it('refuses one that claims to be tiny but really unpacks to more than the limit', async () => {
    const bytes = new Uint8Array(await wordFixture());
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    // Every directory entry now claims to unpack to one byte.
    let end = bytes.length - 22;
    while (view.getUint32(end, true) !== 0x06054b50) end -= 1;
    let at = view.getUint32(end + 16, true);
    for (let i = 0; i < view.getUint16(end + 10, true); i += 1) {
      view.setUint32(at + 24, 1, true);
      at += 46 + view.getUint16(at + 28, true) + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
    }
    const limits = { maxEntries: 5000, maxUnpackedBytes: 2048 };
    expect(() => checkDocxArchive(bytes, limits)).toThrow(/unpacks to more/);
  });

  it('refuses one with too many entries, and one that is not a ZIP at all', async () => {
    const bytes = await wordFixture();
    expect(() => checkDocxArchive(bytes, { maxEntries: 2, maxUnpackedBytes: 1e9 })).toThrow(/unpacks to more/);
    expect(() => checkDocxArchive(new Uint8Array([0x50, 0x4b, 3, 4, 0, 0]))).toThrow(/could not be read/);
  });
});

describe('the converter limit', () => {
  it('runs a few at a time, queues a few, and turns the rest away', async () => {
    const limit = createLimiter(1, 1, 'busy');
    let release!: () => void;
    const first = limit.run(() => new Promise<string>((resolve) => (release = () => resolve('one'))));
    const second = limit.run(async () => 'two');
    await expect(limit.run(async () => 'three')).rejects.toThrow('busy');
    expect(limit.load).toEqual({ running: 1, waiting: 1 });
    release();
    expect(await first).toBe('one');
    expect(await second).toBe('two');
    expect(limit.load).toEqual({ running: 0, waiting: 0 });
  });
});

describe('HTML to Markdown', () => {
  it('keeps nested lists, task lists, quotes and code', () => {
    const { markdown } = htmlToMarkdown(
      '<ul><li>One<ul><li>Inner</li></ul></li><li><input type="checkbox" checked> Done</li></ul>' +
        '<ol start="3"><li>Third</li><li>Fourth</li></ol>' +
        '<blockquote><p>Quoted</p></blockquote>' +
        '<pre><code class="language-ts">const a = 1;\nconst b = 2;</code></pre>',
    );
    expect(markdown).toContain('- One\n  - Inner');
    expect(markdown).toContain('- [x] Done');
    expect(markdown).toContain('3. Third\n4. Fourth');
    expect(markdown).toContain('> Quoted');
    expect(markdown).toContain('```ts\nconst a = 1;\nconst b = 2;\n```');
  });

  it('escapes text that would otherwise become Markdown', () => {
    const { markdown } = htmlToMarkdown('<p>1. not a list *nor bold* [nor](link)</p>');
    expect(markdown).toBe('1\\. not a list \\*nor bold\\* \\[nor\\](link)\n');
  });

  it('keeps table cells on one row and escapes pipes', () => {
    const { markdown } = htmlToMarkdown('<table><tr><th>A</th><th>B</th></tr><tr><td><p>x | y</p><p>z</p></td></tr></table>');
    expect(markdown).toBe('| A | B |\n| --- | --- |\n| x \\| y z |   |\n');
  });

  it('plain text keeps every character literally', () => {
    expect(textToMarkdown('a *b* <c>')).toBe('a \\*b\\* \\<c\\>');
  });
});

describe('numbered text that is not a list', () => {
  it('stays literal from text files too', () => {
    expect(textToMarkdown('2027. A good year')).toBe('2027\\. A good year');
  });
});
