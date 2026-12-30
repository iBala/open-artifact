/**
 * Who an artifact is shared with.
 *
 * Sharing is by email address rather than by account, because the common case is
 * sharing with somebody who has never used this instance. The invitation waits
 * for them; when they first sign in with that verified address it attaches to
 * their account, and they find the artifact already there.
 */

import { eq, ne, and, isNull, inArray, isNotNull } from 'drizzle-orm';
import { WorkspaceService } from '../workspaces/service.js';
import { TeamspaceService, type TeamspaceRole } from '../teamspaces/service.js';
import type { Db } from '../db/index.js';
import {
  artifacts,
  artifactShares,
  artifactDomainShares,
  users,
  verifiedReads,
  readerPasses,
  folderShares,
  teamspaceFolderShares,
  type ArtifactShareRow,
} from '../db/schema.js';
import { folderGrantsFor, teamspaceFolderGrantsFor } from '../folders/grants.js';
import { newId } from '../ids.js';
import { nowIso } from '../time.js';
import { ApiError } from '../errors.js';
import { normaliseEmail, isValidEmail, domainOf } from '../auth/email-address.js';
import { isPublicEmailProvider } from './public-domains.js';
import type { ArtifactAccessFacts } from './access.js';
import {
  parseExpiry,
  expiryDeadline,
  DEFAULT_EXPIRY,
  PUBLIC_EXPIRY,
  DEFAULT_SHARE_ROLE,
  isShareRole,
  strongerRole,
  type ExpirySpec,
  type ShareRole,
} from '@open-artifact/shared';

export interface PersonShare {
  id: string;
  email: string;
  /** True until they have signed in with this address. */
  pending: boolean;
  role: ShareRole;
  createdAt: string;
}

export interface SharedArtifactSummary {
  id: string;
  slug: string;
  ownerId: string;
  ownerName: string | null;
  ownerEmail: string | null;
  type: string;
  title: string;
  currentVersion: number;
  expiresAt: string | null;
  workspaceId: string;
  createdAt: string;
  updatedAt: string;
}

export interface SharingState {
  artifactId: string;
  isPublic: boolean;
  people: PersonShare[];
  domains: { id: string; domain: string; role: ShareRole; createdAt: string }[];
  /** When everybody but the owner loses access. Null means never. */
  expiresAt: string | null;
  /** For a public link: whether readers must verify their email first. */
  verification: VerificationState;
  /** What connected agents may do to this doc: suggest, or edit directly. */
  aiEditMode: AiEditMode;
  /**
   * The artifact's workspace, and the role everybody in it gets when it is
   * shared with the whole workspace (null when it is not).
   */
  workspace: { id: string; name: string; role: ShareRole | null; allowPublic: boolean; members: number | null };
  /**
   * Shared folders this artifact sits in (where its owner filed it, and the
   * folders above that), whose access it inherits on top of its own.
   */
  sharedThroughFolders: { id: string; name: string }[];
}

export const AI_EDIT_MODES = ['suggest', 'direct'] as const;
export type AiEditMode = (typeof AI_EDIT_MODES)[number];

export interface VerificationState {
  required: boolean;
  /** Domains a reader must be at. Empty means any address. */
  domains: string[];
  /** Readers are discouraged from copying and downloading. A deterrent only. */
  blockCopy: boolean;
  /** How many people have verified to read it. */
  readerCount: number;
}

export class SharingService {
  private readonly db: Db;
  /** Membership, for the access facts and for who sharing may offer. */
  readonly workspaces: WorkspaceService;
  /** Shared Teamspaces in the sidebar, for access facts and public-link policy. */
  readonly teamspaces: TeamspaceService;
  /**
   * Why an artifact may not be made public, or null when it may. Types add
   * their own rules here: a dashboard marked sensitive is never public.
   */
  publicRefusal: ((artifactId: string) => string | null) | null = null;

  constructor(db: Db, workspaces?: WorkspaceService, teamspaces?: TeamspaceService) {
    this.db = db;
    this.workspaces = workspaces ?? new WorkspaceService(db);
    this.teamspaces = teamspaces ?? new TeamspaceService(db);
  }

