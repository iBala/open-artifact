import { describe, it, expect, afterEach } from 'vitest';
import { createTestServer, signIn, jsonBody, type TestServer } from './helpers/server.js';

/** Builds a minimal, standards-compliant 1-page PDF containing selectable text. */
function buildSamplePdf(text = 'Hello Open Artifact PDF'): Uint8Array {
  const escaped = text.replace(/[()\\]/g, '\\$&');
  const stream = `BT /F1 18 Tf 72 720 Td (${escaped}) Tj ET\n`;
  const objects = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>\nendobj\n',
    '4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
    `5 0 obj\n<< /Length ${Buffer.byteLength(stream, 'utf8')} >>\nstream\n${stream}endstream\nendobj\n`,
  ];

  let out = '%PDF-1.4\n';
  const offsets: number[] = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(out, 'utf8'));
    out += obj;
  }
  const xrefPos = Buffer.byteLength(out, 'utf8');
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i < offsets.length; i++) {
    out += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;
  return new Uint8Array(Buffer.from(out, 'utf8'));
}

describe('PDFs REST API & Comment Anchors (/api/v1/pdfs)', () => {
  let server: TestServer | null = null;

  afterEach(async () => {
    if (server) {
      await server.close();
      server = null;
    }
  });

  it('uploads a PDF into a folder, streams with Range + safe headers, supports text & area comments, and enforces blockCopy + rename permissions', async () => {
    server = createTestServer({ SIGNUP_MODE: 'open' });
    const alice = await signIn(server, 'alice@appliedai.club');
    const bob = await signIn(server, 'bob@appliedai.club');

    // Create a personal folder for Alice
    const folderRes = await alice.as('/api/folders', jsonBody({ name: 'Contracts' }));
    expect(folderRes.status).toBe(201);
    const folder = (await folderRes.json()) as { id: string };

    // Reject non-PDF bytes
    const badForm = new FormData();
    badForm.append('file', new File([new Uint8Array([1, 2, 3, 4])], 'not-a-pdf.pdf', { type: 'application/pdf' }));
    const badRes = await alice.as('/api/v1/pdfs', { method: 'POST', body: badForm });
    expect(badRes.status).toBe(400);

    // Upload valid PDF into the Contracts folder
    const pdfBytes = buildSamplePdf('Mutual NDA Clause 4');
    const form = new FormData();
    form.append('file', new File([pdfBytes], 'Mutual_NDA.pdf', { type: 'application/pdf' }));
    form.append('folderId', folder.id);

    const uploadRes = await alice.as('/api/v1/pdfs', { method: 'POST', body: form });
    expect(uploadRes.status, await uploadRes.clone().text()).toBe(201);
    const created = (await uploadRes.json()) as { id: string; slug: string; title: string; pageCount: number };
    expect(created.title).toBe('Mutual NDA');
    expect(created.pageCount).toBe(1);

    // Stream full file + verify security headers
    const fileRes = await alice.as(`/api/v1/pdfs/${created.id}/file`);
    expect(fileRes.status).toBe(200);
    expect(fileRes.headers.get('content-type')).toBe('application/pdf');
    expect(fileRes.headers.get('x-content-type-options')).toBe('nosniff');
    expect(fileRes.headers.get('content-security-policy')).toContain('sandbox');
    const fetchedBytes = new Uint8Array(await fileRes.arrayBuffer());
    expect(fetchedBytes.byteLength).toBe(pdfBytes.byteLength);

    // Range request returns 206 Partial Content
    const rangeRes = await alice.as(`/api/v1/pdfs/${created.id}/file`, {
      headers: { Range: 'bytes=0-15' },
    });
    expect(rangeRes.status).toBe(206);
    expect(rangeRes.headers.get('content-range')).toBe(`bytes 0-15/${pdfBytes.byteLength}`);
    expect((await rangeRes.arrayBuffer()).byteLength).toBe(16);

    // Share with Bob as commenter + enable blockCopy
    const shareRes = await alice.as(
      `/api/artifacts/${created.id}/sharing/people`,
      jsonBody({ email: 'bob@appliedai.club', role: 'commenter' }),
    );
    expect(shareRes.status).toBe(201);
    const verifyRes = await alice.as(`/api/artifacts/${created.id}/sharing/verification`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ blockCopy: true }),
    });
    expect(verifyRes.status).toBe(200);

    // Bob can view the PDF stream, but download is blocked by blockCopy
    const bobView = await bob.as(`/api/v1/pdfs/${created.id}/file`);
    expect(bobView.status).toBe(200);
    const bobDownload = await bob.as(`/api/v1/pdfs/${created.id}/file?download=1`);
    expect(bobDownload.status).toBe(403);

    // Owner can still download even with blockCopy
    const aliceDownload = await alice.as(`/api/v1/pdfs/${created.id}/file?download=1`);
    expect(aliceDownload.status).toBe(200);
    expect(aliceDownload.headers.get('content-disposition')).toContain('attachment;');

    // Bob (commenter) cannot rename; Alice (owner) can rename
    const bobRename = await bob.as(`/api/v1/pdfs/${created.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Hacked' }),
    });
    expect([403, 404]).toContain(bobRename.status);

    const aliceRename = await alice.as(`/api/v1/pdfs/${created.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Mutual NDA — Final' }),
    });
    expect(aliceRename.status).toBe(200);

    // Bob posts a text-highlight comment and an area-pin comment on page 1
    const textThreadRes = await bob.as(
      `/api/artifacts/${created.id}/comments`,
      jsonBody({
        body: 'Can we shorten this to 15 days?',
        position: {
          pdfPage: 1,
          mode: 'text',
          rects: [{ x: 0.1, y: 0.12, w: 0.4, h: 0.03 }],
          snippet: 'Mutual NDA Clause 4',
        },
      }),
    );
    expect(textThreadRes.status, await textThreadRes.clone().text()).toBe(201);

    const areaThreadRes = await bob.as(
      `/api/artifacts/${created.id}/comments`,
      jsonBody({
        body: 'Signature block needs witness line.',
        position: {
          pdfPage: 1,
          mode: 'area',
          rects: [{ x: 0.5, y: 0.7, w: 0.2, h: 0.1 }],
          snippet: 'Page 1 area',
        },
      }),
    );
    expect(areaThreadRes.status).toBe(201);

    // Out-of-range page is rejected
    const badPageRes = await bob.as(
      `/api/artifacts/${created.id}/comments`,
      jsonBody({
        body: 'Out of bounds',
        position: {
          pdfPage: 5,
          mode: 'area',
          rects: [{ x: 0.1, y: 0.1, w: 0.1, h: 0.1 }],
        },
      }),
    );
    expect(badPageRes.status).toBe(400);

    // Listing threads returns both PDF anchors intact
    const listRes = await alice.as(`/api/artifacts/${created.id}/comments`);
    expect(listRes.status).toBe(200);
    const listed = (await listRes.json()) as { threads: { anchor: { kind: string; page?: number; mode?: string } }[] };
    expect(listed.threads).toHaveLength(2);
    expect(listed.threads.map((t) => t.anchor.mode).sort()).toEqual(['area', 'text']);
    expect(listed.threads.every((t) => t.anchor.kind === 'pdf' && t.anchor.page === 1)).toBe(true);
  });
});
