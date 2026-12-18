/**
 * Reading and editing docs by block over plain HTTP, for agents and scripts
 * that do not speak MCP. The same rules as the MCP doc tools:
 *
 * - GET .../doc returns extended Markdown with block ids (or JSON) and the
 *   doc's revision, for anybody who can open it.
 * - POST .../ops applies a batch of ops (see @open-artifact/doc ops). Changes
 *   are suggestions unless mode is "direct". Direct needs edit access; a call
 *   made with an API token (an agent, not a person in the browser) also needs
 *   the owner to have allowed agents to edit directly.
 */

import type { Hono } from 'hono';
import * as Y from 'yjs';
import { docToMarkdown, revisionOf, yDocToDoc } from '@open-artifact/doc';
import { parseInput } from '../../schema/zod.js';
import { DOC_OPS_REQUEST } from '../../schema/requests.js';
import type { AppContext, AppEnv } from '../app.js';
import { requireUser, currentCaller, callerOf } from '../session.js';
import { readJsonObject } from '../body.js';
import { canAccess } from '../../artifacts/access.js';
import { artifactYdocs } from '../../db/schema.js';
import { ApiError, notFound } from '../../errors.js';
import { nowIso } from '../../time.js';

/** Ops bodies are Markdown snippets; a megabyte is far more than any real batch. */
const OPS_BODY_CAP = 1024 * 1024;

export function registerDocOpsRoutes(app: Hono<AppEnv>, context: AppContext): void {
  const { artifacts, sharing, realtime, rateLimiter, config, database } = context;

  const editLimit = rateLimiter.middleware({
    by: 'user',
    bucket: 'publish',
    limit: config.limits.publishesPerHour,
    windowSeconds: 3600,
  });

  function docFor(id: string, subject: Parameters<typeof canAccess>[0]) {
    const artifact = artifacts.get(id);
    const facts = sharing.accessFactsFor(artifact);
    if (!canAccess(subject, facts, 'view')) throw notFound('artifact');
    if (artifact.type !== 'doc') {
      throw new ApiError('unsupported_type', `That artifact is ${artifact.type}, not a doc. Read it with GET /api/artifacts/:id.`);
    }
    return { artifact, facts };
  }

  /** The live doc, with ids pinned in storage so a later edit finds the same ids. */
  async function liveJson(artifactId: string) {
    const { json, state } = await realtime.transact(artifactId, (document) => ({
      json: yDocToDoc(document),
      state: Buffer.from(Y.encodeStateAsUpdate(document)),
    }));
    // Two first reads can race here; whichever stores first wins.
    database.db.insert(artifactYdocs).values({ artifactId, state, updatedAt: nowIso() }).onConflictDoNothing().run();
    return json;
  }

  app.get('/api/artifacts/:id/doc', async (c) => {
    const { artifact } = docFor(c.req.param('id'), callerOf(c));
    const json = await liveJson(artifact.id);
    const revision = revisionOf(json);
    if (c.req.query('format') === 'json') return c.json({ id: artifact.id, revision, doc: json });
    return c.json({
      id: artifact.id,
      revision,
      markdown: docToMarkdown(json, {
        withIds: c.req.query('ids') !== 'false',
        suggestions: c.req.query('suggestions') === 'accept' ? 'accept' : 'reject',
      }),
    });
  });

  app.post('/api/artifacts/:id/ops', requireUser, editLimit, async (c) => {
    const caller = currentCaller(c);
    const { artifact } = docFor(c.req.param('id'), caller);
    const body = parseInput(DOC_OPS_REQUEST, await readJsonObject(c.req.raw, OPS_BODY_CAP), 'The request');
    const threadId = body.threadId ?? body.thread_id;
    if (threadId && context.comments.artifactIdFor(threadId) !== artifact.id) throw notFound('comment thread');
    const baseRevision = body.ifRevision ?? body.base_revision;

    // One pipeline for every type's ops (types/kernel.ts).
    const result = await context.kernel.applyBatch(artifact.id, caller, body.ops, {
      ...(body.mode ? { mode: body.mode } : {}),
      ...(threadId ? { thread_id: threadId } : {}),
      ...(baseRevision !== undefined ? { base_revision: baseRevision } : {}),
      ...(body.idempotency_key ? { idempotency_key: body.idempotency_key } : {}),
      ...(body.dry_run ? { dry_run: true } : {}),
    });
    // The shape this route always answered with, plus what the kernel adds.
    return c.json({ ...result, errors: [] });
  });
}