  /** Everything the access decision needs, in one read. */
  accessFactsFor(artifact: {
    id: string;
    ownerId: string;
    isPublic: number;
    expiresAt: string | null;
  }): ArtifactAccessFacts {
    const people = this.db
      .select()
      .from(artifactShares)
      .where(eq(artifactShares.artifactId, artifact.id))
      .all();
    const domains = this.db
      .select()
      .from(artifactDomainShares)
      .where(eq(artifactDomainShares.artifactId, artifact.id))
      .all();
    // Read from the row, since callers pass whichever view of the artifact they hold.
    const verification = this.db
      .select({
        require: artifacts.requireVerification,
        domains: artifacts.verifyDomains,
        type: artifacts.type,
        workspaceId: artifacts.workspaceId,
        workspaceRole: artifacts.workspaceRole,
        teamspaceId: artifacts.teamspaceId,
        teamspaceFolderId: artifacts.teamspaceFolderId,
      })
      .from(artifacts)
      .where(eq(artifacts.id, artifact.id))
      .get();
    const workspaceId = verification?.workspaceId ?? this.workspaces.defaultWorkspace().id;
    const members = new Map<string, boolean>();
    const facts: ArtifactAccessFacts = {
      ownerId: artifact.ownerId,
      isPublic: artifact.isPublic === 1,
      expiresAt: artifact.expiresAt,
      requireVerification: verification?.require === 1,
      verifyDomains: parseDomains(verification?.domains ?? null),
      sharedEmails: people.map((share) => share.email),
      sharedDomains: domains.map((share) => share.domain),
      roles: {
        emails: Object.fromEntries(people.map((share) => [share.email, roleOf(share.role)])),
        domains: Object.fromEntries(domains.map((share) => [share.domain, roleOf(share.role)])),
      },
      ...(verification ? { type: verification.type } : {}),
      workspace: {
        id: workspaceId,
        // Asked at most once per person per decision.
        isMember: (userId: string) => {
          const known = members.get(userId);
          if (known !== undefined) return known;
          const answer = this.workspaces.isMemberById(workspaceId, userId);
          members.set(userId, answer);
          return answer;
        },
        role: verification?.workspaceRole ? roleOf(verification.workspaceRole) : null,
      },
    };
    const teamspaceRow = verification?.teamspaceId ? this.teamspaces.find(verification.teamspaceId) : undefined;
    const tsRoles = new Map<string, TeamspaceRole | null>();
    if (teamspaceRow) {
      facts.teamspace = {
        id: teamspaceRow.id,
        allowPublic: teamspaceRow.allowPublic === 1,
        roleFor: (userId: string) => {
          const cached = tsRoles.get(userId);
          if (cached !== undefined) return cached;
          const answer = this.teamspaces.roleOfById(teamspaceRow.id, userId);
          tsRoles.set(userId, answer);
          return answer;
        },
      };
    }
    this.inheritFromParents(artifact.id, artifact.ownerId, facts);
    this.inheritFromFolders(artifact.id, artifact.ownerId, facts);
    this.inheritFromTeamspaceFolders(verification?.teamspaceFolderId ?? null, facts);
    // Whatever the flag says, an artifact that may not be public is not read
    // as public: a dashboard marked sensitive after it was made public, by a
    // live edit or an op, closes at once (dashboards/index.ts then clears the flag).
    if (facts.isPublic && ((facts.teamspace && !facts.teamspace.allowPublic) || this.publicRefusal?.(artifact.id))) {
      facts.isPublic = false;
    }
    return facts;
  }

