/**
 * PDFs REST API (`/api/v1/pdfs`).
 *
 *   POST  /api/v1/pdfs           upload a PDF file as a read-only artifact
 *   GET   /api/v1/pdfs/:id/file  stream raw PDF bytes (Range-enabled, safe headers)
 *   PATCH /api/v1/pdfs/:id       rename a PDF artifact
 */

import type { Hono } from 'hono';
import type { PdfManifest } from '@open-artifact/shared';
import { ApiError, notFound } from '../../errors.js';
import { publicPath } from '../base-path.js';
import { keepAll } from '../../blobs/service.js';
import { canAccess, requireAccess } from '../../artifacts/access.js';
import { requireScope } from '../../auth/caller.js';
import { parsePdfManifest, PDF_FALLBACK_TITLE } from '../../types/pdf-driver.js';
import { inspectPdf, maxPdfBytesFromEnv } from '../../pdfs/inspect.js';
import type { AppContext, AppEnv } from '../app.js';
import { callerOf, currentCaller, requireUser } from '../session.js';
import { readJsonObject } from '../body.js';

export const PDF_BLOB_KIND = 'pdf';

function cleanFilename(raw: string): string {
  const base = raw.split(/[/\\]/).pop() ?? 'document.pdf';
  const cleaned = base.replace(/[\r\n\0"]/g, '').trim();
  if (!cleaned) return 'document.pdf';
  return cleaned.toLowerCase().endsWith('.pdf') ? cleaned : `${cleaned}.pdf`;
}

function titleFromFilename(filename: string): string {
  const withoutExt = filename.replace(/\.pdf$/i, '').replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();
  return withoutExt ? withoutExt.slice(0, 300) : PDF_FALLBACK_TITLE;
}

function contentDispositionAttachment(filename: string): string {
  const ascii = filename.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  const encoded = encodeURIComponent(filename).replace(/['()*]/g, (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`);
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

export function registerPdfRoutes(app: Hono<AppEnv>, context: AppContext): void {
  const { artifacts, assets, config, folders, sharing, teamspaces } = context;
  const blobs = assets.blobs;

  blobs.registerRetention(PDF_BLOB_KIND, keepAll);

  app.post('/api/v1/pdfs', requireUser, async (c) => {
    const caller = currentCaller(c);
    requireScope(caller, 'artifacts:write');

    const maxBytes = maxPdfBytesFromEnv();
    const contentLength = Number(c.req.header('content-length') ?? '0');
    if (Number.isFinite(contentLength) && contentLength > maxBytes + 1024 * 1024) {
      const mb = Math.round(maxBytes / (1024 * 1024));
      throw new ApiError('payload_too_large', `PDF files must be ${mb} MB or smaller.`);
    }

    let form: FormData;
    try {
      form = await c.req.raw.formData();
    } catch {
      throw new ApiError('validation_failed', 'Send the PDF as multipart/form-data with a "file" field.');
    }

    const fileEntry = form.get('file');
    if (!(fileEntry instanceof File)) {
      throw new ApiError('validation_failed', 'Missing "file" field in multipart upload.');
    }

    const bytes = new Uint8Array(await fileEntry.arrayBuffer());
    const filename = cleanFilename(fileEntry.name || 'document.pdf');
    const inspected = await inspectPdf(bytes);

    const rawTitle = form.get('title');
    const explicitTitle = typeof rawTitle === 'string' && rawTitle.trim() ? rawTitle.trim().slice(0, 300) : null;
    const title = explicitTitle ?? titleFromFilename(filename);

    const rawFolderId = form.get('folderId');
    const folderId = typeof rawFolderId === 'string' && rawFolderId.trim() ? rawFolderId.trim() : null;
    const rawTeamspaceId = form.get('teamspaceId');
    const teamspaceId = typeof rawTeamspaceId === 'string' && rawTeamspaceId.trim() ? rawTeamspaceId.trim() : null;
    const rawTeamspaceFolderId = form.get('teamspaceFolderId');
    const teamspaceFolderId =
      typeof rawTeamspaceFolderId === 'string' && rawTeamspaceFolderId.trim() ? rawTeamspaceFolderId.trim() : null;

    const workspaceId = caller.workspace?.id ?? null;
    if (teamspaceId) {
      const ts = teamspaces.get(teamspaceId);
      if (workspaceId && ts.workspaceId !== workspaceId) {
        throw new ApiError('validation_failed', 'Teamspace does not belong to the active workspace.');
      }
      if (!teamspaces.canEdit(teamspaces.roleOf(ts.id, caller.user))) {
        throw new ApiError('forbidden', 'Only Teamspace editors and admins can upload PDFs here.');
      }
    }

    const sha256 = await blobs.put(bytes, 'application/pdf');
    const manifest: PdfManifest = {
      schema: 1,
      blobSha256: sha256,
      filename,
      sizeBytes: bytes.byteLength,
      pageCount: inspected.pageCount,
      hasTextLayer: inspected.hasTextLayer,
      pages: inspected.pages,
      ...(inspected.textPreview ? { textPreview: inspected.textPreview } : {}),
    };

    const created = artifacts.create({
      ownerId: caller.user.id,
      type: 'pdf',
      title,
      content: JSON.stringify(manifest),
      workspaceId,
      teamspaceId,
      teamspaceFolderId: teamspaceId ? teamspaceFolderId : null,
    });

    blobs.reference(sha256, {
      artifactId: created.id,
      kind: PDF_BLOB_KIND,
      refId: 'source',
      version: created.version,
    });

    if (folderId && !teamspaceId) {
      folders.file(caller.user.id, created.id, folderId);
    }

    return c.json(
      {
        id: created.id,
        slug: created.slug,
        url: `${config.baseUrl}${publicPath(config.basePath, `/a/${created.slug}`)}`,
        title: created.title,
        pageCount: manifest.pageCount,
        sizeBytes: manifest.sizeBytes,
      },
      201,
    );
  });

  app.get('/api/v1/pdfs/:id/file', async (c) => {
    const caller = callerOf(c);
    const artifact = artifacts.get(c.req.param('id'));
    if (artifact.type !== 'pdf') throw notFound('PDF');

    const facts = sharing.accessFactsFor(artifact);
    requireAccess(caller, facts, 'view');

    const manifest = parsePdfManifest(artifact.content);
    if (!manifest) throw notFound('PDF file');

    const isDownload = c.req.query('download') === '1';
    if (isDownload) {
      const isEditor = canAccess(caller, facts, 'edit');
      const state = sharing.state(artifact.id);
      if (state.verification.blockCopy && !isEditor) {
        throw new ApiError('forbidden', 'Downloading is disabled for this PDF.');
      }
    }

    const bytes = await blobs.get(manifest.blobSha256);
    if (!bytes) throw notFound('PDF file');

    const total = bytes.byteLength;
    const etag = `"${manifest.blobSha256}"`;
    const baseHeaders: Record<string, string> = {
      'Content-Type': 'application/pdf',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'private, max-age=3600',
      ETag: etag,
    };
    if (isDownload) {
      baseHeaders['Content-Disposition'] = contentDispositionAttachment(manifest.filename);
    }

    if (c.req.header('if-none-match') === etag && !c.req.header('range')) {
      return new Response(null, { status: 304, headers: baseHeaders });
    }

    const rangeHeader = c.req.header('range');
    if (rangeHeader && /^bytes=\d*-\d*$/i.test(rangeHeader.trim())) {
      const [rawStart, rawEnd] = rangeHeader.trim().slice(6).split('-');
      let start = rawStart ? Number.parseInt(rawStart, 10) : 0;
      let end = rawEnd ? Number.parseInt(rawEnd, 10) : total - 1;
      if (!rawStart && rawEnd) {
        const suffixLen = Number.parseInt(rawEnd, 10);
        start = Math.max(0, total - suffixLen);
        end = total - 1;
      }
      if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= total || end < start) {
        return new Response(null, {
          status: 416,
          headers: { ...baseHeaders, 'Content-Range': `bytes */${total}` },
        });
      }
      end = Math.min(end, total - 1);
      const slice = bytes.subarray(start, end + 1);
      return new Response(new Uint8Array(slice), {
        status: 206,
        headers: {
          ...baseHeaders,
          'Content-Range': `bytes ${start}-${end}/${total}`,
          'Content-Length': String(slice.byteLength),
        },
      });
    }

    return new Response(new Uint8Array(bytes), {
      status: 200,
      headers: {
        ...baseHeaders,
        'Content-Length': String(total),
      },
    });
  });

  app.patch('/api/v1/pdfs/:id', requireUser, async (c) => {
    const caller = currentCaller(c);
    requireScope(caller, 'artifacts:write');
    const artifact = artifacts.get(c.req.param('id'));
    if (artifact.type !== 'pdf') throw notFound('PDF');

    const facts = sharing.accessFactsFor(artifact);
    requireAccess(caller, facts, 'edit');

    const body = await readJsonObject(c.req.raw, 4096);
    const title = typeof body.title === 'string' ? body.title.trim().slice(0, 300) : '';
    if (!title) {
      throw new ApiError('validation_failed', 'title must be a non-empty string.');
    }

    const updated = artifacts.update(artifact.id, {
      title,
      content: artifact.content,
      baseVersion: artifact.version,
    });

    return c.json({ id: updated.id, title: updated.title, version: updated.version });
  });
}
