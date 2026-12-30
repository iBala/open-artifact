/**
 * Who a folder is shared with.
 *
 * A folder is shared the way an artifact is: with people by address, with
 * everybody at a domain, with its whole workspace, or with anybody who has
 * the link, and it can expire. What it shares is every artifact its owner
 * owns and filed in it or in a folder below it, including ones filed later.
 * The access itself is worked out per artifact in the access facts (see
 * folders/grants.ts); this is where the grants are kept, and where the people
 * a folder was shared with find it.
 *
 * Only the folder's owner can change any of it. Somebody else's folder, or
 * one that does not exist, is the same "not found".
 */

import { and, eq, inArray, isNotNull } from 'drizzle-orm';
import type { Db } from '../db/index.js';
import {
  artifacts,
  folders,
  folderItems,
  folderShares,
  folderDomainShares,
  teamspaceFolders,
  teamspaceFolderShares,
  teamspaceFolderDomainShares,
  users,
  type FolderRow,
  type FolderShareRow,
  type TeamspaceFolderRow,
  type TeamspaceFolderShareRow,
} from '../db/schema.js';
import { newId } from '../ids.js';
import { nowIso } from '../time.js';
import { ApiError, notFound } from '../errors.js';
import { normaliseEmail, isValidEmail, domainOf } from '../auth/email-address.js';
import { isPublicEmailProvider } from '../artifacts/public-domains.js';
import { normaliseDomain, requireRole, roleOf, type SharingService } from '../artifacts/sharing.js';
import { folderChain, isFolderExpired, teamspaceFolderChain } from './grants.js';
import {
  parseExpiry,
  expiryDeadline,
  DEFAULT_EXPIRY,
  PUBLIC_EXPIRY,
  DEFAULT_SHARE_ROLE,
  type ExpirySpec,
  type ShareRole,
} from '@open-artifact/shared';

export interface FolderSharingState {
  folderId: string;
  name: string;
  isPublic: boolean;
  people: { id: string; email: string; pending: boolean; role: ShareRole; createdAt: string }[];
  domains: { id: string; domain: string; role: ShareRole; createdAt: string }[];
  /** When everybody but the owner loses what the folder gave them. Null means never. */
  expiresAt: string | null;
  workspace: { id: string; name: string; role: ShareRole | null; allowPublic: boolean; members: number | null };
  /** How many of the owner's own artifacts it covers, at any depth. */
  artifactCount: number;
  /** Folders above this one that are shared too: their access reaches in here as well. */
  inheritedFrom: { id: string; name: string }[];
}

/** A folder somebody shared with you, as your sidebar draws it. */
export interface SharedFolderView {
  id: string;
  /** Null for the top of a shared tree, even when the owner nests it deeper. */
  parentId: string | null;
  name: string;
  icon: string | null;
  color: string | null;
  position: number;
  ownerId: string;
}

export class FolderSharingService {
  constructor(
    private readonly db: Db,
    private readonly sharing: SharingService,
  ) {}

  /** The folder, if it is this person's. */
  requireOwn(userId: string, folderId: string): FolderRow {
    const row = this.db
      .select()
      .from(folders)
      .where(and(eq(folders.id, folderId), eq(folders.userId, userId)))
      .get();
    if (!row) throw notFound('folder');
    return row;
  }