  /**
   * A sub-page is shared as its parent is: everyone the parent (or any doc
   * above it) is shared with reaches the sub-page with the same role, and the
   * parent's owner may edit it. An expired ancestor grants nothing. Bounded,
   * so a cycle written by mistake cannot loop.
   */
  private inheritFromParents(artifactId: string, ownerId: string, facts: ArtifactAccessFacts): void {
    const emails = facts.roles!.emails!;
    const domainRoles = facts.roles!.domains!;
    const grant = (map: Record<string, ShareRole>, list: string[], key: string, role: ShareRole) => {
      if (!(key in map)) list.push(key);
      map[key] = key in map ? (strongerRole(map[key]!, role) ?? role) : role;
    };

    const seen = new Set([artifactId]);
    let current = this.db.select({ parentId: artifacts.parentId }).from(artifacts).where(eq(artifacts.id, artifactId)).get();
    for (let depth = 0; depth < MAX_PARENT_DEPTH && current?.parentId; depth += 1) {
      const parentId = current.parentId;
      if (seen.has(parentId)) break;
      seen.add(parentId);
      const parent = this.db.select().from(artifacts).where(eq(artifacts.id, parentId)).get();
      if (!parent) break;
      const expired = parent.expiresAt !== null && parent.expiresAt <= nowIso();
      if (!expired) {
        if (parent.isPublic === 1 && parent.requireVerification !== 1) facts.isPublic = true;
        if (parent.ownerId !== ownerId) {
          const owner = this.db.select({ email: users.email }).from(users).where(eq(users.id, parent.ownerId)).get();
          if (owner) grant(emails, facts.sharedEmails, owner.email.toLowerCase(), 'editor');
        }
        for (const share of this.db.select().from(artifactShares).where(eq(artifactShares.artifactId, parent.id)).all()) {
          grant(emails, facts.sharedEmails, share.email, roleOf(share.role));
        }
        for (const share of this.db
          .select()
          .from(artifactDomainShares)
          .where(eq(artifactDomainShares.artifactId, parent.id))
          .all()) {
          grant(domainRoles, facts.sharedDomains, share.domain, roleOf(share.role));
        }
        if (parent.workspaceRole && facts.workspace && parent.workspaceId === facts.workspace.id) {
          facts.workspace.role = strongerRole(facts.workspace.role, roleOf(parent.workspaceRole));
        }
        // A parent in a shared folder passes the folder's access down too.
        this.inheritFromFolders(parent.id, parent.ownerId, facts);
      }
      current = { parentId: parent.parentId };
    }
  }

  /**
   * An artifact filed by its owner in a shared folder is shared as the folder
   * is (and as every folder above it is). Only the owner's filing counts, so a
   * folder never re-shares somebody else's artifact. A public folder makes the
   * artifact readable by link, subject to the artifact's own verification rule
   * and to publicRefusal, which runs after this.
   */
  private inheritFromFolders(artifactId: string, ownerId: string, facts: ArtifactAccessFacts): void {
    const emails = facts.roles!.emails!;
    const domainRoles = facts.roles!.domains!;
    for (const { folder, people, domains } of folderGrantsFor(this.db, artifactId, ownerId)) {
      if (folder.isPublic === 1) facts.isPublic = true;
      for (const share of people) grantRole(emails, facts.sharedEmails, share.email, roleOf(share.role));
      for (const share of domains) grantRole(domainRoles, facts.sharedDomains, share.domain, roleOf(share.role));
      if (folder.workspaceRole && facts.workspace && folder.workspaceId === facts.workspace.id) {
        facts.workspace.role = strongerRole(facts.workspace.role, roleOf(folder.workspaceRole));
      }
    }
  }

  private inheritFromTeamspaceFolders(teamspaceFolderId: string | null, facts: ArtifactAccessFacts): void {
    if (!teamspaceFolderId) return;
    const emails = facts.roles!.emails!;
    const domainRoles = facts.roles!.domains!;
    for (const { folder, people, domains } of teamspaceFolderGrantsFor(this.db, teamspaceFolderId)) {
      if (folder.isPublic === 1) facts.isPublic = true;
      for (const share of people) grantRole(emails, facts.sharedEmails, share.email, roleOf(share.role));
      for (const share of domains) grantRole(domainRoles, facts.sharedDomains, share.domain, roleOf(share.role));
    }
  }

  state(artifactId: string): SharingState {
    const artifact = this.db.select().from(artifacts).where(eq(artifacts.id, artifactId)).get();
    if (!artifact) throw new ApiError('not_found', 'No such artifact.');

    const readerCount = this.db
      .select({ id: verifiedReads.id })
      .from(verifiedReads)
      .where(eq(verifiedReads.artifactId, artifactId))
      .all().length;

    return {
      artifactId,
      isPublic: artifact.isPublic === 1,
      expiresAt: artifact.expiresAt,
      verification: {
        required: artifact.requireVerification === 1,
        domains: parseDomains(artifact.verifyDomains),
        blockCopy: artifact.blockCopy === 1,
        readerCount,
      },
      aiEditMode: artifact.aiEditMode === 'direct' ? 'direct' : 'suggest',
      workspace: this.workspaceStateOf(artifact),
      sharedThroughFolders: [
        ...folderGrantsFor(this.db, artifactId, artifact.ownerId).map(({ folder }) => ({
          id: folder.id,
          name: folder.name,
        })),
        ...teamspaceFolderGrantsFor(this.db, artifact.teamspaceFolderId).map(({ folder }) => ({
          id: folder.id,
          name: folder.name,
        })),
      ],
      people: this.db
        .select()
        .from(artifactShares)
        .where(eq(artifactShares.artifactId, artifactId))
        .all()
        .map((share) => ({
          id: share.id,
          email: share.email,
          pending: share.userId === null,
          role: roleOf(share.role),
          createdAt: share.createdAt,
        })),
      domains: this.db
        .select()
        .from(artifactDomainShares)
        .where(eq(artifactDomainShares.artifactId, artifactId))
        .all()
        .map((share) => ({
          id: share.id,
          domain: share.domain,
          role: roleOf(share.role),
          createdAt: share.createdAt,
        })),
    };
  }

