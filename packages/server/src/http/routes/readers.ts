/**
 * Links that require email verification, from both sides.
 *
 * The owner turns verification on, limits it to domains, discourages copying,
 * sets what agents may do, and sees who has read it. A reader holding the link
 * asks for a code, types it, and gets a pass for this one artifact. Until then
 * nothing of the content leaves the server: the gate answers with the title,
 * the owner's name and the domain limit, which the link itself already implies.
 */

import type { Context, Hono } from 'hono';
import { setCookie } from 'hono/cookie';
import type { AppContext, AppEnv } from '../app.js';
import { requireUser, currentCaller } from '../session.js';
import { readJsonObject } from '../body.js';
import { requireAccess } from '../../artifacts/access.js';
import { requireEmail } from '../../auth/email-address.js';
import { SIGN_IN_CODE_MINUTES } from '../../auth/service.js';
import { readerCodeEmail } from '../../mail/templates.js';
import { readerCookieName } from '../../artifacts/readers.js';
import { ApiError, notFound } from '../../errors.js';
import { sharingChange } from './sharing.js';

const BODY_CAP = 16 * 1024;

export function registerReaderRoutes(app: Hono<AppEnv>, context: AppContext): void {
  const { artifacts, sharing, readers, auth, mailer, rateLimiter, config } = context;

  // Codes go to inboxes, so they are limited like sign-in codes are.
  const codeLimit = rateLimiter.middleware({
    by: 'ip',
    bucket: 'reader-code',
    limit: config.limits.authRequestsPerHour,
    windowSeconds: 3600,
  });

  function owned(c: Context<AppEnv>) {
    const artifact = artifacts.get(c.req.param('id') ?? '');
    requireAccess(currentCaller(c), sharing.accessFactsFor(artifact), 'manage');
    return artifact;
  }

  // --- The owner's side -----------------------------------------------------

  /** Body: any of { required, domains, blockCopy }. */
  app.put('/api/artifacts/:id/sharing/verification', requireUser, async (c) => {
    const artifact = owned(c);
    const body = await readJsonObject(c.req.raw, BODY_CAP);
    const flag = (key: string): boolean | undefined => {
      const value = body[key];
      if (value === undefined) return undefined;
      if (typeof value !== 'boolean') throw new ApiError('validation_failed', `${key} must be true or false.`);
      return value;
    };
    const settings = {
      required: flag('required'),
      blockCopy: flag('blockCopy'),
      domains: body.domains === undefined ? undefined : (body.domains as string[]),
    };
    sharingChange(context, c, artifact.id, 'verification', () => readers.updateSettings(artifact.id, settings));
    return c.json(sharing.state(artifact.id));
  });

  /** Body: { mode: 'suggest' | 'direct' }. What connected agents may do to it. */
  app.put('/api/artifacts/:id/sharing/ai', requireUser, async (c) => {
    const artifact = owned(c);
    const body = await readJsonObject(c.req.raw, BODY_CAP);
    sharingChange(context, c, artifact.id, 'other', () => readers.setAiEditMode(artifact.id, body.mode));
    return c.json(sharing.state(artifact.id));
  });

  /** Who verified to read it, most recent first. */
  app.get('/api/artifacts/:id/sharing/readers', requireUser, (c) => {
    const artifact = owned(c);
    return c.json({ readers: readers.list(artifact.id) });
  });

  // --- The reader's side ----------------------------------------------------

  /** A link that requires verification, or the same 404 as anything else. */
  function gated(slug: string) {
    const artifact = artifacts.findBySlug(slug);
    if (!artifact) throw notFound();
    const facts = sharing.accessFactsFor(artifact);
    if (!facts.isPublic || !facts.requireVerification) throw notFound();
    // An expired link refuses everybody but the owner, gate or not.
    requireAccess(null, { ...facts, requireVerification: false }, 'view');
    return { artifact, facts };
  }

  /** Body: { email }. Sends a code, if the address may read it. */
  app.post('/api/artifacts/by-slug/:slug/reader/code', codeLimit, async (c) => {
    const { artifact, facts } = gated(c.req.param('slug'));
    const body = await readJsonObject(c.req.raw, BODY_CAP);
    const email = readers.requireAllowed(requireEmail(body.email), facts.verifyDomains ?? []);

    const { code } = auth.requestReaderCode(email, artifact.id);
    const owner = auth.findUserById(artifact.ownerId);
    const content = readerCodeEmail({
      code,
      title: artifact.title,
      ownerName: owner?.displayName ?? owner?.email ?? null,
      expiryMinutes: SIGN_IN_CODE_MINUTES,
    });
    await mailer.send({ to: email, subject: content.subject, text: content.text, html: content.html });
    return c.json({ sent: true, expiresInMinutes: SIGN_IN_CODE_MINUTES });
  });

  /** Body: { email, code }. Sets the reader pass for this artifact. */
  app.post('/api/artifacts/by-slug/:slug/reader/verify', codeLimit, async (c) => {
    const { artifact, facts } = gated(c.req.param('slug'));
    const body = await readJsonObject(c.req.raw, BODY_CAP);
    const email = readers.requireAllowed(requireEmail(body.email), facts.verifyDomains ?? []);
    const proven = auth.verifyReaderCode(email, typeof body.code === 'string' ? body.code : '', artifact.id);

    const pass = readers.issuePass(artifact.id, proven);
    setCookie(c, readerCookieName(artifact.id), pass.token, {
      httpOnly: true,
      secure: config.baseUrl.startsWith('https://'),
      sameSite: 'Lax',
      path: config.hosts.cookiePath,
      expires: new Date(pass.expiresAt),
    });
    return c.json({ verified: true, email: proven });
  });
}