  state(folderId: string): FolderSharingState {
    const folder = this.db.select().from(folders).where(eq(folders.id, folderId)).get();
    if (!folder) throw notFound('folder');
    const workspace = this.sharing.workspaces.find(folder.workspaceId) ?? this.sharing.workspaces.defaultWorkspace();
    return {
      folderId: folder.id,
      name: folder.name,
      isPublic: folder.isPublic === 1,
      expiresAt: folder.expiresAt,
      people: this.db
        .select()
        .from(folderShares)
        .where(eq(folderShares.folderId, folderId))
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
        .from(folderDomainShares)
        .where(eq(folderDomainShares.folderId, folderId))
        .all()
        .map((share) => ({ id: share.id, domain: share.domain, role: roleOf(share.role), createdAt: share.createdAt })),
      workspace: {
        id: workspace.id,
        name: workspace.name,
        role: folder.workspaceRole ? roleOf(folder.workspaceRole) : null,
        allowPublic: workspace.allowPublic === 1,
        members: workspace.openMembership === 1 ? null : this.sharing.workspaces.members(workspace.id).length,
      },
      artifactCount: this.coveredArtifactIds(folderId).length,
      inheritedFrom: folderChain(this.db, folder.parentId)
        .filter((above) => !isFolderExpired(above) && this.hasAnyGrant(above.id))
        .map((above) => ({ id: above.id, name: above.name })),
    };
  }

  shareWithEmail(
    folderId: string,
    email: string,
    sharedByUserId: string,
    role: ShareRole = DEFAULT_SHARE_ROLE,
  ): { share: FolderShareRow; isNew: boolean } {
    requireRole(role);
    if (!isValidEmail(email)) {
      throw new ApiError('validation_failed', `"${email}" is not a valid email address.`);
    }
    const address = normaliseEmail(email);
    const folder = this.requireFolder(folderId);

    if (this.db.select().from(users).where(eq(users.id, folder.userId)).get()?.email === address) {
      throw new ApiError('validation_failed', 'That is your own address. The folder is already yours.');
    }
    this.sharing.requireShareableInWorkspace(folder.workspaceId, address);

    const existing = this.db
      .select()
      .from(folderShares)
      .where(and(eq(folderShares.folderId, folderId), eq(folderShares.email, address)))
      .get();
    if (existing) {
      if (existing.role === role) return { share: existing, isNew: false };
      this.db.update(folderShares).set({ role }).where(eq(folderShares.id, existing.id)).run();
      return { share: { ...existing, role }, isNew: false };
    }

    const account = this.db.select().from(users).where(eq(users.email, address)).get();
    const share: FolderShareRow = {
      id: newId('fsh'),
      folderId,
      email: address,
      userId: account && account.emailVerified === 1 ? account.id : null,
      role,
      createdAt: nowIso(),
      createdByUserId: sharedByUserId,
      notifiedAt: null,
    };
    this.stampDefaultExpiryIfFirstGrant(folderId);
    this.db.insert(folderShares).values(share).run();
    return { share, isNew: true };
  }

  markNotified(shareId: string): void {
    this.db.update(folderShares).set({ notifiedAt: nowIso() }).where(eq(folderShares.id, shareId)).run();
  }

  unshareEmail(folderId: string, email: string): boolean {
    return (
      this.db
        .delete(folderShares)
        .where(and(eq(folderShares.folderId, folderId), eq(folderShares.email, normaliseEmail(email))))
        .run().changes > 0
    );
  }

  shareWithDomain(
    folderId: string,
    domain: string,
    sharedByUserId: string,
    role: ShareRole = DEFAULT_SHARE_ROLE,
  ): { isNew: boolean } {
    requireRole(role);
    const normalised = normaliseDomain(domain);
    if (isPublicEmailProvider(normalised)) {
      throw new ApiError(
        'validation_failed',
        `Sharing with everybody at ${normalised} would share with anybody who has an email address there, which is most of the internet. Share with the individual addresses instead.`,
      );
    }
    this.requireFolder(folderId);

    const existing = this.db
      .select()
      .from(folderDomainShares)
      .where(and(eq(folderDomainShares.folderId, folderId), eq(folderDomainShares.domain, normalised)))
      .get();
    if (existing) {
      if (existing.role !== role) {
        this.db.update(folderDomainShares).set({ role }).where(eq(folderDomainShares.id, existing.id)).run();
      }
      return { isNew: false };
    }

    this.stampDefaultExpiryIfFirstGrant(folderId);
    this.db
      .insert(folderDomainShares)
      .values({ id: newId('fds'), folderId, domain: normalised, role, createdAt: nowIso(), createdByUserId: sharedByUserId })
      .run();
    return { isNew: true };
  }