  /**
   * Shares with an address. Returns the share, and whether it is new: sharing
   * the same artifact with the same person twice must not send a second email.
   * Sharing again with a different role changes the role of the existing share.
   */
  shareWithEmail(
    artifactId: string,
    email: string,
    sharedByUserId: string,
    role: ShareRole = DEFAULT_SHARE_ROLE,
  ): { share: ArtifactShareRow; isNew: boolean } {
    requireRole(role);
    if (!isValidEmail(email)) {
      throw new ApiError('validation_failed', `"${email}" is not a valid email address.`);
    }
    const address = normaliseEmail(email);

    const artifact = this.db.select().from(artifacts).where(eq(artifacts.id, artifactId)).get();
    if (!artifact) throw new ApiError('not_found', 'No such artifact.');

    if (this.db.select().from(users).where(eq(users.id, artifact.ownerId)).get()?.email === address) {
      throw new ApiError(
        'validation_failed',
        'That is your own address. You already have access to your own artifacts.',
      );
    }
    this.requireShareableInWorkspace(artifact.workspaceId, address);

    const existing = this.db
      .select()
      .from(artifactShares)
      .where(and(eq(artifactShares.artifactId, artifactId), eq(artifactShares.email, address)))
      .get();
    if (existing) {
      if (existing.role === role) return { share: existing, isNew: false };
      this.db.update(artifactShares).set({ role }).where(eq(artifactShares.id, existing.id)).run();
      return { share: { ...existing, role }, isNew: false };
    }

    // If they already have an account, attach it now rather than waiting.
    const account = this.db.select().from(users).where(eq(users.email, address)).get();

    const share: ArtifactShareRow = {
      id: newId('shr'),
      artifactId,
      email: address,
      userId: account && account.emailVerified === 1 ? account.id : null,
      createdAt: nowIso(),
      createdByUserId: sharedByUserId,
      notifiedAt: null,
      role,
    };
    // Before the insert, while this artifact still has no grants on it.
    this.stampDefaultExpiryIfFirstGrant(artifactId);
    this.db.insert(artifactShares).values(share).run();

    return { share, isNew: true };
  }

  markNotified(shareId: string): void {
    this.db
      .update(artifactShares)
      .set({ notifiedAt: nowIso() })
      .where(eq(artifactShares.id, shareId))
      .run();
  }

  /** Removing access takes effect immediately: the row is gone, so the check fails. */
  unshareEmail(artifactId: string, email: string): boolean {
    const result = this.db
      .delete(artifactShares)
      .where(
        and(
          eq(artifactShares.artifactId, artifactId),
          eq(artifactShares.email, normaliseEmail(email)),
        ),
      )
      .run();
    return result.changes > 0;
  }

  shareWithDomain(
    artifactId: string,
    domain: string,
    sharedByUserId: string,
    role: ShareRole = DEFAULT_SHARE_ROLE,
  ): { isNew: boolean } {
    requireRole(role);
    const normalised = normaliseDomain(domain);

    if (isPublicEmailProvider(normalised)) {
      throw new ApiError(
        'validation_failed',
        `Sharing with everybody at ${normalised} would share with anybody who has an email address there, which is most of the internet. Share with the individual addresses instead, or make the artifact public.`,
      );
    }

    const existing = this.db
      .select()
      .from(artifactDomainShares)
      .where(
        and(
          eq(artifactDomainShares.artifactId, artifactId),
          eq(artifactDomainShares.domain, normalised),
        ),
      )
      .get();
    if (existing) {
      if (existing.role !== role) {
        this.db
          .update(artifactDomainShares)
          .set({ role })
          .where(eq(artifactDomainShares.id, existing.id))
          .run();
      }
      return { isNew: false };
    }

    // Before the insert, while this artifact still has no grants on it.
    this.stampDefaultExpiryIfFirstGrant(artifactId);
    this.db
      .insert(artifactDomainShares)
      .values({
        id: newId('dsh'),
        artifactId,
        domain: normalised,
        role,
        createdAt: nowIso(),
        createdByUserId: sharedByUserId,
      })
      .run();

    return { isNew: true };
  }

