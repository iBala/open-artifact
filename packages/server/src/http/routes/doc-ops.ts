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
import { eq } from 'drizzle-orm';
import * as Y from 'yjs';
import { docToMarkdown, revisionOf, validateOpShape, yDocToDoc, type DocOp, type OpError } from '@open-artifact/doc';
import type { AppContext, AppEnv } from '../app.js';
import { requireUser, currentUser } from '../session.js';
import { readJsonObject } from '../body.js';
import { canAccess } from '../../artifacts/access.js';
import { artifactYdocs, artifacts as artifactsTable } from '../../db/schema.js';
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

  function docFor(id: string, user: Parameters<typeof canAccess>[0]) {
    const artifact = artifacts.get(id);
    const facts = sharing.accessFactsFor(artifact);
    if (!canAccess(user, facts, 'view')) throw notFound('artifact');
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
    const stored = database.db
      .select({ id: artifactYdocs.artifactId })
      .from(artifactYdocs)
      .where(eq(artifactYdocs.artifactId, artifactId))
      .get();
    if (!stored) database.db.insert(artifactYdocs).values({ artifactId, state, updatedAt: nowIso() }).run();
    return json;
  }

  app.get('/api/artifacts/:id/doc', async (c) => {
    const { artifact } = docFor(c.req.param('id'), c.get('user') ?? null);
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
    const user = currentUser(c);
    const { artifact, facts } = docFor(c.req.param('id'), user);
    const body = await readJsonObject(c.req.raw, OPS_BODY_CAP);

    const mode = body.mode ?? 'suggest';
    if (mode !== 'suggest' && mode !== 'direct') throw new ApiError('validation_failed', 'mode must be "suggest" or "direct".');
    if (!canAccess(user, facts, 'comment')) throw new ApiError('forbidden', 'You can read this doc but not change it.');
    const viaToken = (c.req.header('authorization') ?? '').startsWith('Bearer ');
    if (mode === 'direct') {
      if (!canAccess(user, facts, 'edit')) {
        throw new ApiError('forbidden', 'You can suggest changes to this doc but not edit it directly. Send the ops in suggest mode.');
      }
      if (viaToken) {
        const row = database.db
          .select({ mode: artifactsTable.aiEditMode })
          .from(artifactsTable)
          .where(eq(artifactsTable.id, artifact.id))
          .get();
        if (row?.mode !== 'direct') {
          throw new ApiError('forbidden', "This doc's owner lets agents suggest changes only. Send the ops in suggest mode.");
        }
      }
    }

    if (!Array.isArray(body.ops)) throw new ApiError('validation_failed', 'ops must be a list of ops.');
    const shapeErrors = body.ops.map((op, index) => validateOpShape(op, index)).filter((e): e is OpError => e !== null);
    if (shapeErrors.length) throw opsRefused(shapeErrors);

    const threadId = typeof body.threadId === 'string' ? body.threadId : undefined;
    if (threadId && context.comments.artifactIdFor(threadId) !== artifact.id) throw notFound('comment thread');

    await liveJson(artifact.id);
    const result = await realtime.applyOps(artifact.id, body.ops as DocOp[], {
      mode,
      author: viaToken
        ? { id: user.id, kind: 'agent', name: 'Agent' }
        : { id: user.id, kind: 'user', name: user.displayName ?? user.email },
      ...(threadId ? { threadId } : {}),
      ...(typeof body.ifRevision === 'string' ? { ifRevision: body.ifRevision } : {}),
    });
    if (!result.ok) throw opsRefused(result.errors);
    return c.json(result);
  });
}

function opsRefused(errors: OpError[]): ApiError {
  const stale = errors.some((error) => error.rule === 'stale_revision');
  return new ApiError(
    stale ? 'version_conflict' : 'validation_failed',
    `Nothing was changed. ${errors.map((error) => `${error.index >= 0 ? `op ${error.index}: ` : ''}${error.message}`).join(' ')}`,
    { errors },
  );
}