  unshareDomain(folderId: string, domain: string): boolean {
    return (
      this.db
        .delete(folderDomainShares)
        .where(and(eq(folderDomainShares.folderId, folderId), eq(folderDomainShares.domain, normaliseDomain(domain))))
        .run().changes > 0
    );
  }

  /** Shares with every member of the folder's workspace, or stops (null). Returns whether anything changed. */
  shareWithWorkspace(folderId: string, role: ShareRole | null): boolean {
    if (role !== null) requireRole(role);
    const folder = this.requireFolder(folderId);
    if ((folder.workspaceRole ?? null) === role) return false;
    if (role !== null) this.stampDefaultExpiryIfFirstGrant(folderId);
    this.db.update(folders).set({ workspaceRole: role }).where(eq(folders.id, folderId)).run();
    return true;
  }

  /** Every artifact the owner filed in it readable by anybody with that artifact's link, or stop. */
  setPublic(folderId: string, isPublic: boolean): void {
    const folder = this.requireFolder(folderId);
    if (isPublic) {
      const workspace = this.sharing.workspaces.find(folder.workspaceId);
      if (workspace && workspace.allowPublic !== 1) {
        throw new ApiError('forbidden', `The workspace "${workspace.name}" does not allow public links.`);
      }
      // As for an artifact: going public shortens the clock, and never extends it.
      const shorter = parseExpiry(PUBLIC_EXPIRY);
      if (shorter) this.shortenTo(folderId, shorter);
    }
    this.db.update(folders).set({ isPublic: isPublic ? 1 : 0 }).where(eq(folders.id, folderId)).run();
  }

  setExpiry(folderId: string, spec: ExpirySpec): string | null {
    this.requireFolder(folderId);
    const expiresAt = expiryDeadline(spec, nowIso());
    this.db.update(folders).set({ expiresAt }).where(eq(folders.id, folderId)).run();
    return expiresAt;
  }

  // ---------------------------------------------------------------------------
  // What a folder covers
  // ---------------------------------------------------------------------------

  /** The folder and every folder below it. */
  subtreeOf(folderId: string): string[] {
    const found = [folderId];
    const seen = new Set(found);
    for (let index = 0; index < found.length; index += 1) {
      for (const child of this.db.select({ id: folders.id }).from(folders).where(eq(folders.parentId, found[index]!)).all()) {
        if (!seen.has(child.id)) {
          seen.add(child.id);
          found.push(child.id);
        }
      }
    }
    return found;
  }

  /** The owner's own artifacts filed in this folder or below it: what sharing it reaches. */
  coveredArtifactIds(folderId: string): string[] {
    const folder = this.db.select().from(folders).where(eq(folders.id, folderId)).get();
    if (!folder) return [];
    const filed = this.db
      .select({ artifactId: folderItems.artifactId })
      .from(folderItems)
      .where(and(eq(folderItems.userId, folder.userId), inArray(folderItems.folderId, this.subtreeOf(folderId))))
      .all()
      .map((item) => item.artifactId);
    if (filed.length === 0) return [];
    return this.db
      .select({ id: artifacts.id })
      .from(artifacts)
      .where(and(inArray(artifacts.id, filed), eq(artifacts.ownerId, folder.userId)))
      .all()
      .map((row) => row.id);
  }

  /**
   * Whether moving or deleting this folder, or filing into it, can change who
   * reaches something: true when it, a folder above it, or a folder below it
   * carries any grant.
   */
  affectsAccess(folderId: string | null): boolean {
    if (!folderId) return false;
    if (folderChain(this.db, folderId).some((folder) => this.hasAnyGrant(folder.id))) return true;
    return this.subtreeOf(folderId).some((id) => this.hasAnyGrant(id));
  }