  unshareDomain(artifactId: string, domain: string): boolean {
    const result = this.db
      .delete(artifactDomainShares)
      .where(
        and(
          eq(artifactDomainShares.artifactId, artifactId),
          eq(artifactDomainShares.domain, normaliseDomain(domain)),
        ),
      )
      .run();
    return result.changes > 0;
  }

  /**
   * Sharing only offers people in the artifact's workspace. In a workspace with
   * open membership anybody who signs in directly becomes a member, so any
   * address is fine except one that belongs to somebody a host signed in who
   * is not a member. Elsewhere the address must be a member's.
   */
  requireShareableInWorkspace(workspaceId: string, address: string): void {
    const workspace = this.workspaces.find(workspaceId);
    if (!workspace) return;
    const account = this.db.select().from(users).where(eq(users.email, address)).get();
    if (workspace.openMembership === 1 && (!account || !account.hostId)) return;
    if (account && this.workspaces.isMember(workspaceId, account)) return;
    throw new ApiError(
      'validation_failed',
      `${address} is not a member of the workspace "${workspace.name}". You can only share with people in it.`,
      { workspaceId },
    );
  }

  /** The people sharing can offer for an artifact: members of its workspace. */
  shareCandidates(artifactId: string, query = '', limit = 20): { email: string; name: string | null }[] {
    const artifact = this.db.select().from(artifacts).where(eq(artifacts.id, artifactId)).get();
    if (!artifact) return [];
    const needle = query.trim().toLowerCase();
    return this.workspaces
      .members(artifact.workspaceId)
      .filter((member) => member.userId !== artifact.ownerId)
      .filter((member) => !needle || member.email.includes(needle) || (member.name ?? '').toLowerCase().includes(needle))
      .slice(0, limit)
      .map((member) => ({ email: member.email, name: member.name }));
  }

  /**
   * Shares with every member of the artifact's workspace with a role, or stops
   * (role null). Returns whether anything changed.
   */
  shareWithWorkspace(artifactId: string, role: ShareRole | null): boolean {
    if (role !== null) requireRole(role);
    const artifact = this.db.select().from(artifacts).where(eq(artifacts.id, artifactId)).get();
    if (!artifact) throw new ApiError('not_found', 'No such artifact.');
    if ((artifact.workspaceRole ?? null) === role) return false;
    // Before the update, while this artifact may still have no grants on it.
    if (role !== null) this.stampDefaultExpiryIfFirstGrant(artifactId);
    this.db.update(artifacts).set({ workspaceRole: role }).where(eq(artifacts.id, artifactId)).run();
    return true;
  }

  private workspaceStateOf(artifact: { workspaceId: string; workspaceRole: string | null }): SharingState['workspace'] {
    const workspace = this.workspaces.find(artifact.workspaceId) ?? this.workspaces.defaultWorkspace();
    return {
      id: workspace.id,
      name: workspace.name,
      role: artifact.workspaceRole ? roleOf(artifact.workspaceRole) : null,
      allowPublic: workspace.allowPublic === 1,
      // Counting an open workspace means counting every account; not worth it here.
      members: workspace.openMembership === 1 ? null : this.workspaces.members(workspace.id).length,
    };
  }

  setPublic(artifactId: string, isPublic: boolean): void {
    if (isPublic) {
      const artifact = this.db.select().from(artifacts).where(eq(artifacts.id, artifactId)).get();
      const workspace = artifact ? this.workspaces.find(artifact.workspaceId) : undefined;
      if (workspace && workspace.allowPublic !== 1) {
        throw new ApiError('forbidden', `The workspace "${workspace.name}" does not allow public links.`);
      }
      if (artifact?.teamspaceId) {
        const ts = this.teamspaces.find(artifact.teamspaceId);
        if (ts && ts.allowPublic !== 1) {
          throw new ApiError('forbidden', `The Teamspace "${ts.name}" does not allow public links.`);
        }
      }
      const refused = this.publicRefusal?.(artifactId);
      if (refused) throw new ApiError('forbidden', refused);
    }
    // Going public shortens the clock, before the flag is set, so that the
    // first-grant stamp does not also fire and set the private default.
    const shorter = parseExpiry(PUBLIC_EXPIRY);
    if (isPublic && shorter) this.shortenTo(artifactId, shorter);

    this.db
      .update(artifacts)
      .set({ isPublic: isPublic ? 1 : 0 })
      .where(eq(artifacts.id, artifactId))
      .run();

    // Reader passes are for the public link. Taking the link down ends them,
    // so publishing again asks every reader to verify afresh.
    if (!isPublic) this.db.delete(readerPasses).where(eq(readerPasses.artifactId, artifactId)).run();

    // Turning it off again deliberately leaves the deadline alone. Restoring
    // whatever it was before would mean remembering a value the owner cannot
    // see, and quietly extending access is the wrong way to be wrong.
  }

