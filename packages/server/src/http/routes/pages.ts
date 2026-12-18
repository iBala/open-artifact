/**
 * A doc's place among other docs: page settings, sub-pages, backlinks, the
 * sidebar's page tree and search.
 */

import { actorOf } from '../../events/bus.js';
import type { Hono } from 'hono';
import type { AppContext, AppEnv } from '../app.js';
import { driverFor } from '../../types/registry.js';
import { requireUser, currentUser, currentCaller, callerOf } from '../session.js';
import { readJsonObject } from '../body.js';
import { requireAccess } from '../../artifacts/access.js';
import { ApiError } from '../../errors.js';
import { embedFor, isFramableEmbedSrc } from '@open-artifact/doc';
import { escapeHtml } from '../../render/escape.js';

const BODY_CAP = 16 * 1024;

export function registerPageRoutes(app: Hono<AppEnv>, context: AppContext): void {
  const { artifacts, sharing, pages, config } = context;

  app.get('/api/artifacts/:id/page', (c) => {
    const artifact = artifacts.get(c.req.param('id'));
    const viewer = c.get('user') ?? null;
    requireAccess(viewer, sharing.accessFactsFor(artifact), 'view');
    return c.json(pages.info(artifact, viewer));
  });

  app.patch('/api/artifacts/:id/page', requireUser, async (c) => {
    const artifact = artifacts.get(c.req.param('id'));
    requireAccess(currentCaller(c), sharing.accessFactsFor(artifact), 'edit');
    if (!driverFor(artifact.type).pages) throw new ApiError('unsupported_type', 'Only a doc has page settings.');
    const body = await readJsonObject(c.req.raw, BODY_CAP);
    const wasLocked = pages.isLocked(artifact.id);
    // Locking or unlocking changes who may write, so open editors reconnect
    // under it: share.changed, recorded with the change.
    const updated = context.events.atomically((record) => {
      const info = pages.update(artifact.id, body, currentUser(c));
      if (info.settings.locked !== wasLocked) record('share.changed', { artifactId: artifact.id, change: 'lock' }, actorOf(callerOf(c)));
      return info;
    });
    updated.dispatch();
    return c.json(updated.result);
  });

  app.post('/api/artifacts/:id/subpages', requireUser, async (c) => {
    const parent = artifacts.get(c.req.param('id'));
    requireAccess(currentCaller(c), sharing.accessFactsFor(parent), 'edit');
    const body = await readJsonObject(c.req.raw, BODY_CAP);
    if (body.title !== undefined && typeof body.title !== 'string') {
      throw new ApiError('validation_failed', 'title must be text.');
    }
    const child = pages.createSubPage(parent.id, currentUser(c), (body.title as string | undefined) ?? null, actorOf(callerOf(c)));
    return c.json(
      { id: child.id, slug: child.slug, title: child.title, type: child.type, icon: child.icon, url: `${config.baseUrl}/a/${child.slug}` },
      201,
    );
  });

  app.get('/api/page-tree', requireUser, (c) => c.json({ children: pages.tree(currentUser(c), callerOf(c).workspace?.id) }));

  /**
   * One embed, framed by a page of our own. The app only ever frames its own
   * origin (see web-app.ts), so a provider is reached through here, and only a
   * provider embedFor allows, at the embed URL it builds. The page runs no
   * script of its own.
   */
  app.get('/embed', (c) => {
    const target = embedFor(c.req.query('url'));
    // Checked again here, because this host goes into the page's frame-src:
    // only a provider's own https embed host may ever be named there.
    if (!target || !isFramableEmbedSrc(target.src)) return c.text('Not an embed this instance shows.', 404);
    const host = new URL(target.src).origin;
    const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="referrer" content="strict-origin-when-cross-origin"><title>${escapeHtml(target.provider)}</title><style>html,body{margin:0;height:100%;background:transparent}iframe{border:0;width:100%;height:100%;display:block}</style></head><body><iframe src="${escapeHtml(target.src)}" title="${escapeHtml(target.provider)}" sandbox="allow-scripts allow-same-origin allow-popups allow-presentation allow-forms" allow="fullscreen; encrypted-media; picture-in-picture; clipboard-write" allowfullscreen></iframe></body></html>`;
    return c.body(html, 200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy': `default-src 'none'; style-src 'unsafe-inline'; frame-src ${host}; frame-ancestors 'self'`,
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'strict-origin-when-cross-origin',
      'Cache-Control': 'public, max-age=3600',
    });
  });

  app.get('/api/search', requireUser, (c) =>
    c.json({ results: pages.search(currentUser(c), c.req.query('q') ?? '', callerOf(c).workspace?.id) }),
  );
}
