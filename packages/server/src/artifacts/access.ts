/**
 * Who may do what to an artifact.
 *
 * One function answers this for the whole product. Every route, the viewer, the
 * CLI and the skill come through here. Scattering "is this shared with them?"
 * checks across handlers is how one of them ends up missing, and the one that
 * ends up missing is the one that leaks.
 *
 * The rules, in full:
 *
 *   The owner can do anything.
 *   Somebody the artifact is shared with, by address or by their domain, gets
 *     the role of that share: a viewer reads, a commenter also comments, an
 *     editor also edits the content live. With both an address share and a
 *     domain share, the stronger role wins.
 *   Anybody at all can read a public artifact, unless the owner requires email
 *     verification: then only somebody who proved their address (by a code, or
 *     by being signed in) and, if the owner named domains, whose address is at
 *     one of them. Everybody else is told to verify, and is sent nothing else.
 *   Nobody but the owner can ever change sharing, delete, or replace the
 *     content wholesale through the API.
 *   Once the link expires, everybody but the owner loses all of the above.
 *
 * The one that surprises people: commenting on a public artifact needs an
 * explicit share. Public means the world can read it, and a comment box open to
 * the world is a different product with different problems.
 */

import type { UserRow } from '../db/schema.js';
import { isExpired, strongerRole, DEFAULT_SHARE_ROLE, type ShareRole } from '@open-artifact/shared';
import { notFound, linkExpired, ApiError } from '../errors.js';
import { nowIso } from '../time.js';
import { domainOf } from '../auth/email-address.js';

/** What somebody is trying to do. */
export type ArtifactAction =
  /** Read the artifact and its content. */
  | 'view'
  /** Add or reply to comments on it. */
  | 'comment'
  /** Edit the content in place, in the live editor. Owner or an editor share. */
  | 'edit'
  /** Change the content, the sharing, or delete it. Owner only, always. */
  | 'manage';

/** Whoever is asking. Null means nobody is signed in. */
export type Principal = UserRow | null;

/** What the artifact says about who can reach it. */
export interface ArtifactAccessFacts {
  ownerId: string;
  isPublic: boolean;
  /** Lowercased addresses this artifact is shared with. */
  sharedEmails: string[];
  /** Lowercased domains this artifact is shared with. */
  sharedDomains: string[];
  /** When everybody but the owner loses access. Null means never. */
  expiresAt: string | null;
  /**
   * The role each share carries, keyed like sharedEmails and sharedDomains. A
   * share missing from here is a commenter, which is what every share meant
   * before roles existed.
   */
  roles?: { emails?: Record<string, ShareRole>; domains?: Record<string, ShareRole> };
  /** A public link that needs the reader to verify their email first. */
  requireVerification?: boolean;
  /** Lowercased domains a verified reader must be at. Empty or absent: any. */
  verifyDomains?: string[];
  /**
   * The address a reader proved with a code for this artifact, from their
   * reader pass. Only the routes that read the pass cookie set it, so every
   * other path treats a verified-only link as closed.
   */
  verifiedReaderEmail?: string | null;
}

export type AccessReason =
  | 'owner'
  | 'shared-with-you'
  | 'shared-with-your-domain'
  | 'public'
  /** A public link that requires email verification, and the reader has not. */
  | 'needs-verification'
  | 'expired'
  | 'no-access';

/**
 * Why somebody does or does not have access. Useful for tests and for the UI.
 *
 * Expiry is applied last, and only to somebody who would otherwise have got in.
 * That ordering is the whole reason 'expired' is safe to tell people about:
 * somebody who never had access gets the same 'no-access' they always got,
 * expired link or not, so the answer never confirms that an artifact exists to
 * somebody who was never given it.
 */
export function accessReason(principal: Principal, artifact: ArtifactAccessFacts): AccessReason {
  const reason = reasonIgnoringExpiry(principal, artifact);

  // The owner is never locked out of their own document. Expiry withdraws a
  // link; it does not destroy what the link pointed at.
  if (reason === 'owner' || reason === 'no-access') return reason;

  return isExpired(artifact.expiresAt, nowIso()) ? 'expired' : reason;
}