  // ---------------------------------------------------------------------------
  // When the link stops working
  // ---------------------------------------------------------------------------

  /**
   * Sets the deadline outright. Null spec means forever.
   *
   * The owner is the only one who can reach this, so it is allowed to extend as
   * well as shorten, including back to forever on a public artifact. The short
   * public default exists to catch the person who forgot, not to overrule the
   * person who meant it.
   */
  setExpiry(artifactId: string, spec: ExpirySpec): string | null {
    const expiresAt = expiryDeadline(spec, nowIso());
    this.db.update(artifacts).set({ expiresAt }).where(eq(artifacts.id, artifactId)).run();
    return expiresAt;
  }

  /**
   * Pushes an already-expired deadline back out to the default.
   *
   * Granting somebody access to an artifact whose link has expired would
   * otherwise do nothing at all: they get a share row, and still land on "this
   * link has expired", because the deadline is on the artifact and applies to
   * everybody. Saying yes has to mean the link works again.
   *
   * A deadline still in the future is left alone — the owner set that on
   * purpose, and letting one more person in is not a reason to move it.
   */
  reviveIfExpired(artifactId: string): boolean {
    const artifact = this.db.select().from(artifacts).where(eq(artifacts.id, artifactId)).get();
    if (!artifact) return false;
    if (artifact.expiresAt === null || artifact.expiresAt > nowIso()) return false;

    const spec = parseExpiry(DEFAULT_EXPIRY);
    if (!spec) return false;

    this.db
      .update(artifacts)
      .set({ expiresAt: expiryDeadline(spec, nowIso()) })
      .where(eq(artifacts.id, artifactId))
      .run();
    return true;
  }

  /**
   * Stamps the default deadline the first time an artifact is shared with
   * anybody at all.
   *
   * Not at creation: an artifact only the owner can reach has nothing to
   * expire, and a clock started at creation would already have run down by the
   * time somebody shared it three months later. Doing it here is also what
   * keeps null unambiguous — on an artifact that already has a grant, null can
   * only be a deliberate "forever".
   *
   * A deadline that is already set is left alone even with no grants on it,
   * because somebody setting one before sharing has said what they want and
   * the default would overwrite it. The gap this leaves is small and falls the
   * safe way: setting "forever" on an artifact nobody can see yet is stored as
   * null and is indistinguishable from never having chosen, so the first share
   * still stamps 90 days. Ending up with a deadline somebody meant to remove is
   * a visible surprise in the share panel; ending up with none when they
   * expected the default would not be.
   */
  private stampDefaultExpiryIfFirstGrant(artifactId: string): void {
    const existing = this.db.select().from(artifacts).where(eq(artifacts.id, artifactId)).get();

    // Sharing with somebody whose link is already dead has to bring it back.
    // Without this the new person is emailed a link that has never worked for
    // them, which is the worst version of this feature going wrong: it looks
    // like the share failed, and the owner has no reason to suspect the clock.
    if (existing?.expiresAt && this.reviveIfExpired(artifactId)) return;

    if (existing?.expiresAt) return;
    if (this.hasAnyGrant(artifactId)) return;

    const spec = parseExpiry(DEFAULT_EXPIRY);
    if (!spec) return;
    this.db
      .update(artifacts)
      .set({ expiresAt: expiryDeadline(spec, nowIso()) })
      .where(eq(artifacts.id, artifactId))
      .run();
  }

