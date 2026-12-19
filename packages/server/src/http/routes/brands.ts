/**
 * Brands (brands/service.ts) and applying one to a doc.
 *
 *   GET    /api/brands                  theirs and the shared ones, in the current workspace
 *   POST   /api/brands                  make one
 *   PATCH  /api/brands/:id              change one
 *   DELETE /api/brands/:id
 *   PUT    /api/brands/:id/logo         the logo, as the raw image bytes
 *   DELETE /api/brands/:id/logo
 *   GET    /api/brands/:id/logo
 *   POST   /api/artifacts/:id/page/brand   { brandId } applies a brand to a doc
 */

import type { Hono } from 'hono';
import type { AppContext, AppEnv } from '../app.js';
import { requireUser, currentUser, currentCaller, callerOf } from '../session.js';
import { readBytesWithin, readJsonObject } from '../body.js';
import { requireAccess } from '../../artifacts/access.js';
import { ApiError } from '../../errors.js';
import { driverFor } from '../../types/registry.js';
import { MAX_LOGO_BYTES, copyLogoToDoc } from '../../brands/service.js';

const BODY_CAP = 16 * 1024;

export function registerBrandRoutes(app: Hono<AppEnv>, context: AppContext): void {
  const { brands, artifacts, sharing, pages, assets, workspaces } = context;

  /** The workspace the caller is working in: a brand is made and listed there. */
  const workspaceOf = (c: Parameters<typeof callerOf>[0]) =>
    callerOf(c).workspace?.id ?? workspaces.defaultWorkspace().id;

  app.get('/api/brands', requireUser, (c) => c.json({ brands: brands.list(currentUser(c), workspaceOf(c)) }));

  app.post('/api/brands', requireUser, async (c) => {
    const body = await readJsonObject(c.req.raw, BODY_CAP);
    return c.json(brands.create(currentUser(c), workspaceOf(c), body), 201);
  });

  app.patch('/api/brands/:id', requireUser, async (c) => {
    const body = await readJsonObject(c.req.raw, BODY_CAP);
    return c.json(brands.update(c.req.param('id'), currentUser(c), body));
  });

  app.delete('/api/brands/:id', requireUser, (c) => {
    brands.delete(c.req.param('id'), currentUser(c));
    return c.body(null, 204);
  });

  app.put('/api/brands/:id/logo', requireUser, async (c) => {
    const bytes = await readBytesWithin(c.req.raw, MAX_LOGO_BYTES);
    return c.json(brands.setLogo(c.req.param('id'), currentUser(c), bytes));
  });

  app.delete('/api/brands/:id/logo', requireUser, (c) => c.json(brands.setLogo(c.req.param('id'), currentUser(c), null)));

  app.get('/api/brands/:id/logo', requireUser, (c) => {
    const logo = brands.logo(c.req.param('id'), currentUser(c));
    if (c.req.header('if-none-match') === logo.etag) return c.body(null, 304);
    const body = logo.bytes.buffer.slice(logo.bytes.byteOffset, logo.bytes.byteOffset + logo.bytes.byteLength) as ArrayBuffer;
    return c.body(body, 200, {
      'Content-Type': logo.contentType,
      'Content-Length': String(logo.bytes.byteLength),
      'Cache-Control': 'private, max-age=31536000, immutable',
      ETag: logo.etag,
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'Cross-Origin-Resource-Policy': 'same-origin',
    });
  });

  /**
   * Applies a brand: the printed-page layout, its letterhead header, footer,
   * font and watermark. The logo is copied onto the doc, so it is served and
   * exported under the doc's own access rules.
   */
  app.post('/api/artifacts/:id/page/brand', requireUser, async (c) => {
    const artifact = artifacts.get(c.req.param('id'));
    requireAccess(currentCaller(c), sharing.accessFactsFor(artifact), 'edit');
    if (!driverFor(artifact.type).pages) throw new ApiError('unsupported_type', 'Only a doc can carry a brand.');
    pages.requireUnlocked(artifact.id);
    const body = await readJsonObject(c.req.raw, BODY_CAP);
    if (typeof body.brandId !== 'string') throw new ApiError('validation_failed', 'Send { "brandId": "brd_..." }.');
    const user = currentUser(c);
    const brand = brands.visible(body.brandId, user);

    const logo = await copyLogoToDoc(assets, brand, artifact.id, user.id);
    return c.json(pages.update(artifact.id, { settings: brands.designFor(brand, logo) }, user));
  });
}
