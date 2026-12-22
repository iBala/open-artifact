/**
 * Importing documents as new docs: a file upload, or a Google Docs link.
 *
 * A file is sent as the raw request body with its name in ?filename=, or as
 * multipart form data with a `file` field. Either way the response is the new
 * doc and a report of anything that changed on the way in.
 */

import type { Context, Hono } from 'hono';
import type { AppContext, AppEnv } from '../app.js';
import { requireUser, currentCaller, currentUser, callerOf } from '../session.js';
import { readBytesWithin, readJsonObject } from '../body.js';
import { ApiError } from '../../errors.js';
import { actorOf } from '../../events/bus.js';
import { IMPORT_MAX_BYTES } from '../../import/service.js';
import { importGoogleSlides, importMarkdownDeck, importPptx } from '../../import/deck.js';
import { googleSlidesId } from '../../import/sources.js';

export function registerImportRoutes(app: Hono<AppEnv>, context: AppContext): void {
  const { imports, config, rateLimiter } = context;

  const importLimit = rateLimiter.middleware({
    by: 'user',
    bucket: 'publish',
    limit: config.limits.publishesPerHour,
    windowSeconds: 3600,
  });

  /** PowerPoint always becomes a deck; Markdown does when asked with ?as=deck. */
  const asDeck = async (c: Context<AppEnv>, filename: string, bytes: Uint8Array, folderId: string | null) => {
    const input = { filename: (filename.split(/[\\/]/).pop() ?? filename).slice(0, 200), bytes, folderId };
    if (/\.pptx$/i.test(filename)) return withUrl(await importPptx(context, currentCaller(c), input), config.baseUrl);
    if (c.req.query('as') !== 'deck') return null;
    if (!/\.(md|markdown|txt)$/i.test(filename)) throw new ApiError('validation_failed', 'Only .pptx, .md and .txt files can become a deck.');
    return withUrl(await importMarkdownDeck(context, currentCaller(c), input), config.baseUrl);
  };

  app.post('/api/import', requireUser, importLimit, async (c) => {
    const user = currentUser(c);
    const folderId = c.req.query('folderId') || null;
    const type = c.req.header('content-type') ?? '';

    if (type.startsWith('multipart/form-data')) {
      // Read under the cap first, chunk by chunk, so a body sent without a
      // Content-Length (chunked) cannot grow past it; only then parse the form.
      const raw = await readBytesWithin(c.req.raw, IMPORT_MAX_BYTES + 64 * 1024);
      let form: FormData;
      try {
        form = await new Response(raw as Uint8Array<ArrayBuffer>, { headers: { 'content-type': type } }).formData();
      } catch {
        throw new ApiError('validation_failed', 'That upload could not be read. Send the document in a field called "file".');
      }
      const file = form.get('file');
      if (!(file instanceof File)) throw new ApiError('validation_failed', 'Send the document in a field called "file".');
      const bytes = new Uint8Array(await file.arrayBuffer());
      const deck = await asDeck(c, file.name, bytes, folderId);
      if (deck) return c.json(deck, 201);
      const result = await imports.importFile(user, { filename: file.name, bytes, folderId, workspaceId: callerOf(c).workspace?.id ?? null, actor: actorOf(callerOf(c)) });
      return c.json(withUrl(result, config.baseUrl), 201);
    }

    const filename = c.req.query('filename');
    if (!filename) throw new ApiError('validation_failed', 'Say what the file is called in ?filename=, such as ?filename=spec.docx.');
    const bytes = await readBytesWithin(c.req.raw, IMPORT_MAX_BYTES);
    const deck = await asDeck(c, filename, bytes, folderId);
    if (deck) return c.json(deck, 201);
    const result = await imports.importFile(user, { filename, bytes, folderId, workspaceId: callerOf(c).workspace?.id ?? null, actor: actorOf(callerOf(c)) });
    return c.json(withUrl(result, config.baseUrl), 201);
  });

  app.post('/api/import/google-doc', requireUser, importLimit, async (c) => {
    const user = currentUser(c);
    const body = await readJsonObject(c.req.raw, 8 * 1024);
    const folderId = typeof body.folderId === 'string' ? body.folderId : null;
    const slides = googleSlidesId(body.url);
    if (slides) return c.json(withUrl(await importGoogleSlides(context, currentCaller(c), slides, folderId), config.baseUrl), 201);
    const result = await imports.importGoogleDoc(user, { url: body.url, folderId, workspaceId: callerOf(c).workspace?.id ?? null, actor: actorOf(callerOf(c)) });
    return c.json(withUrl(result, config.baseUrl), 201);
  });
}

function withUrl<T extends { artifact: { slug: string } }>(result: T, baseUrl: string) {
  return { ...result, artifact: { ...result.artifact, url: `${baseUrl}/a/${result.artifact.slug}` } };
}