  /**
   * Brings the deadline in to a duration, and never pushes it out.
   *
   * The rule behind making something public, and behind what an agent is
   * allowed to do over MCP: taking access away early is always safe, giving
   * more of it is the thing that needs a person. Somebody who set an hour and
   * then made the artifact public meant the hour.
   *
   * A deadline that has already passed is not "already shorter" — it is a
   * closed door. Every caller here is in the middle of granting access, so an
   * expired deadline is treated as no constraint and gets replaced. Otherwise
   * making an expired artifact public would appear to work and change nothing.
   */
  shortenTo(artifactId: string, spec: ExpirySpec): string | null {
    const artifact = this.db.select().from(artifacts).where(eq(artifacts.id, artifactId)).get();
    if (!artifact) return null;

    const deadline = expiryDeadline(spec, nowIso());
    if (deadline === null) return artifact.expiresAt;

    const live = artifact.expiresAt !== null && artifact.expiresAt > nowIso() ? artifact.expiresAt : null;
    if (live !== null && live <= deadline) return live;

    this.db
      .update(artifacts)
      .set({ expiresAt: deadline })
      .where(eq(artifacts.id, artifactId))
      .run();
    return deadline;
  }

  /** Whether anybody but the owner can currently reach this artifact. */
  private hasAnyGrant(artifactId: string): boolean {
    const artifact = this.db.select().from(artifacts).where(eq(artifacts.id, artifactId)).get();
    if (artifact?.isPublic === 1) return true;
    if (artifact?.workspaceRole) return true;

    const person = this.db
      .select()
      .from(artifactShares)
      .where(eq(artifactShares.artifactId, artifactId))
      .get();
    if (person) return true;

    return (
      this.db
        .select()
        .from(artifactDomainShares)
        .where(eq(artifactDomainShares.artifactId, artifactId))
        .get() !== undefined
    );
  }

  // ---------------------------------------------------------------------------
  // Invitations waiting for somebody who has not signed in yet
  // ---------------------------------------------------------------------------

  /** Whether anything is waiting for this address. Invite-only signup asks this. */
  hasPendingInvite(email: string): boolean {
    const address = normaliseEmail(email);
    return (
      this.db.select().from(artifactShares).where(eq(artifactShares.email, address)).get() !== undefined ||
      this.db.select().from(folderShares).where(eq(folderShares.email, address)).get() !== undefined ||
      this.db.select().from(teamspaceFolderShares).where(eq(teamspaceFolderShares.email, address)).get() !== undefined
    );
  }

  /**
   * Attaches every invitation waiting for this address to their account.
   *
   * Called the moment somebody proves they own an address. Only ever called with
   * a verified one: attaching on an unverified address would let anybody claim
   * whatever had been shared with it.
   */
  attachPendingInvites(userId: string, email: string): number {
    const address = normaliseEmail(email);

    // Folder invitations attach too, so the share panel stops calling them pending.
    const folderWaiting =
      this.db
        .update(folderShares)
        .set({ userId })
        .where(and(eq(folderShares.email, address), isNull(folderShares.userId)))
        .run().changes +
      this.db
        .update(teamspaceFolderShares)
        .set({ userId })
        .where(and(eq(teamspaceFolderShares.email, address), isNull(teamspaceFolderShares.userId)))
        .run().changes;

    const waiting = this.db
      .select()
      .from(artifactShares)
      .where(and(eq(artifactShares.email, address), isNull(artifactShares.userId)))
      .all();

    if (waiting.length === 0) return folderWaiting;

    this.db
      .update(artifactShares)
      .set({ userId })
      .where(
        inArray(
          artifactShares.id,
          waiting.map((share) => share.id),
        ),
      )
      .run();

    return waiting.length + folderWaiting;
  }