function reasonIgnoringExpiry(principal: Principal, artifact: ArtifactAccessFacts): AccessReason {
  // A deleted account keeps nothing.
  if (principal?.deletedAt) return 'no-access';

  if (principal && principal.id === artifact.ownerId) return 'owner';

  if (principal) {
    // Only a verified address counts. Otherwise somebody could claim an address
    // they do not own and walk into everything shared with it.
    const verified = principal.emailVerified === 1;
    const email = principal.email.toLowerCase();

    if (verified && artifact.sharedEmails.includes(email)) return 'shared-with-you';
    if (verified && artifact.sharedDomains.includes(domainOf(email))) {
      return 'shared-with-your-domain';
    }
  }

  if (artifact.isPublic) {
    if (!artifact.requireVerification) return 'public';
    if (artifact.verifiedReaderEmail && isAllowedReader(artifact.verifiedReaderEmail, artifact)) return 'public';
    // A signed-in account already proved its address.
    if (principal && principal.emailVerified === 1 && isAllowedReader(principal.email, artifact)) return 'public';
    return 'needs-verification';
  }

  return 'no-access';
}

/** Whether an address may read a verified-only link, by its domain limit. */
export function isAllowedReader(email: string, artifact: Pick<ArtifactAccessFacts, 'verifyDomains'>): boolean {
  const domains = artifact.verifyDomains ?? [];
  return domains.length === 0 || domains.includes(domainOf(email.toLowerCase()));
}

/**
 * The role somebody holds through a share, or null if they hold none. The owner
 * is not a share and gets null here; callers check 'owner' first. Ignores
 * expiry, so use it only after accessReason has let them in.
 */
export function shareRoleOf(principal: Principal, artifact: ArtifactAccessFacts): ShareRole | null {
  if (!principal || principal.deletedAt || principal.emailVerified !== 1) return null;
  const email = principal.email.toLowerCase();
  const domain = domainOf(email);

  const byEmail = artifact.sharedEmails.includes(email)
    ? (artifact.roles?.emails?.[email] ?? DEFAULT_SHARE_ROLE)
    : null;
  const byDomain = artifact.sharedDomains.includes(domain)
    ? (artifact.roles?.domains?.[domain] ?? DEFAULT_SHARE_ROLE)
    : null;
  return strongerRole(byEmail, byDomain);
}

export function canAccess(
  principal: Principal,
  artifact: ArtifactAccessFacts,
  action: ArtifactAction,
): boolean {
  const reason = accessReason(principal, artifact);

  switch (action) {
    case 'manage':
      return reason === 'owner';

    case 'view':
      return reason !== 'no-access' && reason !== 'expired' && reason !== 'needs-verification';

    case 'comment':
    case 'edit': {
      if (reason === 'owner') return true;
      // A passer-by on a public artifact has no share, so no role.
      if (reason !== 'shared-with-you' && reason !== 'shared-with-your-domain') return false;
      const role = shareRoleOf(principal, artifact);
      return action === 'edit' ? role === 'editor' : role === 'commenter' || role === 'editor';
    }
  }
}

/**
 * Throws unless the action is allowed.
 *
 * The refusal is normally "no such artifact", never "you are not allowed to see
 * this one". Saying an artifact exists but is not yours confirms it exists,
 * which is exactly what a private artifact must not do. Anybody holding an id
 * they were never given gets the same answer as if they had invented it.
 *
 * An expired link is the one exception, and a deliberate one. The person is
 * holding a link somebody gave them; "no such artifact" would read as a bug in
 * the product rather than as an answer, and would send them to the owner over
 * some other channel to ask what broke. They are told it expired, and offered a
 * way to ask for it back. Nobody reaches this without having had access
 * already, because accessReason resolves them to 'no-access' otherwise.
 */
export function requireAccess(
  principal: Principal,
  artifact: ArtifactAccessFacts,
  action: ArtifactAction,
): void {
  if (canAccess(principal, artifact, action)) return;

  const reason = accessReason(principal, artifact);
  if (reason === 'expired') throw linkExpired(artifact.expiresAt);
  // The link is public, so saying it exists gives nothing away. What it holds
  // stays on the server until the reader verifies.
  if (reason === 'needs-verification') throw verificationRequired(artifact);

  throw notFound();
}

function verificationRequired(artifact: ArtifactAccessFacts): ApiError {
  return new ApiError('forbidden', 'Confirm your email address to read this.', {
    verification: 'required',
    domains: artifact.verifyDomains ?? [],
  });
}
