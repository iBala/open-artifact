/**
 * Reading a verified reader's pass on the routes that serve a public link.
 *
 * Only these routes look at the pass. Everything else builds access facts
 * without it, so a link that requires verification is closed by default on
 * every path that was not deliberately opened here.
 */

import type { Context } from 'hono';
import { getCookie } from 'hono/cookie';
import type { AppContext, AppEnv } from './app.js';
import type { ArtifactAccessFacts } from '../artifacts/access.js';
import { readerCookieName } from '../artifacts/readers.js';

export function readerFacts(
  c: Context<AppEnv>,
  context: AppContext,
  artifact: { id: string; ownerId: string; isPublic: number; expiresAt: string | null },
): ArtifactAccessFacts {
  const facts = context.sharing.accessFactsFor(artifact);
  if (facts.isPublic && facts.requireVerification) {
    facts.verifiedReaderEmail = context.readers.emailForPass(
      artifact.id,
      getCookie(c, readerCookieName(artifact.id)),
    );
  }
  return facts;
}