  /**
   * Artifacts somebody else shared with this person, newest change first:
   * with them, their domain, or (given a workspace) the whole workspace. With
   * a workspace, only what is in it.
   */
  sharedWith(
    user: { id: string; email: string; emailVerified: number },
    workspaceId?: string | null,
  ): SharedArtifactSummary[] {
    if (user.emailVerified !== 1) return [];
    const inWorkspace = workspaceId
      ? this.db
          .select({ id: artifacts.id })
          .from(artifacts)
          .where(
            and(
              eq(artifacts.workspaceId, workspaceId),
              isNotNull(artifacts.workspaceRole),
              ne(artifacts.ownerId, user.id),
            ),
          )
          .all()
          .map((row) => row.id)
      : [];

    const byEmail = this.db
      .select({ artifactId: artifactShares.artifactId })
      .from(artifactShares)
      .where(eq(artifactShares.email, normaliseEmail(user.email)))
      .all()
      .map((share) => share.artifactId);

    const byDomain = this.db
      .select({ artifactId: artifactDomainShares.artifactId })
      .from(artifactDomainShares)
      .where(eq(artifactDomainShares.domain, domainOf(user.email)))
      .all()
      .map((share) => share.artifactId);

    const ids = [...new Set([...byEmail, ...byDomain, ...inWorkspace])];
    if (ids.length === 0) return [];

    const rows: SharedArtifactSummary[] = [];
    const CHUNK = 500;
    for (let i = 0; i < ids.length; i += CHUNK) {
      const chunk = ids.slice(i, i + CHUNK);
      const batch = this.db
        .select({
          id: artifacts.id,
          slug: artifacts.slug,
          ownerId: artifacts.ownerId,
          ownerName: users.displayName,
          ownerEmail: users.email,
          type: artifacts.type,
          title: artifacts.title,
          currentVersion: artifacts.currentVersion,
          expiresAt: artifacts.expiresAt,
          workspaceId: artifacts.workspaceId,
          createdAt: artifacts.createdAt,
          updatedAt: artifacts.updatedAt,
        })
        .from(artifacts)
        .leftJoin(users, eq(artifacts.ownerId, users.id))
        .where(
          and(
            inArray(artifacts.id, chunk),
            ne(artifacts.ownerId, user.id),
            workspaceId ? eq(artifacts.workspaceId, workspaceId) : undefined,
          ),
        )
        .all();
      rows.push(...batch);
    }

    return rows.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  /**
   * Which of the given artifact ids are shared with anybody directly (public
   * link, named person, domain, or workspace). Used by GET /api/artifacts to
   * mark shared items in the sidebar and home list.
   */
  sharedArtifactIds(ids: string[]): Set<string> {
    const out = new Set<string>();
    if (ids.length === 0) return out;

    for (const row of this.db
      .select({ id: artifacts.id, isPublic: artifacts.isPublic, workspaceRole: artifacts.workspaceRole, teamspaceId: artifacts.teamspaceId })
      .from(artifacts)
      .where(inArray(artifacts.id, ids))
      .all()) {
      if (row.isPublic === 1 || row.workspaceRole !== null || row.teamspaceId !== null) out.add(row.id);
    }
    for (const row of this.db
      .select({ artifactId: artifactShares.artifactId })
      .from(artifactShares)
      .where(inArray(artifactShares.artifactId, ids))
      .all()) {
      out.add(row.artifactId);
    }
    for (const row of this.db
      .select({ artifactId: artifactDomainShares.artifactId })
      .from(artifactDomainShares)
      .where(inArray(artifactDomainShares.artifactId, ids))
      .all()) {
      out.add(row.artifactId);
    }
    return out;
  }
}

/** Accepts "@example.com", "Example.com" and "https://example.com". */
export function normaliseDomain(domain: string): string {
  const cleaned = domain
    .trim()
    .toLowerCase()
    .replace(/^@/, '')
    .replace(/^https?:\/\//, '')
    .replace(/\/.*$/, '');

  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(cleaned)) {
    throw new ApiError(
      'validation_failed',
      `"${domain}" is not a domain. Give one like example.com.`,
    );
  }
  return cleaned;
}

/** How far up a chain of sub-pages sharing is inherited from. */
const MAX_PARENT_DEPTH = 8;

/** Adds a grant to an access list, keeping the stronger role when it is already there. */
function grantRole(map: Record<string, ShareRole>, list: string[], key: string, role: ShareRole): void {
  if (!(key in map)) list.push(key);
  map[key] = key in map ? (strongerRole(map[key]!, role) ?? role) : role;
}

/** A stored role, read defensively: anything unexpected counts as the default. */
export function roleOf(value: string): ShareRole {
  return isShareRole(value) ? value : DEFAULT_SHARE_ROLE;
}

export function requireRole(role: unknown): asserts role is ShareRole {
  if (!isShareRole(role)) {
    throw new ApiError(
      'validation_failed',
      `role must be "viewer", "commenter" or "editor". Got "${String(role)}".`,
    );
  }
}

/** The stored domain limit for verified readers: a JSON array, or null for any. */
export function parseDomains(stored: string | null): string[] {
  if (!stored) return [];
  try {
    const value: unknown = JSON.parse(stored);
    return Array.isArray(value) ? value.filter((d): d is string => typeof d === 'string') : [];
  } catch {
    return [];
  }
}
