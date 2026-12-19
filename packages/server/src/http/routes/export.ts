/**
 * Downloading a doc as Markdown, HTML, Word or PDF. Anyone who can view the doc
 * can export it, including a reader who verified their email for a protected link,
 * unless the owner asked readers not to copy: then only the owner and editors can.
 */

import type { Hono } from 'hono';
import type { PageSettings } from '../../pages/service.js';
import type { AppContext, AppEnv } from '../app.js';
import { requireAccess, canAccess } from '../../artifacts/access.js';
import { ApiError } from '../../errors.js';
import { parseExportFormat } from '../../export/service.js';
import { readerFacts } from '../reader-pass.js';
import { callerOf } from '../session.js';
import { driverFor } from '../../types/registry.js';

export function registerExportRoutes(app: Hono<AppEnv>, context: AppContext): void {
  const { artifacts, exporter, rateLimiter } = context;

  const exportLimit = rateLimiter.middleware({ by: 'user', bucket: 'export', limit: 120, windowSeconds: 3600 });

  app.get('/api/export/formats', (c) =>
    c.json({ formats: ['md', 'html', 'docx', ...(exporter.canMakePdf ? ['pdf'] : [])], pdf: exporter.canMakePdf }),
  );

  app.get('/api/artifacts/:id/export', exportLimit, async (c) => {
    const artifact = artifacts.get(c.req.param('id'));
    const facts = readerFacts(c, context, artifact);
    requireAccess(callerOf(c), facts, 'view');
    // A deterrent, like the rest of "Discourage copying": a reader can still
    // copy what they see, but the app does not hand them a file.
    if (context.sharing.state(artifact.id).verification.blockCopy && !canAccess(callerOf(c), facts, 'edit')) {
      throw new ApiError('forbidden', 'The owner turned off downloads for this doc.');
    }
    if (driverFor(artifact.type).exports.length === 0) {
      throw new ApiError('unsupported_type', 'Only docs and Markdown artifacts can be exported this way.');
    }
    const format = parseExportFormat(c.req.query('format'));
    const pageSize = c.req.query('pageSize') === 'Letter' ? 'Letter' : 'A4';
    const file = await exporter.export(artifact, {
      format,
      pageSize,
      directives: c.req.query('directives') === '1' || c.req.query('directives') === 'true',
      pageNumbers: c.req.query('pageNumbers') !== '0',
      // A doc carries its letterhead, footer, watermark and font into every format.
      ...(driverFor(artifact.type).pages ? { page: pageDesignOf(context.pages.info(artifact, null).settings) } : {}),
    });
    return new Response(new Uint8Array(file.bytes) as Uint8Array<ArrayBuffer>, {
      headers: {
        'content-type': file.contentType,
        'content-disposition': `attachment; filename="${file.filename.replace(/"/g, '')}"; filename*=UTF-8''${encodeURIComponent(file.filename)}`,
        'cache-control': 'private, no-store',
        'x-content-type-options': 'nosniff',
      },
    });
  });
}

function pageDesignOf(settings: PageSettings) {
  return {
    design: { layout: settings.layout, header: settings.header, footer: settings.footer, watermark: settings.watermark },
    font: settings.font,
  };
}