  hasAnyGrant(folderId: string): boolean {
    const folder = this.db.select().from(folders).where(eq(folders.id, folderId)).get();
    if (!folder) return false;
    if (folder.isPublic === 1 || folder.workspaceRole) return true;
    return (
      this.db.select({ id: folderShares.id }).from(folderShares).where(eq(folderShares.folderId, folderId)).get() !==
        undefined ||
      this.db
        .select({ id: folderDomainShares.id })
        .from(folderDomainShares)
        .where(eq(folderDomainShares.folderId, folderId))
        .get() !== undefined
    );
  }

  // ---------------------------------------------------------------------------
  // Folders shared with somebody
  // ---------------------------------------------------------------------------

  /**
   * Folders other people shared with this person (by address, by domain, or
   * with their workspace), each drawn from the top of what was shared down,
   * with what the owner filed in it. A public folder is not listed: public
   * means anybody with an artifact's link can read it, not that it turns up in
   * everybody's sidebar. Membership of the folder's workspace is required, as
   * it is for artifacts. The caller still checks each artifact can be opened.
   */
  sharedWith(
    user: { id: string; email: string; emailVerified: number },
    workspaceId?: string | null,
  ): { folders: SharedFolderView[]; items: { artifactId: string; folderId: string; position: number }[] } {
    const empty = { folders: [], items: [] };
    if (user.emailVerified !== 1) return empty;

    const byEmail = this.db
      .select({ folderId: folderShares.folderId })
      .from(folderShares)
      .where(eq(folderShares.email, normaliseEmail(user.email)))
      .all();
    const byDomain = this.db
      .select({ folderId: folderDomainShares.folderId })
      .from(folderDomainShares)
      .where(eq(folderDomainShares.domain, domainOf(user.email)))
      .all();
    const byWorkspace = this.db
      .select({ folderId: folders.id })
      .from(folders)
      .where(
        workspaceId
          ? and(isNotNull(folders.workspaceRole), eq(folders.workspaceId, workspaceId))
          : isNotNull(folders.workspaceRole),
      )
      .all();

    const ids = [...new Set([...byEmail, ...byDomain, ...byWorkspace].map((row) => row.folderId))];
    if (ids.length === 0) return empty;

    const member = new Map<string, boolean>();
    const isMember = (id: string) => {
      if (!member.has(id)) member.set(id, this.sharing.workspaces.isMemberById(id, user.id));
      return member.get(id)!;
    };
    const granted = this.db
      .select()
      .from(folders)
      .where(inArray(folders.id, ids))
      .all()
      .filter((folder) => folder.userId !== user.id)
      .filter((folder) => !workspaceId || folder.workspaceId === workspaceId)
      .filter((folder) => !isFolderExpired(folder))
      .filter((folder) => isMember(folder.workspaceId));
    const grantedIds = new Set(granted.map((folder) => folder.id));

    // The top of each shared tree: a granted folder with no granted folder above it.
    const roots = granted.filter(
      (folder) => !folderChain(this.db, folder.parentId).some((above) => grantedIds.has(above.id) && !isFolderExpired(above)),
    );

    const views: SharedFolderView[] = [];
    const items: { artifactId: string; folderId: string; position: number }[] = [];
    for (const root of roots) {
      const tree = this.subtreeOf(root.id);
      const rows = this.db.select().from(folders).where(inArray(folders.id, tree)).all();
      for (const row of rows) {
        views.push({
          id: row.id,
          parentId: row.id === root.id ? null : row.parentId,
          name: row.name,
          icon: row.icon,
          color: row.color,
          position: row.position,
          ownerId: row.userId,
        });
      }
      const filed = this.db
        .select()
        .from(folderItems)
        .where(and(eq(folderItems.userId, root.userId), inArray(folderItems.folderId, tree)))
        .all();
      const owned = new Set(
        filed.length === 0
          ? []
          : this.db
              .select({ id: artifacts.id })
              .from(artifacts)
              .where(and(inArray(artifacts.id, filed.map((item) => item.artifactId)), eq(artifacts.ownerId, root.userId)))
              .all()
              .map((row) => row.id),
      );
      for (const item of filed) {
        if (owned.has(item.artifactId)) items.push({ artifactId: item.artifactId, folderId: item.folderId, position: item.position });
      }
    }

    // Also include Teamspace folders explicitly shared with this user (by email or domain)
    // when the user is not already a member of that Teamspace.
    const tsByEmail = this.db
      .select({ folderId: teamspaceFolderShares.folderId })
      .from(teamspaceFolderShares)
      .where(eq(teamspaceFolderShares.email, normaliseEmail(user.email)))
      .all();
    const tsByDomain = this.db
      .select({ folderId: teamspaceFolderDomainShares.folderId })
      .from(teamspaceFolderDomainShares)
      .where(eq(teamspaceFolderDomainShares.domain, domainOf(user.email)))
      .all();
    const tsFolderIds = [...new Set([...tsByEmail, ...tsByDomain].map((row) => row.folderId))];
    if (tsFolderIds.length > 0) {
      const tsGranted = this.db
        .select()
        .from(teamspaceFolders)
        .where(inArray(teamspaceFolders.id, tsFolderIds))
        .all()
        .filter((folder) => !isFolderExpired(folder))
        .filter((folder) => {
          const ts = this.sharing.teamspaces.find(folder.teamspaceId);
          if (!ts) return false;
          if (workspaceId && ts.workspaceId !== workspaceId) return false;
          if (!isMember(ts.workspaceId)) return false;
          // Skip if user is already a Teamspace member (they already see it under Teamspaces).
          return this.sharing.teamspaces.roleOfById(ts.id, user.id) === null;
        });
      const tsGrantedIds = new Set(tsGranted.map((f) => f.id));
      const tsRoots = tsGranted.filter(
        (folder) =>
          !teamspaceFolderChain(this.db, folder.parentId).some(
            (above) => tsGrantedIds.has(above.id) && !isFolderExpired(above),
          ),
      );
      for (const root of tsRoots) {
        const tree = this.teamspaceSubtreeOf(root.id);
        const rows = this.db.select().from(teamspaceFolders).where(inArray(teamspaceFolders.id, tree)).all();
        const ts = this.sharing.teamspaces.find(root.teamspaceId);
        const ownerId = root.createdBy ?? ts?.createdBy ?? '';
        for (const row of rows) {
          views.push({
            id: row.id,
            parentId: row.id === root.id ? null : row.parentId,
            name: row.name,
            icon: row.icon,
            color: row.color,
            position: row.position,
            ownerId,
          });
        }
        const tsArts = this.db
          .select({ id: artifacts.id, folderId: artifacts.teamspaceFolderId })
          .from(artifacts)
          .where(and(eq(artifacts.teamspaceId, root.teamspaceId), inArray(artifacts.teamspaceFolderId, tree)))
          .all();
        tsArts.forEach((art, idx) => {
          if (art.folderId) items.push({ artifactId: art.id, folderId: art.folderId, position: idx });
        });
      }
    }

    return { folders: views, items };
  }

