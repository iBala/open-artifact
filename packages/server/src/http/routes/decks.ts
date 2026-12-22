/**
 * Decks over REST: the twin of every deck MCP tool, under /api/v1/decks, with
 * the same names, inputs (the same Zod schemas) and errors, plus what the web
 * app needs: the whole deck, brands and personal templates.
 */

import type { Context, Hono } from 'hono';
import { z } from 'zod';
import type { AppContext, AppEnv } from '../app.js';
import { callerOf, currentCaller, requireUser } from '../session.js';
import { readBytesWithin, readJsonObject } from '../body.js';
import { parseInput } from '../../schema/zod.js';
import { ApiError } from '../../errors.js';
import { DECK_INPUTS } from '../../decks/inputs.js';
import { deckComposerOf, decksOf } from '../../decks/index.js';
import { readerFacts } from '../reader-pass.js';
import { canAccess } from '../../artifacts/access.js';

const BODY_CAP = 6 * 1024 * 1024;
const BRAND_BODY = z.object({ brand_id: z.string().min(1) });
const TEMPLATE_BODY = z.object({ title: z.string().trim().min(1).max(300).optional(), description: z.string().trim().max(500).optional() });
export const DECK_ROUTE_BODIES = { brand: BRAND_BODY, template: TEMPLATE_BODY };

export function registerDeckRoutes(app: Hono<AppEnv>, context: AppContext): void {
  const decks = decksOf(context);
  const { rateLimiter, config } = context;
  const writeLimit = rateLimiter.middleware({ by: 'user', bucket: 'publish', limit: config.limits.publishesPerHour, windowSeconds: 3600 });
  // An editor's own saves over REST (suggestions, uploads) come in bursts.
  const uploadLimit = rateLimiter.middleware({ by: 'user', bucket: 'upload', limit: config.limits.publishesPerHour * 5, windowSeconds: 3600 });
  const body = (c: Context<AppEnv>) => readJsonObject(c.req.raw, BODY_CAP);
  const id = (c: Context<AppEnv>) => c.req.param('id') ?? '';

  // Static paths first, so they are never read as a deck id.
  app.get('/api/v1/decks/guide', (c) => c.json(decks.guide()));
  app.get('/api/v1/decks/templates', (c) => c.json(decks.listTemplates(callerOf(c))));
  app.delete('/api/v1/decks/templates/:templateId', requireUser, (c) => {
    decks.deleteTemplate(currentCaller(c), c.req.param('templateId'));
    return c.body(null, 204);
  });
  app.post('/api/v1/decks/compose', requireUser, writeLimit, async (c) => {
    const input = parseInput(DECK_INPUTS.compose_deck, { ...(await body(c)), deck: undefined }, 'The request');
    return c.json(await deckComposerOf(context).compose(currentCaller(c), input));
  });
  app.post('/api/v1/decks', requireUser, writeLimit, async (c) => {
    const input = parseInput(DECK_INPUTS.create_deck, await body(c), 'The request');
    return c.json(await decks.create(currentCaller(c), input), 201);
  });

  app.get('/api/v1/decks/:id', async (c) => {
    const slides = c.req.query('slides');
    const input = parseInput(DECK_INPUTS.read_deck, { deck: id(c), ...(slides ? { slides: slides.split(',') } : {}), ...(c.req.query('detail') ? { detail: c.req.query('detail') } : {}) }, 'The request');
    return c.json(await decks.read(callerOf(c), input));
  });
  /** The deck whole, for showing it. A reader let in by a verified link is let in here too. */
  app.get('/api/v1/decks/:id/state', async (c) => {
    c.header('Cache-Control', 'private, no-cache');
    const caller = callerOf(c);
    const reference = id(c);
    const artifact = context.artifacts.get(reference);
    if (artifact.type === 'deck' && !canAccess(caller, context.sharing.accessFactsFor(artifact), 'view') && canAccess(caller, readerFacts(c, context, artifact), 'view')) {
      return c.json(await decks.stateForReader(artifact));
    }
    return c.json(await decks.state(caller, reference));
  });
  app.delete('/api/v1/decks/:id', requireUser, (c) => {
    const input = parseInput(DECK_INPUTS.delete_deck, { deck: id(c), confirm: c.req.query('confirm') === 'true' ? true : undefined }, 'The request');
    return c.json(decks.delete(currentCaller(c), input));
  });
  app.post('/api/v1/decks/:id/ops', requireUser, writeLimit, async (c) => {
    const input = parseInput(DECK_INPUTS.edit_deck, { ...(await body(c)), deck: id(c) }, 'The request');
    return c.json(await decks.edit(currentCaller(c), input));
  });
  app.post('/api/v1/decks/:id/compose', requireUser, writeLimit, async (c) => {
    const input = parseInput(DECK_INPUTS.compose_deck, { ...(await body(c)), deck: id(c) }, 'The request');
    return c.json(await deckComposerOf(context).compose(currentCaller(c), input));
  });
  /** The picture's raw bytes as the body; its name, if any, in ?filename=. */
  app.post('/api/v1/decks/:id/images', requireUser, uploadLimit, async (c) => {
    const bytes = await readBytesWithin(c.req.raw, context.assets.maxBytes);
    return c.json(await decks.addImage(currentCaller(c), id(c), bytes, c.req.query('filename') ?? null), 201);
  });
  app.post('/api/v1/decks/:id/brand', requireUser, writeLimit, async (c) => {
    return c.json(await decks.applyBrand(currentCaller(c), id(c), parseInput(BRAND_BODY, await body(c), 'The request').brand_id));
  });
  app.post('/api/v1/decks/:id/template', requireUser, writeLimit, async (c) => {
    const input = parseInput(TEMPLATE_BODY, await body(c), 'The request');
    return c.json(await decks.saveTemplate(currentCaller(c), id(c), { ...(input.title ? { title: input.title } : {}), ...(input.description ? { description: input.description } : {}) }), 201);
  });

  app.get('/api/v1/decks/:id/versions', (c) => c.json(decks.listVersions(callerOf(c), { deck: id(c) })));
  app.get('/api/v1/decks/:id/versions/:version', (c) => c.json(decks.versionDeck(callerOf(c), id(c), versionOf(c.req.param('version')))));
  app.post('/api/v1/decks/:id/versions/label', requireUser, async (c) => {
    const input = parseInput(DECK_INPUTS.label_deck_version, { ...(await body(c)), deck: id(c) }, 'The request');
    return c.json(await decks.label(currentCaller(c), input));
  });
  app.post('/api/v1/decks/:id/versions/:version/restore', requireUser, writeLimit, async (c) =>
    c.json(await decks.restore(currentCaller(c), { deck: id(c), version: versionOf(c.req.param('version')) })),
  );
  app.post('/api/v1/decks/:id/duplicate', requireUser, writeLimit, async (c) => {
    const input = parseInput(DECK_INPUTS.duplicate_deck, { ...(await body(c)), deck: id(c) }, 'The request');
    return c.json(await decks.duplicate(currentCaller(c), input), 201);
  });
}

function versionOf(text: string): number {
  const version = Number(text);
  if (!Number.isInteger(version) || version < 1) throw new ApiError('validation_failed', 'version must be a whole number from 1.');
  return version;
}
