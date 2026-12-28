/**
 * The template gallery, starting a doc from a template, and saving a doc as a
 * personal template.
 *
 * Browsing needs nobody signed in: the gallery is the same for everyone.
 * Personal templates, filling with AI and making a doc need a person.
 */

import type { Hono } from 'hono';
import { copyLogoToDoc } from '../../brands/service.js';
import type { AppContext, AppEnv } from '../app.js';
import { requireUser, currentUser, callerOf } from '../session.js';
import { readJsonObject } from '../body.js';
import { canAccess, requireAccess } from '../../artifacts/access.js';
import { ApiError, notFound } from '../../errors.js';
import { renderMarkdown } from '../../render/markdown.js';
import { toPlainMarkdown } from '../../export/markdown.js';
import { actorOf } from '../../events/bus.js';

const BODY_CAP = 64 * 1024;

export function registerTemplateRoutes(app: Hono<AppEnv>, context: AppContext): void {
  const { templates, artifacts, sharing, folders, config, rateLimiter } = context;

  const makeLimit = rateLimiter.middleware({
    by: 'user',
    bucket: 'publish',
    limit: config.limits.publishesPerHour,
    windowSeconds: 3600,
  });
  const aiLimit = rateLimiter.middleware({ by: 'user', bucket: 'template-fill', limit: 60, windowSeconds: 3600 });

  app.get('/api/templates', (c) => {
    const user = c.get('user') ?? null;
    return c.json({
      categories: templates.categories(),
      templates: templates.list(user?.id ?? null, callerOf(c).workspace?.id),
      aiFill: templates.canFillWithAi(),
    });
  });

  app.get('/api/templates/:id', (c) => {
    const user = c.get('user') ?? null;
    return c.json(templates.get(c.req.param('id'), user?.id ?? null));
  });

  /** The template with these values filled in, as Markdown and as safe HTML for a preview. */
  app.post('/api/templates/:id/render', async (c) => {
    const user = c.get('user') ?? null;
    const body = await readJsonObject(c.req.raw, BODY_CAP);
    const markdown = templates.render(c.req.param('id'), fieldsFrom(body.fields), user?.id ?? null);
    return c.json({ markdown, html: renderMarkdown(toPlainMarkdown(markdown)) });
  });

  /** Make a doc from a template, optionally into one of your folders. */
  app.post('/api/templates/:id/use', requireUser, makeLimit, async (c) => {
    const user = currentUser(c);
    const body = await readJsonObject(c.req.raw, BODY_CAP);
    const folderId = body.folderId;
    if (folderId !== undefined && folderId !== null && typeof folderId !== 'string') {
      throw new ApiError('validation_failed', 'folderId must be one of your folder ids.');
    }
    // Checked before the doc is made, so a wrong folder id leaves no stray doc behind.
    if (typeof folderId === 'string' && !folders.list(user.id).folders.some((folder) => folder.id === folderId)) {
      throw notFound('folder');
    }
    if (body.brandId !== undefined && typeof body.brandId !== 'string') {
      throw new ApiError('validation_failed', 'brandId must be a brand id, or left out.');
    }
    // Checked before the doc is made too: a brand they cannot see leaves nothing behind.
    const brand = typeof body.brandId === 'string' ? context.brands.visible(body.brandId, user) : null;
    const created = templates.use(user.id, c.req.param('id'), fieldsFrom(body.fields), {
      workspaceId: callerOf(c).workspace?.id ?? null,
      actor: actorOf(callerOf(c)),
    });
    if (typeof folderId === 'string') folders.file(user.id, created.id, folderId);
    // A brand chosen while filling it in: its logo, colour and font. The
    // header's words came from the fields, which the brand filled.
    if (brand) {
      const logo = await copyLogoToDoc(context.assets, brand, created.id, user.id);
      const hasHeader = context.pages.info(created, user).settings.header !== null;
      context.pages.update(created.id, { settings: { font: brand.font, ...(hasHeader ? { header: { logo, color: brand.color } } : {}) } }, user);
    }
    return c.json({ ...created, url: `${config.baseUrl}/a/${created.slug}` }, 201);
  });

  /** Ask the server's AI to fill the fields from a one-line brief. */
  app.post('/api/templates/:id/fill', requireUser, aiLimit, async (c) => {
    const user = currentUser(c);
    const body = await readJsonObject(c.req.raw, BODY_CAP);
    return c.json(await templates.fillFromBrief(user.id, c.req.param('id'), body.brief));
  });

  /** Pick a template for a brief and fill it in, for the person to check. */
  app.post('/api/templates/suggest', requireUser, aiLimit, async (c) => {
    const user = currentUser(c);
    const body = await readJsonObject(c.req.raw, BODY_CAP);
    return c.json(await templates.suggest(user.id, body.brief));
  });

  app.delete('/api/templates/:id', requireUser, (c) => {
    templates.delete(currentUser(c).id, c.req.param('id'));
    return c.body(null, 204);
  });

  /** Save a doc you can open as a personal template. */
  app.post('/api/artifacts/:id/template', requireUser, async (c) => {
    const user = currentUser(c);
    const caller = callerOf(c);
    const artifact = artifacts.get(c.req.param('id'));
    const facts = sharing.accessFactsFor(artifact);
    requireAccess(caller, facts, 'view');
    if (sharing.state(artifact.id).verification.blockCopy && !canAccess(caller, facts, 'edit')) {
      throw new ApiError('forbidden', 'Copy is disabled on this artifact.');
    }
    const body = await readJsonObject(c.req.raw, BODY_CAP);
    return c.json(templates.saveFromDoc(user.id, artifact.id, body), 201);
  });
}

function fieldsFrom(value: unknown): Record<string, string> {
  if (value === undefined || value === null) return {};
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw new ApiError('validation_failed', 'fields must be an object of field keys to text.');
  }
  const out: Record<string, string> = {};
  for (const [key, given] of Object.entries(value as Record<string, unknown>)) {
    if (typeof given === 'string') out[key] = given;
    else if (typeof given === 'number') out[key] = String(given);
  }
  return out;
}