  // ---------------------------------------------------------------------------
  // Teamspace folder sharing
  // ---------------------------------------------------------------------------

  requireTeamspaceFolder(teamspaceId: string, folderId: string): TeamspaceFolderRow {
    const row = this.db
      .select()
      .from(teamspaceFolders)
      .where(and(eq(teamspaceFolders.id, folderId), eq(teamspaceFolders.teamspaceId, teamspaceId)))
      .get();
    if (!row) throw notFound('folder');
    return row;
  }

  teamspaceSubtreeOf(folderId: string): string[] {
    const found = [folderId];
    const seen = new Set(found);
    for (let index = 0; index < found.length; index += 1) {
      for (const child of this.db
        .select({ id: teamspaceFolders.id })
        .from(teamspaceFolders)
        .where(eq(teamspaceFolders.parentId, found[index]!))
        .all()) {
        if (!seen.has(child.id)) {
          seen.add(child.id);
          found.push(child.id);
        }
      }
    }
    return found;
  }

  teamspaceFolderCoveredArtifactIds(teamspaceId: string, folderId: string): string[] {
    const tree = this.teamspaceSubtreeOf(folderId);
    if (tree.length === 0) return [];
    return this.db
      .select({ id: artifacts.id })
      .from(artifacts)
      .where(and(eq(artifacts.teamspaceId, teamspaceId), inArray(artifacts.teamspaceFolderId, tree)))
      .all()
      .map((row) => row.id);
  }

