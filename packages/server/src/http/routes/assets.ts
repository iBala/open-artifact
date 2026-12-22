/**
 * Uploading and serving files used by artifacts.
 *
 * Uploading needs edit access to the artifact, because a file only exists to
 * be placed in it. Reading a file needs view access to the artifact it belongs
 * to, checked on every request, so unsharing an artifact unshares its files.
 */

import type { Hono } from 'hono';
import type { AppContext, AppEnv } from '../app.js';
import { requireUser, currentUser, callerOf } from '../session.js';
import { readBytesWithin } from '../body.js';
import { canAccess, requireAccess } from '../../artifacts/access.js';
import { DOWNLOAD_TYPE, contentDisposition } from '../../assets/service.js';
import { readerFacts } from '../reader-pass.js';
import { contentFor, driverFor } from '../../types/registry.js';

export function registerAssetRoutes(app: Hono<AppEnv>, context: AppContext): void {
  const { assets, artifacts, sharing, rateLimiter, config } = context;

  const uploadLimit = rateLimiter.middleware({
    by: 'user',
    bucket: 'upload',
    // Uploads come in bursts (a paste of several images), so allow a few per publish.
    limit: config.limits.publishesPerHour * 5,
    windowSeconds: 3600,
  });

  /**
   * Upload a file to an artifact. The body is the raw bytes; the file's name,
   * if any, comes in ?filename=. The type is worked out from the bytes.
   */
  app.post('/api/artifacts/:id/assets', requireUser, uploadLimit, async (c) => {
    const user = currentUser(c);
    const artifact = artifacts.get(c.req.param('id'));
    requireAccess(callerOf(c), sharing.accessFactsFor(artifact), 'edit');
    // A locked page takes no changes from anybody, files included.
    if (driverFor(artifact.type).pages) context.pages.requireUnlocked(artifact.id);

    const bytes = await readBytesWithin(c.req.raw, assets.maxBytes);
    // Billed to the owner, whose storage the artifact lives in.
    artifacts.requireStorage(artifact.ownerId, bytes.byteLength);

    const asset = await assets.upload({
      artifactId: artifact.id,
      uploadedByUserId: user.id,
      bytes,
      filename: c.req.query('filename') ?? null,
    });
    return c.json(asset, 201);
  });

  /** The files on an artifact, for anybody who can open it. */
  app.get('/api/artifacts/:id/assets', (c) => {
    const artifact = artifacts.get(c.req.param('id'));
    const facts = readerFacts(c, context, artifact);
    requireAccess(callerOf(c), facts, 'view');
    const files = assets.listFor(artifact.id);
    if (canAccess(callerOf(c), facts, 'comment') || !driverFor(artifact.type).viewerContent) return c.json({ assets: files });
    // Only the files in what this reader may see: not a skipped slide's pictures.
    const shown = contentFor(artifact, false);
    return c.json({ assets: files.filter((file) => shown.includes(file.id)) });
  });

  app.get('/api/assets/:id', async (c) => {
    const row = assets.row(c.req.param('id'));
    const artifact = artifacts.get(row.artifactId);
    requireAccess(callerOf(c), readerFacts(c, context, artifact), 'view');

    // The bytes never change for an id, but access can, so a shared cache must
    // not hold them and the browser revalidates by hash.
    const etag = `"${row.sha256}"`;
    if (c.req.header('if-none-match') === etag) return c.body(null, 304);

    const bytes = await assets.bytesOf(row);
    const disposition = contentDisposition(row.contentType === DOWNLOAD_TYPE ? 'attachment' : 'inline', row.filename);

    // A standalone ArrayBuffer of exactly these bytes, whatever buffer they sit in.
    const body = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
    return c.body(body, 200, {
      'Content-Type': row.contentType,
      'Content-Length': String(bytes.byteLength),
      'Content-Disposition': disposition,
      'Cache-Control': 'private, no-cache',
      ETag: etag,
      'X-Content-Type-Options': 'nosniff',
      // Even an inline file is inert: opened on its own it can run nothing.
      'Content-Security-Policy': "default-src 'none'; img-src 'self'; media-src 'self'; sandbox",
      'Cross-Origin-Resource-Policy': 'same-origin',
    });
  });
}
