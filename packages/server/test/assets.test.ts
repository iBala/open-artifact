import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sniffType, diskAssetStore } from '../src/assets/service.js';
import {
  createTestServer,
  signIn,
  jsonBody,
  type TestServer,
  type SignedInUser,
  type PublishedArtifact,
} from './helpers/server.js';

/** The smallest valid PNG: a 1x1 transparent pixel. */
const PNG = Uint8Array.from(
  Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
    'base64',
  ),
);
const SVG = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');

interface Asset {
  id: string;
  url: string;
  contentType: string;
  bytes: number;
  inline: boolean;
  filename: string | null;
}

let server: TestServer;
let owner: SignedInUser;
let artifact: PublishedArtifact;

beforeEach(async () => {
  server = createTestServer({ SIGNUP_MODE: 'open' });
  owner = await signIn(server, 'owner@example.com');
  artifact = await owner.publish({ type: 'markdown', content: '# With pictures' });
});

afterEach(() => server.close());

const upload = (as: SignedInUser, bytes: Uint8Array, filename = 'pixel.png') =>
  as.as(`/api/artifacts/${artifact.id}/assets?filename=${encodeURIComponent(filename)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream' },
    body: bytes,
  });

describe('uploading', () => {
  it('stores an image and serves it back inline, byte for byte', async () => {
    const response = await upload(owner, PNG);
    expect(response.status).toBe(201);
    const asset = (await response.json()) as Asset;
    expect(asset).toMatchObject({ contentType: 'image/png', bytes: PNG.byteLength, inline: true });

    const served = await owner.as(asset.url);
    expect(served.status).toBe(200);
    expect(served.headers.get('content-type')).toBe('image/png');
    expect(served.headers.get('content-disposition')).toContain('inline');
    expect(served.headers.get('x-content-type-options')).toBe('nosniff');
    expect(new Uint8Array(await served.arrayBuffer())).toEqual(PNG);
  });

  it('serves SVG only as a download, because it can carry script', async () => {
    const asset = (await (await upload(owner, SVG, 'logo.svg')).json()) as Asset;
    expect(asset.inline).toBe(false);

    const served = await owner.as(asset.url);
    expect(served.headers.get('content-type')).toBe('application/octet-stream');
    expect(served.headers.get('content-disposition')).toContain('attachment');
    expect(served.headers.get('content-security-policy')).toContain('sandbox');
  });

  it('keeps only the base name of what was uploaded', async () => {
    const asset = (await (await upload(owner, PNG, '../../etc/"passwd".png')).json()) as Asset;
    expect(asset.filename).toBe('passwd.png');
  });

  it('refuses an empty file', async () => {
    expect((await upload(owner, new Uint8Array())).status).toBe(400);
  });

  it('refuses anything over the size limit before storing it', async () => {
    const small = createTestServer({ SIGNUP_MODE: 'open', MAX_ASSET_BYTES: '2048' });
    try {
      const person = await signIn(small, 'person@example.com');
      const theirs = await person.publish({ type: 'markdown', content: '# Small' });
      const response = await person.as(`/api/artifacts/${theirs.id}/assets`, {
        method: 'POST',
        body: new Uint8Array(4096),
      });
      expect(response.status).toBe(413);
    } finally {
      small.close();
    }
  });

  it('counts files toward the owner’s storage', async () => {
    const tight = createTestServer({ SIGNUP_MODE: 'open', MAX_STORAGE_BYTES_PER_USER: '1100' });
    try {
      const person = await signIn(tight, 'person@example.com');
      const theirs = await person.publish({ type: 'markdown', content: '# Tight' });
      const send = () =>
        person.as(`/api/artifacts/${theirs.id}/assets`, { method: 'POST', body: new Uint8Array(1000).fill(7) });
      expect((await send()).status).toBe(201);
      expect((await send()).status).toBe(400);
    } finally {
      tight.close();
    }
  });
});

describe('who can upload and read files', () => {
  it('lets an editor upload, and stops a commenter', async () => {
    const editor = await signIn(server, 'editor@example.com');
    const commenter = await signIn(server, 'commenter@example.com');
    const share = (email: string, role: string) =>
      owner.as(`/api/artifacts/${artifact.id}/sharing/people`, jsonBody({ email, role }));
    await share('editor@example.com', 'editor');
    await share('commenter@example.com', 'commenter');

    expect((await upload(editor, PNG)).status).toBe(201);
    expect((await upload(commenter, PNG)).status).toBe(404);
  });

  it('hides a file from anybody who cannot open its artifact, and unsharing takes the file too', async () => {
    const asset = (await (await upload(owner, PNG)).json()) as Asset;
    const colleague = await signIn(server, 'colleague@example.com');

    expect((await colleague.as(asset.url)).status).toBe(404);
    expect((await server.request(asset.url)).status).toBe(404);

    await owner.as(`/api/artifacts/${artifact.id}/sharing/people`, jsonBody({ email: 'colleague@example.com' }));
    expect((await colleague.as(asset.url)).status).toBe(200);

    await owner.as(`/api/artifacts/${artifact.id}/sharing/people/colleague%40example.com`, { method: 'DELETE' });
    expect((await colleague.as(asset.url)).status).toBe(404);
  });

  it('serves a file on a public artifact to anybody', async () => {
    const asset = (await (await upload(owner, PNG)).json()) as Asset;
    await owner.as(`/api/artifacts/${artifact.id}/sharing/public`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ isPublic: true }),
    });
    expect((await server.request(asset.url)).status).toBe(200);
  });

  it('answers a repeat request for unchanged bytes with 304', async () => {
    const asset = (await (await upload(owner, PNG)).json()) as Asset;
    const first = await owner.as(asset.url);
    const etag = first.headers.get('etag') ?? '';
    const again = await owner.as(asset.url, { headers: { 'If-None-Match': etag } });
    expect(again.status).toBe(304);
  });
});

describe('the type comes from the bytes', () => {
  it('recognises common formats and downloads everything else', () => {
    expect(sniffType(PNG)).toBe('image/png');
    expect(sniffType(Uint8Array.from([0xff, 0xd8, 0xff, 0xe0]))).toBe('image/jpeg');
    expect(sniffType(new TextEncoder().encode('%PDF-1.7'))).toBe('application/pdf');
    expect(sniffType(new TextEncoder().encode('<html><script>'))).toBe('application/octet-stream');
    expect(sniffType(SVG)).toBe('application/octet-stream');
  });
});

describe('the disk store', () => {
  let root: string;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'oa-assets-'));
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it('stores the same bytes once, under their hash, and reads them back', async () => {
    const store = diskAssetStore(root);
    await store.put('ab' + 'c'.repeat(62), PNG);
    await store.put('ab' + 'c'.repeat(62), PNG);
    expect(readdirSync(join(root, 'ab'))).toEqual(['ab' + 'c'.repeat(62)]);
    expect(await store.get('ab' + 'c'.repeat(62))).toEqual(PNG);
    expect(await store.get('ff' + '0'.repeat(62))).toBeNull();
  });
});