  hasAnyTeamspaceFolderGrant(folderId: string): boolean {
    const folder = this.db.select().from(teamspaceFolders).where(eq(teamspaceFolders.id, folderId)).get();
    if (!folder) return false;
    if (folder.isPublic === 1) return true;
    return (
      this.db
        .select({ id: teamspaceFolderShares.id })
        .from(teamspaceFolderShares)
        .where(eq(teamspaceFolderShares.folderId, folderId))
        .get() !== undefined ||
      this.db
        .select({ id: teamspaceFolderDomainShares.id })
        .from(teamspaceFolderDomainShares)
        .where(eq(teamspaceFolderDomainShares.folderId, folderId))
        .get() !== undefined
    );
  }

  teamspaceFolderState(teamspaceId: string, folderId: string): FolderSharingState {
    const folder = this.requireTeamspaceFolder(teamspaceId, folderId);
    const ts = this.sharing.teamspaces.find(teamspaceId);
    if (!ts) throw notFound('teamspace');
    const workspace = this.sharing.workspaces.find(ts.workspaceId) ?? this.sharing.workspaces.defaultWorkspace();
    return {
      folderId: folder.id,
      name: folder.name,
      isPublic: folder.isPublic === 1,
      expiresAt: folder.expiresAt,
      people: this.db
        .select()
        .from(teamspaceFolderShares)
        .where(eq(teamspaceFolderShares.folderId, folderId))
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
        .from(teamspaceFolderDomainShares)
        .where(eq(teamspaceFolderDomainShares.folderId, folderId))
        .all()
        .map((share) => ({
          id: share.id,
          domain: share.domain,
          role: roleOf(share.role),
          createdAt: share.createdAt,
        })),
      workspace: {
        id: workspace.id,
        name: workspace.name,
        role: null,
        allowPublic: workspace.allowPublic === 1 && ts.allowPublic === 1,
        members: null,
      },
      artifactCount: this.teamspaceFolderCoveredArtifactIds(teamspaceId, folderId).length,
      inheritedFrom: teamspaceFolderChain(this.db, folder.parentId)
        .filter((above) => !isFolderExpired(above) && this.hasAnyTeamspaceFolderGrant(above.id))
        .map((above) => ({ id: above.id, name: above.name })),
    };
  }

  shareTeamspaceFolderWithEmail(
    teamspaceId: string,
    folderId: string,
    email: string,
    sharedByUserId: string,
    role: ShareRole = DEFAULT_SHARE_ROLE,
  ): { share: TeamspaceFolderShareRow; isNew: boolean } {
    requireRole(role);
    if (!isValidEmail(email)) {
      throw new ApiError('validation_failed', `"${email}" is not a valid email address.`);
    }
    const address = normaliseEmail(email);
    this.requireTeamspaceFolder(teamspaceId, folderId);
    const ts = this.sharing.teamspaces.find(teamspaceId);
    if (!ts) throw notFound('teamspace');
    this.sharing.requireShareableInWorkspace(ts.workspaceId, address);

    const existing = this.db
      .select()
      .from(teamspaceFolderShares)
      .where(and(eq(teamspaceFolderShares.folderId, folderId), eq(teamspaceFolderShares.email, address)))
      .get();
    if (existing) {
      if (existing.role === role) return { share: existing, isNew: false };
      this.db.update(teamspaceFolderShares).set({ role }).where(eq(teamspaceFolderShares.id, existing.id)).run();
      return { share: { ...existing, role }, isNew: false };
    }

    const account = this.db.select().from(users).where(eq(users.email, address)).get();
    const share: TeamspaceFolderShareRow = {
      id: newId('tfsh'),
      folderId,
      email: address,
      userId: account && account.emailVerified === 1 ? account.id : null,
      role,
      createdAt: nowIso(),
      createdByUserId: sharedByUserId,
      notifiedAt: null,
    };
    this.stampDefaultExpiryIfFirstTeamspaceGrant(teamspaceId, folderId);
    this.db.insert(teamspaceFolderShares).values(share).run();
    return { share, isNew: true };
  }

