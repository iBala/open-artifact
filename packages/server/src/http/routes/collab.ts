/**
 * Collaboration on docs beyond the comment basics: the server's AI (Ask AI in
 * the editor, @AI in threads, and the admin settings behind it), handing a
 * thread to a person's agent, reactions, suggestions sent as ops, and version
 * history.
 */

import type { Hono } from 'hono';
import { applyOps, docToMarkdown, type DocOp } from '@open-artifact/doc';
import type { AppContext, AppEnv } from '../app.js';
import { requireUser, currentUser } from '../session.js';
import { readJsonObject } from '../body.js';
import { requireAccess } from '../../artifacts/access.js';
import { ApiError, notFound } from '../../errors.js';
import { ASK_ACTIONS, ASK_SYSTEM, askPrompt, cleanAskResult } from '../../ai/prompts.js';
import type { UserRow } from '../../db/schema.js';

const BODY_CAP = 256 * 1024;
const MAX_OPS = 200;

export function registerCollabRoutes(app: Hono<AppEnv>, context: AppContext): void {
  const { artifacts, sharing, comments, ai, responder, versions, realtime, config, rateLimiter } = context;

  const aiLimit = rateLimiter.middleware({ by: 'user', bucket: 'ai', limit: 120, windowSeconds: 3600 });

  const isAdmin = (user: UserRow | undefined) =>
    !!user && config.adminEmails.includes(user.email.toLowerCase());

  function docFor(id: string, action: 'view' | 'comment' | 'edit', user: UserRow | null) {
    const artifact = artifacts.get(id);
    requireAccess(user, sharing.accessFactsFor(artifact), action);
    if (artifact.type !== 'doc') {
      throw new ApiError('unsupported_type', 'This works on docs only.');
    }
    return artifact;
  }

  // -------------------------------------------------------------------------
  // The server's AI
  // -------------------------------------------------------------------------

  /** Whether to show AI at all, and how much of today's allowance is left. */
  app.get('/api/ai/status', (c) => {
    const user = c.get('user');
    if (!user || !ai.isAvailable()) return c.json({ available: false, usedToday: 0, dailyLimit: 0, admin: isAdmin(user) });
    return c.json({ available: true, ...ai.usageFor(user.id), admin: isAdmin(user) });
  });

  /** Ask AI in the editor: one quick action or free text, on a selection. */
  app.post('/api/artifacts/:id/ai/ask', requireUser, aiLimit, async (c) => {
    const user = currentUser(c);
    const artifact = docFor(c.req.param('id'), 'comment', user);
    const body = await readJsonObject(c.req.raw, BODY_CAP);

    const action = typeof body.action === 'string' ? body.action : 'custom';
    const template = ASK_ACTIONS[action];
    if (!template) {
      throw new ApiError('validation_failed', `Unknown action. Use one of: ${Object.keys(ASK_ACTIONS).join(', ')}.`);
    }
    const prompt = typeof body.prompt === 'string' ? body.prompt.trim().slice(0, 4000) : '';
    if (action === 'custom' && !prompt) {
      throw new ApiError('validation_failed', 'Say what you would like the AI to do.');
    }
    const instruction = template
      .replace('{{prompt}}', prompt)
      .replace('{{tone}}', typeof body.tone === 'string' ? body.tone.slice(0, 60) : 'friendly')
      .replace('{{language}}', typeof body.language === 'string' ? body.language.slice(0, 60) : 'English');
    const extra = action !== 'custom' && prompt ? ` Also: ${prompt}` : '';
    const selection = typeof body.selection === 'string' ? body.selection.slice(0, 20_000) : '';

    const result = await ai.complete({
      userId: user.id,
      artifactId: artifact.id,
      feature: 'ask',
      system: ASK_SYSTEM,
      prompt: askPrompt({
        docMarkdown: docToMarkdown(realtime.readDoc(artifact.id)),
        selection,
        instruction: instruction + extra,
      }),
      maxTokens: 4096,
    });
    return c.json({ markdown: cleanAskResult(result.text) });
  });

  /** The AI settings, for admins named in ADMIN_EMAILS. Never the key itself. */
  app.get('/api/admin/ai', requireUser, (c) => {
    if (!isAdmin(currentUser(c))) throw notFound('page');
    return c.json(ai.settings.view());
  });

  app.put('/api/admin/ai', requireUser, async (c) => {
    if (!isAdmin(currentUser(c))) throw notFound('page');
    const body = await readJsonObject(c.req.raw, 16 * 1024);
    const change: Parameters<typeof ai.settings.write>[0] = {};
    if (body.apiKey === null) change.apiKey = null;
    else if (typeof body.apiKey === 'string') {
      const key = body.apiKey.trim();
      if (key.length < 20 || /\s/.test(key)) throw new ApiError('validation_failed', 'That does not look like an API key.');
      change.apiKey = key;
    }
    if (body.model !== undefined) {
      if (typeof body.model !== 'string' || !/^[a-z0-9.\-_]{3,80}$/i.test(body.model)) {
        throw new ApiError('validation_failed', 'model must be a model id, such as claude-sonnet-5-5.');
      }
      change.model = body.model;
    }
    for (const field of ['userDailyLimit', 'instanceMonthlyLimit'] as const) {
      const value = body[field];
      if (value === undefined) continue;
      if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 10_000_000) {
        throw new ApiError('validation_failed', `${field} must be a whole number from 0.`);
      }
      change[field] = value;
    }
    return c.json(ai.settings.write(change));
  });

  // -------------------------------------------------------------------------
  // Threads: asking the AI or your agent, and reactions
  // -------------------------------------------------------------------------

  /**
   * "Ask AI" on a thread: the server's AI answers in it. "Send to my agent":
   * the thread waits for the asker's connected agent, which answers over MCP.
   */
  app.post('/api/comments/threads/:threadId/ai', requireUser, aiLimit, async (c) => {
    const user = currentUser(c);
    const threadId = c.req.param('threadId');
    const artifact = artifacts.get(comments.artifactIdFor(threadId));
    requireAccess(user, sharing.accessFactsFor(artifact), 'comment');
    const body = await readJsonObject(c.req.raw, 4096);

    if (body.to === 'agent') {
      comments.setAiState(threadId, 'waiting_agent', user.id);
    } else {
      if (!ai.isAvailable()) throw new ApiError('validation_failed', 'AI is not set up on this instance.');
      if (artifact.type !== 'doc') throw new ApiError('unsupported_type', 'The AI answers comments on docs only.');
      // Already being answered: the thread shows that, and asking again changes nothing.
      responder.ask(threadId, user.id);
    }
    return c.json(comments.threadView(threadId));
  });

  app.put('/api/comments/:commentId/reactions', requireUser, async (c) => {
    const user = currentUser(c);
    const commentId = c.req.param('commentId');
    const artifact = artifacts.get(comments.artifactIdForComment(commentId));
    requireAccess(user, sharing.accessFactsFor(artifact), 'comment');
    const body = await readJsonObject(c.req.raw, 1024);
    if (typeof body.emoji !== 'string') throw new ApiError('validation_failed', 'emoji is required.');
    return c.json({ reactions: comments.react(commentId, user, body.emoji, body.on !== false) });
  });

  // -------------------------------------------------------------------------
  // Suggestions sent as ops
  // -------------------------------------------------------------------------

  /**
   * Suggests changes by block id, for anybody who may comment. They land as
   * suggestions a person with edit rights accepts or rejects; nothing changes
   * the doc directly through here.
   */
  app.post('/api/artifacts/:id/suggestions', requireUser, async (c) => {
    const user = currentUser(c);
    const artifact = docFor(c.req.param('id'), 'comment', user);
    context.pages.requireUnlocked(artifact.id);
    const body = await readJsonObject(c.req.raw, BODY_CAP);
    if (!Array.isArray(body.ops) || body.ops.length === 0 || body.ops.length > MAX_OPS) {
      throw new ApiError('validation_failed', `ops must be a list of 1 to ${MAX_OPS} edits.`);
    }
    const threadId = typeof body.threadId === 'string' ? body.threadId : undefined;
    if (threadId && comments.artifactIdFor(threadId) !== artifact.id) throw notFound('comment thread');
    const outcome = await realtime.transact(artifact.id, (document) =>
      applyOps(document, body.ops as DocOp[], {
        mode: 'suggest',
        author: { id: user.id, kind: 'user', name: user.displayName ?? user.email },
        ...(threadId ? { threadId } : {}),
      }),
    );
    if (!outcome.ok) {
      throw new ApiError('validation_failed', outcome.errors.map((error) => error.message).join(' '), {
        errors: outcome.errors,
      });
    }
    return c.json(outcome);
  });

  // -------------------------------------------------------------------------
  // Version history
  // -------------------------------------------------------------------------

  app.get('/api/artifacts/:id/versions', (c) => {
    const artifact = docFor(c.req.param('id'), 'view', c.get('user') ?? null);
    return c.json({ versions: versions.list(artifact.id) });
  });

  app.get('/api/artifacts/:id/versions/:version', (c) => {
    const artifact = docFor(c.req.param('id'), 'view', c.get('user') ?? null);
    return c.json(versions.content(artifact.id, versionParam(c.req.param('version'))));
  });

  app.get('/api/artifacts/:id/versions/:from/diff/:to', (c) => {
    const artifact = docFor(c.req.param('id'), 'view', c.get('user') ?? null);
    return c.json(
      versions.diff(artifact.id, versionParam(c.req.param('from')), versionParam(c.req.param('to'))),
    );
  });

  app.post('/api/artifacts/:id/versions', requireUser, async (c) => {
    const user = currentUser(c);
    const artifact = docFor(c.req.param('id'), 'edit', user);
    const body = await readJsonObject(c.req.raw, 4096);
    return c.json(versions.save(artifact.id, user.id, body.label), 201);
  });

  app.post('/api/artifacts/:id/versions/:version/restore', requireUser, async (c) => {
    const user = currentUser(c);
    const artifact = docFor(c.req.param('id'), 'edit', user);
    context.pages.requireUnlocked(artifact.id);
    return c.json(await versions.restore(artifact.id, versionParam(c.req.param('version')), user.id), 201);
  });
}

function versionParam(raw: string): number {
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1) throw new ApiError('validation_failed', 'A version is a whole number from 1.');
  return value;
}