  markTeamspaceFolderNotified(shareId: string): void {
    this.db
      .update(teamspaceFolderShares)
      .set({ notifiedAt: nowIso() })
      .where(eq(teamspaceFolderShares.id, shareId))
      .run();
  }

  unshareTeamspaceFolderEmail(teamspaceId: string, folderId: string, email: string): boolean {
    this.requireTeamspaceFolder(teamspaceId, folderId);
    return (
      this.db
        .delete(teamspaceFolderShares)
        .where(and(eq(teamspaceFolderShares.folderId, folderId), eq(teamspaceFolderShares.email, normaliseEmail(email))))
        .run().changes > 0
    );
  }

  shareTeamspaceFolderWithDomain(
    teamspaceId: string,
    folderId: string,
    domain: string,
    sharedByUserId: string,
    role: ShareRole = DEFAULT_SHARE_ROLE,
  ): { isNew: boolean } {
    requireRole(role);
    const normalised = normaliseDomain(domain);
    if (isPublicEmailProvider(normalised)) {
      throw new ApiError(
        'validation_failed',
        `Sharing with everybody at ${normalised} would share with anybody who has an email address there, which is most of the internet. Share with the individual addresses instead.`,
      );
    }
    this.requireTeamspaceFolder(teamspaceId, folderId);

    const existing = this.db
      .select()
      .from(teamspaceFolderDomainShares)
      .where(and(eq(teamspaceFolderDomainShares.folderId, folderId), eq(teamspaceFolderDomainShares.domain, normalised)))
      .get();
    if (existing) {
      if (existing.role !== role) {
        this.db
          .update(teamspaceFolderDomainShares)
          .set({ role })
          .where(eq(teamspaceFolderDomainShares.id, existing.id))
          .run();
      }
      return { isNew: false };
    }

    this.stampDefaultExpiryIfFirstTeamspaceGrant(teamspaceId, folderId);
    this.db
      .insert(teamspaceFolderDomainShares)
      .values({
        id: newId('tfds'),
        folderId,
        domain: normalised,
        role,
        createdAt: nowIso(),
        createdByUserId: sharedByUserId,
      })
      .run();
    return { isNew: true };
  }

  unshareTeamspaceFolderDomain(teamspaceId: string, folderId: string, domain: string): boolean {
    this.requireTeamspaceFolder(teamspaceId, folderId);
    return (
      this.db
        .delete(teamspaceFolderDomainShares)
        .where(
          and(
            eq(teamspaceFolderDomainShares.folderId, folderId),
            eq(teamspaceFolderDomainShares.domain, normaliseDomain(domain)),
          ),
        )
        .run().changes > 0
    );
  }

  setTeamspaceFolderPublic(teamspaceId: string, folderId: string, isPublic: boolean): void {
    this.requireTeamspaceFolder(teamspaceId, folderId);
    const ts = this.sharing.teamspaces.find(teamspaceId);
    if (!ts) throw notFound('teamspace');
    if (isPublic) {
      const workspace = this.sharing.workspaces.find(ts.workspaceId);
      if (workspace && workspace.allowPublic !== 1) {
        throw new ApiError('forbidden', `The workspace "${workspace.name}" does not allow public links.`);
      }
      if (ts.allowPublic !== 1) {
        throw new ApiError('forbidden', `The Teamspace "${ts.name}" does not allow public links.`);
      }
      const shorter = parseExpiry(PUBLIC_EXPIRY);
      if (shorter) this.shortenTeamspaceFolderTo(teamspaceId, folderId, shorter);
    }
    this.db
      .update(teamspaceFolders)
      .set({ isPublic: isPublic ? 1 : 0 })
      .where(eq(teamspaceFolders.id, folderId))
      .run();
  }

  setTeamspaceFolderExpiry(teamspaceId: string, folderId: string, spec: ExpirySpec): string | null {
    this.requireTeamspaceFolder(teamspaceId, folderId);
    const expiresAt = expiryDeadline(spec, nowIso());
    this.db.update(teamspaceFolders).set({ expiresAt }).where(eq(teamspaceFolders.id, folderId)).run();
    return expiresAt;
  }

  private stampDefaultExpiryIfFirstTeamspaceGrant(teamspaceId: string, folderId: string): void {
    const folder = this.requireTeamspaceFolder(teamspaceId, folderId);
    const spec = parseExpiry(DEFAULT_EXPIRY);
    if (!spec) return;
    if (folder.expiresAt && isFolderExpired(folder)) {
      this.db
        .update(teamspaceFolders)
        .set({ expiresAt: expiryDeadline(spec, nowIso()) })
        .where(eq(teamspaceFolders.id, folderId))
        .run();
      return;
    }
    if (folder.expiresAt || this.hasAnyTeamspaceFolderGrant(folderId)) return;
    this.db
      .update(teamspaceFolders)
      .set({ expiresAt: expiryDeadline(spec, nowIso()) })
      .where(eq(teamspaceFolders.id, folderId))
      .run();
  }

  private shortenTeamspaceFolderTo(teamspaceId: string, folderId: string, spec: ExpirySpec): string | null {
    const folder = this.requireTeamspaceFolder(teamspaceId, folderId);
    const deadline = expiryDeadline(spec, nowIso());
    if (deadline === null) return folder.expiresAt;
    const live = folder.expiresAt !== null && !isFolderExpired(folder) ? folder.expiresAt : null;
    if (live !== null && live <= deadline) return live;
    this.db.update(teamspaceFolders).set({ expiresAt: deadline }).where(eq(teamspaceFolders.id, folderId)).run();
    return deadline;
  }

  // ---------------------------------------------------------------------------
  // Expiry, as for artifacts
  // ---------------------------------------------------------------------------

  /** The default deadline lands with the first grant, not at creation (see SharingService). */
  private stampDefaultExpiryIfFirstGrant(folderId: string): void {
    const folder = this.requireFolder(folderId);
    const spec = parseExpiry(DEFAULT_EXPIRY);
    if (!spec) return;
    // Sharing again after the deadline passed has to bring the folder back.
    if (folder.expiresAt && isFolderExpired(folder)) {
      this.db.update(folders).set({ expiresAt: expiryDeadline(spec, nowIso()) }).where(eq(folders.id, folderId)).run();
      return;
    }
    if (folder.expiresAt || this.hasAnyGrant(folderId)) return;
    this.db.update(folders).set({ expiresAt: expiryDeadline(spec, nowIso()) }).where(eq(folders.id, folderId)).run();
  }

  /** Brings the deadline in, never out. An expired deadline counts as none. */
  shortenTo(folderId: string, spec: ExpirySpec): string | null {
    const folder = this.requireFolder(folderId);
    const deadline = expiryDeadline(spec, nowIso());
    if (deadline === null) return folder.expiresAt;
    const live = folder.expiresAt !== null && !isFolderExpired(folder) ? folder.expiresAt : null;
    if (live !== null && live <= deadline) return live;
    this.db.update(folders).set({ expiresAt: deadline }).where(eq(folders.id, folderId)).run();
    return deadline;
  }

  private requireFolder(folderId: string): FolderRow {
    const folder = this.db.select().from(folders).where(eq(folders.id, folderId)).get();
    if (!folder) throw notFound('folder');
    return folder;
  }
}
