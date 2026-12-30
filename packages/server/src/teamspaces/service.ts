/**
 * Teamspaces: shared spaces in the sidebar where every subfolder and artifact
 * inside is shared across the team by default — no workspace switching needed.
 *
 * Key invariants:
 * - A Teamspace belongs to a workspace (FK to workspaces.id).
 * - Canonical shared subfolders live in teamspace_folders (separate from
 *   personal folders / folder_items).
 * - Artifacts in a Teamspace carry teamspace_id (+ optional teamspace_folder_id
 *   validated to belong to the same teamspace_id).
 * - Removing a member or removing auto_join_domain revokes their access at once
 *   (including the original creator if they are no longer a member); callers
 *   invoke realtime.revalidate() after mutations.
 */

import { and, asc, eq, inArray, isNull } from 'drizzle-orm';
import { isShareRole, type ShareRole } from '@open-artifact/shared';
import type { Db } from '../db/index.js';
import {
  artifacts,
  folders,
  folderItems,
  teamspaceFolders,
  teamspaceMembers,
  teamspaces,
  users,
  type FolderRow,
  type TeamspaceFolderRow,
  type TeamspaceMemberRow,
  type TeamspaceRow,
  type UserRow,
} from '../db/schema.js';
import { ApiError, notFound } from '../errors.js';
import { newId } from '../ids.js';
import { nowIso } from '../time.js';
import { domainOf, isValidEmail, normaliseEmail } from '../auth/email-address.js';
import { isPublicEmailProvider } from '../artifacts/public-domains.js';
import { FOLDER_COLORS, FOLDER_ICONS, MAX_FOLDER_DEPTH, MAX_FOLDER_NAME_LENGTH } from '../folders/service.js';
import { DEFAULT_WORKSPACE_ID } from '../workspaces/service.js';

export const TEAMSPACE_ROLES = ['admin', 'editor', 'commenter', 'viewer'] as const;
export type TeamspaceRole = (typeof TEAMSPACE_ROLES)[number];

export function isTeamspaceRole(value: unknown): value is TeamspaceRole {
  return typeof value === 'string' && (TEAMSPACE_ROLES as readonly string[]).includes(value);
}

export interface TeamspaceView {
  id: string;
  workspaceId: string;
  name: string;
  description: string;
  icon: string | null;
  color: string | null;
  defaultRole: ShareRole;
  autoJoinDomain: string | null;
  allowPublic: boolean;
  role: TeamspaceRole;
  memberCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface TeamspaceFolderView {
  id: string;
  teamspaceId: string;
  parentId: string | null;
  name: string;
  icon: string | null;
  color: string | null;
  position: number;
}

export interface TeamspaceArtifactView {
  id: string;
  slug: string;
  ownerId: string;
  type: string;
  title: string;
  version: number;
  isPublic: number;
  teamspaceId: string;
  teamspaceFolderId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface TeamspaceMemberView {
  id: string;
  email: string;
  userId: string | null;
  name: string | null;
  pending: boolean;
  role: TeamspaceRole;
  createdAt: string;
}

export interface TeamspaceListing {
  teamspaces: TeamspaceView[];
  folders: TeamspaceFolderView[];
  artifacts: TeamspaceArtifactView[];
}

type Person = Pick<UserRow, 'id' | 'email' | 'emailVerified' | 'hostId' | 'deletedAt'>;

const DOMAIN_RE = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/;

export class TeamspaceService {
  constructor(private readonly db: Db) {}

  find(id: string): TeamspaceRow | undefined {
    return this.db.select().from(teamspaces).where(eq(teamspaces.id, id)).get();
  }

  get(id: string): TeamspaceRow {
    const row = this.find(id);
    if (!row) throw notFound('teamspace');
    return row;
  }

  // ---------------------------------------------------------------------------
  // Membership & Role Resolution
  // ---------------------------------------------------------------------------

  roleOf(teamspaceId: string, person: Person | null | undefined): TeamspaceRole | null {
    if (!person || person.deletedAt) return null;
    const ts = this.find(teamspaceId);
    if (!ts) return null;

    const byUserId = this.db
      .select({ role: teamspaceMembers.role })
      .from(teamspaceMembers)
      .where(and(eq(teamspaceMembers.teamspaceId, teamspaceId), eq(teamspaceMembers.userId, person.id)))
      .get();
    if (byUserId && isTeamspaceRole(byUserId.role)) return byUserId.role;

    if (person.emailVerified === 1) {
      const email = normaliseEmail(person.email);
      const byEmail = this.db
        .select({ role: teamspaceMembers.role })
        .from(teamspaceMembers)
        .where(and(eq(teamspaceMembers.teamspaceId, teamspaceId), eq(teamspaceMembers.email, email)))
        .get();
      if (byEmail && isTeamspaceRole(byEmail.role)) return byEmail.role;

      if (!person.hostId && ts.autoJoinDomain && domainOf(email) === ts.autoJoinDomain) {
        return isShareRole(ts.defaultRole) ? ts.defaultRole : 'editor';
      }
    }

    return null;
  }

  roleOfById(teamspaceId: string, userId: string): TeamspaceRole | null {
    const person = this.db
      .select({
        id: users.id,
        email: users.email,
        emailVerified: users.emailVerified,
        hostId: users.hostId,
        deletedAt: users.deletedAt,
      })
      .from(users)
      .where(eq(users.id, userId))
      .get();
    return this.roleOf(teamspaceId, person);
  }

  canEdit(role: TeamspaceRole | null): boolean {
    return role === 'admin' || role === 'editor';
  }

  /** Link any pending Teamspace invites matching this verified user's email. */
  claimPendingInvites(user: Pick<UserRow, 'id' | 'email' | 'emailVerified'>): number {
    if (user.emailVerified !== 1) return 0;
    const email = normaliseEmail(user.email);
    const pending = this.db
      .select()
      .from(teamspaceMembers)
      .where(and(eq(teamspaceMembers.email, email), isNull(teamspaceMembers.userId)))
      .all();
    if (pending.length === 0) return 0;

    let claimed = 0;
    this.db.transaction((tx) => {
      for (const row of pending) {
        // If this user already has a row in this Teamspace under an older email, drop the duplicate pending row.
        const existing = tx
          .select({ id: teamspaceMembers.id })
          .from(teamspaceMembers)
          .where(and(eq(teamspaceMembers.teamspaceId, row.teamspaceId), eq(teamspaceMembers.userId, user.id)))
          .get();
        if (existing) {
          tx.delete(teamspaceMembers).where(eq(teamspaceMembers.id, row.id)).run();
        } else {
          tx.update(teamspaceMembers).set({ userId: user.id }).where(eq(teamspaceMembers.id, row.id)).run();
          claimed += 1;
        }
      }
    });
    return claimed;
  }

  // ---------------------------------------------------------------------------
  // CRUD
  // ---------------------------------------------------------------------------

  create(
    creator: Person,
    input: {
      name?: unknown;
      description?: unknown;
      icon?: unknown;
      color?: unknown;
      defaultRole?: unknown;
      autoJoinDomain?: unknown;
      allowPublic?: unknown;
      members?: unknown;
    },
    workspaceId: string = DEFAULT_WORKSPACE_ID,
    isInstanceAdmin = false,
  ): TeamspaceView {
    const name = requireName(input.name);
    const description = typeof input.description === 'string' ? input.description.trim().slice(0, 500) : '';
    const icon = optionalChoice('icon', input.icon, FOLDER_ICONS);
    const color = optionalChoice('color', input.color, FOLDER_COLORS);
    const defaultRole = parseDefaultRole(input.defaultRole);
    const autoJoinDomain = parseAndGuardAutoJoinDomain(input.autoJoinDomain, creator, isInstanceAdmin);
    const allowPublic = input.allowPublic === undefined ? true : Boolean(input.allowPublic);

    const timestamp = nowIso();
    const row: TeamspaceRow = {
      id: newId('ts'),
      workspaceId,
      name,
      description,
      icon,
      color,
      defaultRole,
      autoJoinDomain,
      allowPublic: allowPublic ? 1 : 0,
      createdBy: creator.id,
      createdAt: timestamp,
      updatedAt: timestamp,
    };

    const initialInvites = parseInitialMembers(input.members, creator.email);

    this.db.transaction((tx) => {
      tx.insert(teamspaces).values(row).run();
      tx.insert(teamspaceMembers)
        .values({
          id: newId('tsm'),
          teamspaceId: row.id,
          email: normaliseEmail(creator.email),
          userId: creator.id,
          role: 'admin',
          createdAt: timestamp,
        })
        .run();

      for (const invite of initialInvites) {
        const existingUser = tx
          .select({ id: users.id, deletedAt: users.deletedAt })
          .from(users)
          .where(eq(users.email, invite.email))
          .get();
        tx.insert(teamspaceMembers)
          .values({
            id: newId('tsm'),
            teamspaceId: row.id,
            email: invite.email,
            userId: existingUser && !existingUser.deletedAt ? existingUser.id : null,
            role: invite.role,
            createdAt: timestamp,
          })
          .onConflictDoNothing()
          .run();
      }
    });

    return this.viewOf(row, 'admin');
  }

  update(
    teamspaceId: string,
    actor: Person,
    changes: {
      name?: unknown;
      description?: unknown;
      icon?: unknown;
      color?: unknown;
      defaultRole?: unknown;
      autoJoinDomain?: unknown;
      allowPublic?: unknown;
    },
    isInstanceAdmin = false,
  ): TeamspaceView {
    const existing = this.get(teamspaceId);
    const role = this.roleOf(teamspaceId, actor);
    if (role !== 'admin' && !isInstanceAdmin) {
      throw new ApiError('forbidden', 'Only a Teamspace admin can change its settings.');
    }

    const set: Partial<TeamspaceRow> = { updatedAt: nowIso() };
    if (changes.name !== undefined) set.name = requireName(changes.name);
    if (changes.description !== undefined) {
      set.description = typeof changes.description === 'string' ? changes.description.trim().slice(0, 500) : '';
    }
    if (changes.icon !== undefined) set.icon = optionalChoice('icon', changes.icon, FOLDER_ICONS);
    if (changes.color !== undefined) set.color = optionalChoice('color', changes.color, FOLDER_COLORS);
    if (changes.defaultRole !== undefined) set.defaultRole = parseDefaultRole(changes.defaultRole);
    if (changes.autoJoinDomain !== undefined) {
      set.autoJoinDomain = parseAndGuardAutoJoinDomain(changes.autoJoinDomain, actor, isInstanceAdmin);
    }
    let disablingPublic = false;
    if (changes.allowPublic !== undefined) {
      if (typeof changes.allowPublic !== 'boolean') {
        throw new ApiError('validation_failed', 'allowPublic must be true or false.');
      }
      set.allowPublic = changes.allowPublic ? 1 : 0;
      disablingPublic = !changes.allowPublic && existing.allowPublic === 1;
    }

    this.db.transaction((tx) => {
      tx.update(teamspaces).set(set).where(eq(teamspaces.id, teamspaceId)).run();
      if (disablingPublic) {
        tx.update(artifacts).set({ isPublic: 0 }).where(eq(artifacts.teamspaceId, teamspaceId)).run();
      }
    });

    const updated = this.get(teamspaceId);
    return this.viewOf(updated, role ?? 'admin');
  }

  /**
   * Transactionally delete a Teamspace while preserving all artifacts by
   * unfiling them (clearing teamspace_id / teamspace_folder_id) first.
   */
  delete(teamspaceId: string, actor: Person, isInstanceAdmin = false): void {
    this.get(teamspaceId);
    const role = this.roleOf(teamspaceId, actor);
    if (role !== 'admin' && !isInstanceAdmin) {
      throw new ApiError('forbidden', 'Only a Teamspace admin can delete it.');
    }
    this.db.transaction((tx) => {
      tx.update(artifacts)
        .set({ teamspaceId: null, teamspaceFolderId: null })
        .where(eq(artifacts.teamspaceId, teamspaceId))
        .run();
      tx.delete(teamspaceFolders).where(eq(teamspaceFolders.teamspaceId, teamspaceId)).run();
      tx.delete(teamspaceMembers).where(eq(teamspaceMembers.teamspaceId, teamspaceId)).run();
      tx.delete(teamspaces).where(eq(teamspaces.id, teamspaceId)).run();
    });
  }

  // ---------------------------------------------------------------------------
  // Listing (for Sidebar, Search, Home, MCP)
  // ---------------------------------------------------------------------------

  listForUser(person: Person, workspaceId: string = DEFAULT_WORKSPACE_ID): TeamspaceListing {
    if (person.deletedAt) return { teamspaces: [], folders: [], artifacts: [] };
    const allInWs = this.db
      .select()
      .from(teamspaces)
      .where(eq(teamspaces.workspaceId, workspaceId))
      .orderBy(asc(teamspaces.name))
      .all();

    const visible: TeamspaceView[] = [];
    for (const ts of allInWs) {
      const role = this.roleOf(ts.id, person);
      if (role) visible.push(this.viewOf(ts, role));
    }

    if (visible.length === 0) return { teamspaces: [], folders: [], artifacts: [] };
    const ids = visible.map((t) => t.id);

    const folderRows = this.db
      .select()
      .from(teamspaceFolders)
      .where(inArray(teamspaceFolders.teamspaceId, ids))
      .orderBy(asc(teamspaceFolders.position), asc(teamspaceFolders.name))
      .all();

    const artifactRows = this.db
      .select({
        id: artifacts.id,
        slug: artifacts.slug,
        ownerId: artifacts.ownerId,
        type: artifacts.type,
        title: artifacts.title,
        version: artifacts.currentVersion,
        isPublic: artifacts.isPublic,
        teamspaceId: artifacts.teamspaceId,
        teamspaceFolderId: artifacts.teamspaceFolderId,
        createdAt: artifacts.createdAt,
        updatedAt: artifacts.updatedAt,
      })
      .from(artifacts)
      .where(and(eq(artifacts.workspaceId, workspaceId), inArray(artifacts.teamspaceId, ids)))
      .all();

    return {
      teamspaces: visible,
      folders: folderRows.map(toFolderView),
      artifacts: artifactRows
        .filter((a): a is typeof a & { teamspaceId: string } => a.teamspaceId !== null)
        .map((a) => ({
          id: a.id,
          slug: a.slug,
          ownerId: a.ownerId,
          type: a.type,
          title: a.title,
          version: a.version,
          isPublic: a.isPublic,
          teamspaceId: a.teamspaceId,
          teamspaceFolderId: a.teamspaceFolderId,
          createdAt: a.createdAt,
          updatedAt: a.updatedAt,
        })),
    };
  }

  /** Explicit members with linked accounts, used for mention autocomplete (avoids domain directory scraping). */
  mentionCandidatesFor(teamspaceId: string): { id: string; email: string; displayName: string | null }[] {
    const rows = this.db
      .select({ id: users.id, email: users.email, displayName: users.displayName, deletedAt: users.deletedAt })
      .from(teamspaceMembers)
      .innerJoin(users, eq(users.id, teamspaceMembers.userId))
      .where(eq(teamspaceMembers.teamspaceId, teamspaceId))
      .all();
    return rows.filter((r) => !r.deletedAt).map(({ id, email, displayName }) => ({ id, email, displayName }));
  }

  // ---------------------------------------------------------------------------
  // Members
  // ---------------------------------------------------------------------------

  members(teamspaceId: string): TeamspaceMemberView[] {
    this.get(teamspaceId);
    const rows = this.db
      .select({
        member: teamspaceMembers,
        userName: users.displayName,
        userDeleted: users.deletedAt,
      })
      .from(teamspaceMembers)
      .leftJoin(users, eq(users.id, teamspaceMembers.userId))
      .where(eq(teamspaceMembers.teamspaceId, teamspaceId))
      .orderBy(asc(teamspaceMembers.email))
      .all();

    return rows
      .filter((r) => !r.userDeleted)
      .map(({ member, userName }) => ({
        id: member.id,
        email: member.email,
        userId: member.userId,
        name: userName ?? null,
        pending: member.userId === null,
        role: isTeamspaceRole(member.role) ? member.role : 'editor',
        createdAt: member.createdAt,
      }));
  }

  addMember(
    teamspaceId: string,
    rawEmail: unknown,
    rawRole: unknown,
  ): { member: TeamspaceMemberView; members: TeamspaceMemberView[]; isNew: boolean } {
    this.get(teamspaceId);
    if (typeof rawEmail !== 'string' || !isValidEmail(rawEmail)) {
      throw new ApiError('validation_failed', 'Enter a valid email address.');
    }
    const email = normaliseEmail(rawEmail);
    const role: TeamspaceRole = rawRole === undefined ? 'editor' : requireTeamspaceRole(rawRole);

    const existingUser = this.db
      .select({ id: users.id, deletedAt: users.deletedAt })
      .from(users)
      .where(eq(users.email, email))
      .get();
    const userId = existingUser && !existingUser.deletedAt ? existingUser.id : null;

    const existing = this.db
      .select()
      .from(teamspaceMembers)
      .where(and(eq(teamspaceMembers.teamspaceId, teamspaceId), eq(teamspaceMembers.email, email)))
      .get();

    let id: string;
    if (existing) {
      id = existing.id;
      this.db
        .update(teamspaceMembers)
        .set({ role, ...(userId ? { userId } : {}) })
        .where(eq(teamspaceMembers.id, existing.id))
        .run();
    } else {
      id = newId('tsm');
      this.db
        .insert(teamspaceMembers)
        .values({
          id,
          teamspaceId,
          email,
          userId,
          role,
          createdAt: nowIso(),
        })
        .run();
    }

    const all = this.members(teamspaceId);
    const member = all.find((m) => m.id === id) ?? all[0]!;
    return { member, members: all, isNew: !existing };
  }

  hasPendingInvite(email: string): boolean {
    const normalised = normaliseEmail(email);
    const row = this.db
      .select({ id: teamspaceMembers.id })
      .from(teamspaceMembers)
      .where(eq(teamspaceMembers.email, normalised))
      .get();
    return row !== undefined;
  }

  updateMemberRole(teamspaceId: string, memberId: string, rawRole: unknown): TeamspaceMemberView[] {
    this.get(teamspaceId);
    const role = requireTeamspaceRole(rawRole);
    const existing = this.db
      .select()
      .from(teamspaceMembers)
      .where(and(eq(teamspaceMembers.teamspaceId, teamspaceId), eq(teamspaceMembers.id, memberId)))
      .get();
    if (!existing) throw notFound('member');

    if (existing.role === 'admin' && role !== 'admin') {
      this.ensureAnotherAdminExists(teamspaceId, existing.id);
    }

    this.db.update(teamspaceMembers).set({ role }).where(eq(teamspaceMembers.id, existing.id)).run();
    return this.members(teamspaceId);
  }

  removeMember(teamspaceId: string, memberId: string): { removed: TeamspaceMemberRow; members: TeamspaceMemberView[] } {
    this.get(teamspaceId);
    const existing = this.db
      .select()
      .from(teamspaceMembers)
      .where(and(eq(teamspaceMembers.teamspaceId, teamspaceId), eq(teamspaceMembers.id, memberId)))
      .get();
    if (!existing) throw notFound('member');

    if (existing.role === 'admin') {
      this.ensureAnotherAdminExists(teamspaceId, existing.id);
    }

    this.db.delete(teamspaceMembers).where(eq(teamspaceMembers.id, existing.id)).run();
    return { removed: existing, members: this.members(teamspaceId) };
  }

  private ensureAnotherAdminExists(teamspaceId: string, excludingMemberId: string): void {
    const admins = this.db
      .select({ id: teamspaceMembers.id })
      .from(teamspaceMembers)
      .where(and(eq(teamspaceMembers.teamspaceId, teamspaceId), eq(teamspaceMembers.role, 'admin')))
      .all()
      .filter((a) => a.id !== excludingMemberId);
    if (admins.length === 0) {
      throw new ApiError('validation_failed', 'A Teamspace must keep at least one admin. Promote another member first.');
    }
  }

  // ---------------------------------------------------------------------------
  // Canonical Teamspace Subfolders
  // ---------------------------------------------------------------------------

  createFolder(
    teamspaceId: string,
    actor: Person,
    input: { name?: unknown; parentId?: unknown; icon?: unknown; color?: unknown },
  ): TeamspaceFolderView {
    this.get(teamspaceId);
    if (!this.canEdit(this.roleOf(teamspaceId, actor))) {
      throw new ApiError('forbidden', 'Only Teamspace editors and admins can create folders.');
    }
    const parentId = input.parentId === undefined || input.parentId === null ? null : String(input.parentId);
    if (parentId) {
      const parent = this.requireFolder(teamspaceId, parentId);
      if (this.folderDepth(teamspaceId, parent.id) + 1 >= MAX_FOLDER_DEPTH) {
        throw new ApiError('validation_failed', `Folders can nest at most ${MAX_FOLDER_DEPTH} levels deep.`);
      }
    }

    const siblings = this.db
      .select({ position: teamspaceFolders.position })
      .from(teamspaceFolders)
      .where(
        and(
          eq(teamspaceFolders.teamspaceId, teamspaceId),
          parentId === null ? isNull(teamspaceFolders.parentId) : eq(teamspaceFolders.parentId, parentId),
        ),
      )
      .all();
    const position = siblings.reduce((max, s) => Math.max(max, s.position), -1) + 1;

    const timestamp = nowIso();
    const row: TeamspaceFolderRow = {
      id: newId('tsf'),
      teamspaceId,
      parentId,
      name: requireName(input.name),
      icon: optionalChoice('icon', input.icon, FOLDER_ICONS),
      color: optionalChoice('color', input.color, FOLDER_COLORS),
      position,
      isPublic: 0,
      expiresAt: null,
      createdBy: actor.id,
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    this.db.insert(teamspaceFolders).values(row).run();
    return toFolderView(row);
  }

  updateFolder(
    teamspaceId: string,
    folderId: string,
    actor: Person,
    changes: { name?: unknown; parentId?: unknown; icon?: unknown; color?: unknown; position?: unknown },
  ): TeamspaceFolderView {
    this.get(teamspaceId);
    if (!this.canEdit(this.roleOf(teamspaceId, actor))) {
      throw new ApiError('forbidden', 'Only Teamspace editors and admins can edit folders.');
    }
    const existing = this.requireFolder(teamspaceId, folderId);
    const set: Partial<TeamspaceFolderRow> = { updatedAt: nowIso() };
    if (changes.name !== undefined) set.name = requireName(changes.name);
    if (changes.icon !== undefined) set.icon = optionalChoice('icon', changes.icon, FOLDER_ICONS);
    if (changes.color !== undefined) set.color = optionalChoice('color', changes.color, FOLDER_COLORS);
    if (changes.position !== undefined) {
      if (typeof changes.position !== 'number' || !Number.isInteger(changes.position) || changes.position < 0) {
        throw new ApiError('validation_failed', 'position must be a non-negative integer.');
      }
      set.position = changes.position;
    }
    if (changes.parentId !== undefined) {
      const nextParent = changes.parentId === null ? null : String(changes.parentId);
      if (nextParent === existing.id) throw new ApiError('validation_failed', 'A folder cannot be placed inside itself.');
      if (nextParent) {
        this.requireFolder(teamspaceId, nextParent);
        // Prevent cycles
        let cursor: string | null = nextParent;
        const seen = new Set<string>();
        while (cursor && !seen.has(cursor)) {
          seen.add(cursor);
          if (cursor === existing.id) throw new ApiError('validation_failed', 'Cannot move a folder into one of its subfolders.');
          cursor = this.db.select({ parentId: teamspaceFolders.parentId }).from(teamspaceFolders).where(eq(teamspaceFolders.id, cursor)).get()?.parentId ?? null;
        }
        if (this.folderDepth(teamspaceId, nextParent) + 1 >= MAX_FOLDER_DEPTH) {
          throw new ApiError('validation_failed', `Folders can nest at most ${MAX_FOLDER_DEPTH} levels deep.`);
        }
      }
      set.parentId = nextParent;
    }
    this.db.update(teamspaceFolders).set(set).where(eq(teamspaceFolders.id, existing.id)).run();
    return toFolderView(this.requireFolder(teamspaceId, existing.id));
  }

  deleteFolder(teamspaceId: string, folderId: string, actor: Person): void {
    this.get(teamspaceId);
    if (!this.canEdit(this.roleOf(teamspaceId, actor))) {
      throw new ApiError('forbidden', 'Only Teamspace editors and admins can delete folders.');
    }
    const existing = this.requireFolder(teamspaceId, folderId);
    const toDelete = this.collectSubtreeFolderIds(teamspaceId, existing.id);

    this.db.transaction((tx) => {
      // Move artifacts inside deleted folders up to Teamspace root (preserving them inside the Teamspace).
      tx.update(artifacts)
        .set({ teamspaceFolderId: null })
        .where(and(eq(artifacts.teamspaceId, teamspaceId), inArray(artifacts.teamspaceFolderId, toDelete)))
        .run();
      tx.delete(teamspaceFolders).where(inArray(teamspaceFolders.id, toDelete)).run();
    });
  }

  /**
   * Move a personal folder (and its subfolders + caller-owned artifacts) into a
   * Teamspace (optionally inside a Teamspace subfolder).
   */
  movePersonalFolderToTeamspace(
    personalFolderId: string,
    actor: Person,
    target: { teamspaceId: string; parentFolderId?: string | null },
  ): { folder: TeamspaceFolderView; movedArtifacts: number } {
    const dest = this.get(target.teamspaceId);
    if (!this.canEdit(this.roleOf(dest.id, actor))) {
      throw new ApiError('forbidden', 'Only Teamspace editors and admins can move folders here.');
    }

    const root = this.db
      .select()
      .from(folders)
      .where(and(eq(folders.id, personalFolderId), eq(folders.userId, actor.id)))
      .get();
    if (!root) throw notFound('folder');
    if (root.workspaceId !== dest.workspaceId) {
      throw new ApiError('validation_failed', 'Cannot move a folder into a Teamspace in a different workspace.');
    }

    const parentFolderId = target.parentFolderId ?? null;
    if (parentFolderId) this.requireFolder(dest.id, parentFolderId);
    const destDepth = parentFolderId ? this.folderDepth(dest.id, parentFolderId) + 1 : 0;

    // Collect the entire personal folder subtree in BFS order (parents before children).
    const allPersonal = this.db
      .select()
      .from(folders)
      .where(and(eq(folders.userId, actor.id), eq(folders.workspaceId, root.workspaceId)))
      .all();
    const subtree: { row: FolderRow; relDepth: number }[] = [{ row: root, relDepth: 1 }];
    const visited = new Set<string>([root.id]);
    let maxRelDepth = 1;
    for (let i = 0; i < subtree.length; i += 1) {
      const current = subtree[i]!;
      for (const candidate of allPersonal) {
        if (candidate.parentId === current.row.id && !visited.has(candidate.id)) {
          visited.add(candidate.id);
          const relDepth = current.relDepth + 1;
          if (relDepth > maxRelDepth) maxRelDepth = relDepth;
          subtree.push({ row: candidate, relDepth });
        }
      }
    }

    if (destDepth + maxRelDepth > MAX_FOLDER_DEPTH) {
      throw new ApiError('validation_failed', `Folders can nest at most ${MAX_FOLDER_DEPTH} levels deep.`);
    }

    const siblings = this.db
      .select({ position: teamspaceFolders.position })
      .from(teamspaceFolders)
      .where(
        and(
          eq(teamspaceFolders.teamspaceId, dest.id),
          parentFolderId === null ? isNull(teamspaceFolders.parentId) : eq(teamspaceFolders.parentId, parentFolderId),
        ),
      )
      .all();
    const rootPosition = siblings.reduce((max, s) => Math.max(max, s.position), -1) + 1;
    const timestamp = nowIso();
    const idMap = new Map<string, string>();
    let movedArtifacts = 0;

    this.db.transaction((tx) => {
      for (const { row } of subtree) {
        const nextId = newId('tsf');
        idMap.set(row.id, nextId);
        const mappedParent = row.id === root.id ? parentFolderId : (idMap.get(row.parentId ?? '') ?? null);
        tx.insert(teamspaceFolders)
          .values({
            id: nextId,
            teamspaceId: dest.id,
            parentId: mappedParent,
            name: row.name,
            icon: row.icon,
            color: row.color,
            position: row.id === root.id ? rootPosition : row.position,
            createdBy: actor.id,
            createdAt: timestamp,
            updatedAt: timestamp,
          })
          .run();
      }

      const subtreeIds = [...visited];
      const items = tx
        .select()
        .from(folderItems)
        .where(and(eq(folderItems.userId, actor.id), inArray(folderItems.folderId, subtreeIds)))
        .all();

      for (const item of items) {
        const art = tx.select().from(artifacts).where(eq(artifacts.id, item.artifactId)).get();
        if (!art || art.ownerId !== actor.id || art.workspaceId !== dest.workspaceId) continue;
        const nextFolderId = idMap.get(item.folderId) ?? null;
        tx.update(artifacts)
          .set({
            teamspaceId: dest.id,
            teamspaceFolderId: nextFolderId,
            ...(dest.allowPublic === 0 ? { isPublic: 0 } : {}),
          })
          .where(eq(artifacts.id, art.id))
          .run();
        tx.delete(folderItems)
          .where(and(eq(folderItems.userId, actor.id), eq(folderItems.artifactId, art.id)))
          .run();
        movedArtifacts += 1;
      }

      // Remove the moved personal folder subtree if no unowned filed items remain inside it.
      const remaining = tx
        .select({ artifactId: folderItems.artifactId })
        .from(folderItems)
        .where(and(eq(folderItems.userId, actor.id), inArray(folderItems.folderId, subtreeIds)))
        .all();
      if (remaining.length === 0) {
        tx.delete(folders).where(and(eq(folders.userId, actor.id), inArray(folders.id, subtreeIds))).run();
      }
    });

    const newRootId = idMap.get(root.id)!;
    return { folder: toFolderView(this.requireFolder(dest.id, newRootId)), movedArtifacts };
  }

  /**
   * Move a Teamspace subfolder to another Teamspace (or out to personal My Folders).
   */
  moveTeamspaceFolder(
    sourceTeamspaceId: string,
    folderId: string,
    actor: Person,
    target: { targetTeamspaceId: string | null; targetParentId?: string | null },
  ): { teamspaceId: string | null; folderId: string; movedArtifacts: number } {
    const source = this.get(sourceTeamspaceId);
    if (!this.canEdit(this.roleOf(source.id, actor))) {
      throw new ApiError('forbidden', 'Only Teamspace editors and admins can move folders.');
    }
    const existing = this.requireFolder(source.id, folderId);
    const targetParentId = target.targetParentId ?? null;

    // Same teamspace: delegate to updateFolder.
    if (target.targetTeamspaceId === source.id) {
      const updated = this.updateFolder(source.id, folderId, actor, { parentId: targetParentId });
      return { teamspaceId: source.id, folderId: updated.id, movedArtifacts: 0 };
    }

    // Collect source subtree in BFS order.
    const allSource = this.db
      .select()
      .from(teamspaceFolders)
      .where(eq(teamspaceFolders.teamspaceId, source.id))
      .all();
    const subtree: { row: TeamspaceFolderRow; relDepth: number }[] = [{ row: existing, relDepth: 1 }];
    const visited = new Set<string>([existing.id]);
    let maxRelDepth = 1;
    for (let i = 0; i < subtree.length; i += 1) {
      const current = subtree[i]!;
      for (const candidate of allSource) {
        if (candidate.parentId === current.row.id && !visited.has(candidate.id)) {
          visited.add(candidate.id);
          const relDepth = current.relDepth + 1;
          if (relDepth > maxRelDepth) maxRelDepth = relDepth;
          subtree.push({ row: candidate, relDepth });
        }
      }
    }
    const subtreeIds = [...visited];
    const timestamp = nowIso();

    // Branch A: move to another Teamspace
    if (target.targetTeamspaceId !== null) {
      const dest = this.get(target.targetTeamspaceId);
      if (dest.workspaceId !== source.workspaceId) {
        throw new ApiError('validation_failed', 'Cannot move a folder across different workspaces.');
      }
      if (!this.canEdit(this.roleOf(dest.id, actor))) {
        throw new ApiError('forbidden', 'Only Teamspace editors and admins can place folders in the destination Teamspace.');
      }
      if (targetParentId) this.requireFolder(dest.id, targetParentId);
      const destDepth = targetParentId ? this.folderDepth(dest.id, targetParentId) + 1 : 0;
      if (destDepth + maxRelDepth > MAX_FOLDER_DEPTH) {
        throw new ApiError('validation_failed', `Folders can nest at most ${MAX_FOLDER_DEPTH} levels deep.`);
      }

      const siblings = this.db
        .select({ position: teamspaceFolders.position })
        .from(teamspaceFolders)
        .where(
          and(
            eq(teamspaceFolders.teamspaceId, dest.id),
            targetParentId === null ? isNull(teamspaceFolders.parentId) : eq(teamspaceFolders.parentId, targetParentId),
          ),
        )
        .all();
      const rootPosition = siblings.reduce((max, s) => Math.max(max, s.position), -1) + 1;
      const isSourceAdmin = this.roleOf(source.id, actor) === 'admin';
      let movedArtifacts = 0;

      this.db.transaction((tx) => {
        tx.update(teamspaceFolders)
          .set({ teamspaceId: dest.id, updatedAt: timestamp })
          .where(inArray(teamspaceFolders.id, subtreeIds))
          .run();
        tx.update(teamspaceFolders)
          .set({ parentId: targetParentId, position: rootPosition, updatedAt: timestamp })
          .where(eq(teamspaceFolders.id, existing.id))
          .run();
        if (isSourceAdmin) {
          const res = tx
            .update(artifacts)
            .set({
              teamspaceId: dest.id,
              ...(dest.allowPublic === 0 ? { isPublic: 0 } : {}),
            })
            .where(and(eq(artifacts.teamspaceId, source.id), inArray(artifacts.teamspaceFolderId, subtreeIds)))
            .run();
          movedArtifacts = res.changes;
        } else {
          // Non-admin editors may only move their own artifacts into another Teamspace;
          // other members' artifacts stay safely at the source Teamspace root.
          const ownRes = tx
            .update(artifacts)
            .set({
              teamspaceId: dest.id,
              ...(dest.allowPublic === 0 ? { isPublic: 0 } : {}),
            })
            .where(
              and(
                eq(artifacts.teamspaceId, source.id),
                eq(artifacts.ownerId, actor.id),
                inArray(artifacts.teamspaceFolderId, subtreeIds),
              ),
            )
            .run();
          movedArtifacts = ownRes.changes;
          tx.update(artifacts)
            .set({ teamspaceFolderId: null })
            .where(
              and(
                eq(artifacts.teamspaceId, source.id),
                inArray(artifacts.teamspaceFolderId, subtreeIds),
              ),
            )
            .run();
        }
      });

      return { teamspaceId: dest.id, folderId: existing.id, movedArtifacts };
    }

    // Branch B: move out of Teamspace into caller's personal My Folders
    let destPersonalDepth = 0;
    if (targetParentId) {
      const parentPersonal = this.db
        .select()
        .from(folders)
        .where(and(eq(folders.id, targetParentId), eq(folders.userId, actor.id)))
        .get();
      if (!parentPersonal) throw notFound('folder');
      if (parentPersonal.workspaceId !== source.workspaceId) {
        throw new ApiError('validation_failed', 'Cannot move a folder into a different workspace.');
      }
      let cursor: string | null = parentPersonal.id;
      const seen = new Set<string>();
      while (cursor && !seen.has(cursor)) {
        seen.add(cursor);
        destPersonalDepth += 1;
        cursor = this.db.select({ parentId: folders.parentId }).from(folders).where(eq(folders.id, cursor)).get()?.parentId ?? null;
      }
    }
    if (destPersonalDepth + maxRelDepth > MAX_FOLDER_DEPTH) {
      throw new ApiError('validation_failed', `Folders can nest at most ${MAX_FOLDER_DEPTH} levels deep.`);
    }

    const personalSiblings = this.db
      .select({ position: folders.position })
      .from(folders)
      .where(
        and(
          eq(folders.userId, actor.id),
          eq(folders.workspaceId, source.workspaceId),
          targetParentId === null ? isNull(folders.parentId) : eq(folders.parentId, targetParentId),
        ),
      )
      .all();
    const rootPosition = personalSiblings.reduce((max, s) => Math.max(max, s.position), -1) + 1;
    const idMap = new Map<string, string>();
    let movedArtifacts = 0;

    this.db.transaction((tx) => {
      for (const { row } of subtree) {
        const nextId = newId('fld');
        idMap.set(row.id, nextId);
        const mappedParent = row.id === existing.id ? targetParentId : (idMap.get(row.parentId ?? '') ?? null);
        tx.insert(folders)
          .values({
            id: nextId,
            userId: actor.id,
            parentId: mappedParent,
            name: row.name,
            icon: row.icon,
            color: row.color,
            position: row.id === existing.id ? rootPosition : row.position,
            createdAt: timestamp,
            updatedAt: timestamp,
            workspaceId: source.workspaceId,
            isPublic: 0,
            expiresAt: null,
            workspaceRole: null,
          })
          .run();
      }

      const subtreeArtifacts = tx
        .select()
        .from(artifacts)
        .where(and(eq(artifacts.teamspaceId, source.id), inArray(artifacts.teamspaceFolderId, subtreeIds)))
        .all();

      for (const art of subtreeArtifacts) {
        if (art.ownerId !== actor.id) {
          // Leave other members' artifacts safely at Teamspace root.
          tx.update(artifacts).set({ teamspaceFolderId: null }).where(eq(artifacts.id, art.id)).run();
          continue;
        }
        const nextPersonalFolderId = idMap.get(art.teamspaceFolderId ?? '') ?? idMap.get(existing.id)!;
        tx.update(artifacts)
          .set({ teamspaceId: null, teamspaceFolderId: null })
          .where(eq(artifacts.id, art.id))
          .run();
        tx.delete(folderItems)
          .where(and(eq(folderItems.userId, actor.id), eq(folderItems.artifactId, art.id)))
          .run();
        tx.insert(folderItems)
          .values({
            id: newId('fit'),
            userId: actor.id,
            artifactId: art.id,
            folderId: nextPersonalFolderId,
            position: movedArtifacts,
            createdAt: timestamp,
          })
          .run();
        movedArtifacts += 1;
      }

      tx.delete(teamspaceFolders).where(inArray(teamspaceFolders.id, subtreeIds)).run();
    });

    return { teamspaceId: null, folderId: idMap.get(existing.id)!, movedArtifacts };
  }

  // ---------------------------------------------------------------------------
  // Moving Artifacts Into / Out of a Teamspace
  // ---------------------------------------------------------------------------

  moveArtifact(
    artifactId: string,
    actor: Person,
    target: { teamspaceId: string | null; folderId?: string | null },
  ): { artifactId: string; teamspaceId: string | null; teamspaceFolderId: string | null } {
    const artifact = this.db.select().from(artifacts).where(eq(artifacts.id, artifactId)).get();
    if (!artifact) throw notFound('artifact');

    // Moving OUT of a Teamspace
    if (target.teamspaceId === null) {
      if (artifact.teamspaceId) {
        const curRole = this.roleOf(artifact.teamspaceId, actor);
        const isCreatorMember = artifact.ownerId === actor.id && curRole !== null;
        if (curRole !== 'admin' && !isCreatorMember) {
          throw new ApiError('forbidden', 'Only a Teamspace admin or the artifact creator can move it out of the Teamspace.');
        }
      } else if (artifact.ownerId !== actor.id) {
        throw new ApiError('forbidden', 'Only the owner can move this artifact.');
      }

      this.db
        .update(artifacts)
        .set({ teamspaceId: null, teamspaceFolderId: null })
        .where(eq(artifacts.id, artifact.id))
        .run();
      return { artifactId: artifact.id, teamspaceId: null, teamspaceFolderId: null };
    }

    // Moving INTO a Teamspace (or between folders within a Teamspace)
    const dest = this.get(target.teamspaceId);
    if (dest.workspaceId !== artifact.workspaceId) {
      throw new ApiError('validation_failed', 'Cannot move an artifact into a Teamspace in a different workspace.');
    }
    const destRole = this.roleOf(dest.id, actor);
    if (!this.canEdit(destRole)) {
      throw new ApiError('forbidden', 'Only Teamspace editors and admins can place artifacts here.');
    }

    // Verify caller has permission on the source artifact
    if (artifact.teamspaceId) {
      const srcRole = this.roleOf(artifact.teamspaceId, actor);
      if (artifact.teamspaceId === dest.id) {
        if (!this.canEdit(srcRole)) throw new ApiError('forbidden', 'Only Teamspace editors and admins can reorganize artifacts.');
      } else {
        const isCreatorMember = artifact.ownerId === actor.id && srcRole !== null;
        if (srcRole !== 'admin' && !isCreatorMember) {
          throw new ApiError('forbidden', 'Only a Teamspace admin or the creator can move an artifact to another Teamspace.');
        }
      }
    } else if (artifact.ownerId !== actor.id) {
      throw new ApiError('forbidden', 'Only the owner can move a personal artifact into a Teamspace.');
    }

    const folderId = target.folderId ?? null;
    if (folderId) {
      this.requireFolder(dest.id, folderId);
    }

    this.db.transaction((tx) => {
      tx.update(artifacts)
        .set({
          teamspaceId: dest.id,
          teamspaceFolderId: folderId,
          ...(dest.allowPublic === 0 ? { isPublic: 0 } : {}),
        })
        .where(eq(artifacts.id, artifact.id))
        .run();
      // Remove personal filing for the mover so it doesn't show up twice in the sidebar.
      tx.delete(folderItems)
        .where(and(eq(folderItems.userId, actor.id), eq(folderItems.artifactId, artifact.id)))
        .run();
    });

    return { artifactId: artifact.id, teamspaceId: dest.id, teamspaceFolderId: folderId };
  }

  /**
   * Before deleting a user account, transfer ownership of any Teamspace
   * artifacts they created to a live Teamspace admin (or usr_unclaimed) so
   * team IP is preserved and owner_id never dangles.
   */
  reassignBeforeUserDeletion(userId: string): void {
    const owned = this.db
      .select({ id: artifacts.id, teamspaceId: artifacts.teamspaceId })
      .from(artifacts)
      .where(eq(artifacts.ownerId, userId))
      .all()
      .filter((a): a is { id: string; teamspaceId: string } => a.teamspaceId !== null);

    for (const art of owned) {
      const admin = this.db
        .select({ userId: teamspaceMembers.userId })
        .from(teamspaceMembers)
        .where(and(eq(teamspaceMembers.teamspaceId, art.teamspaceId), eq(teamspaceMembers.role, 'admin')))
        .all()
        .find((m) => m.userId && m.userId !== userId);
      const nextOwner = admin?.userId ?? 'usr_unclaimed';
      this.db.update(artifacts).set({ ownerId: nextOwner }).where(eq(artifacts.id, art.id)).run();
    }
  }

  // ---------------------------------------------------------------------------
  // Internal helpers
  // ---------------------------------------------------------------------------

  private viewOf(row: TeamspaceRow, role: TeamspaceRole): TeamspaceView {
    const memberCount = this.db
      .select({ id: teamspaceMembers.id })
      .from(teamspaceMembers)
      .where(eq(teamspaceMembers.teamspaceId, row.id))
      .all().length;
    return {
      id: row.id,
      workspaceId: row.workspaceId,
      name: row.name,
      description: row.description,
      icon: row.icon,
      color: row.color,
      defaultRole: isShareRole(row.defaultRole) ? row.defaultRole : 'editor',
      autoJoinDomain: row.autoJoinDomain,
      allowPublic: row.allowPublic === 1,
      role,
      memberCount,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  private requireFolder(teamspaceId: string, folderId: string): TeamspaceFolderRow {
    const row = this.db
      .select()
      .from(teamspaceFolders)
      .where(and(eq(teamspaceFolders.teamspaceId, teamspaceId), eq(teamspaceFolders.id, folderId)))
      .get();
    if (!row) throw notFound('folder');
    return row;
  }

  private folderDepth(teamspaceId: string, folderId: string): number {
    let depth = 0;
    let cursor: string | null = folderId;
    const seen = new Set<string>();
    while (cursor && !seen.has(cursor) && depth <= MAX_FOLDER_DEPTH + 2) {
      seen.add(cursor);
      const row = this.db
        .select({ parentId: teamspaceFolders.parentId })
        .from(teamspaceFolders)
        .where(and(eq(teamspaceFolders.teamspaceId, teamspaceId), eq(teamspaceFolders.id, cursor)))
        .get();
      if (!row?.parentId) break;
      depth += 1;
      cursor = row.parentId;
    }
    return depth;
  }

  private collectSubtreeFolderIds(teamspaceId: string, rootId: string): string[] {
    const all = this.db
      .select({ id: teamspaceFolders.id, parentId: teamspaceFolders.parentId })
      .from(teamspaceFolders)
      .where(eq(teamspaceFolders.teamspaceId, teamspaceId))
      .all();
    const result = [rootId];
    const seen = new Set(result);
    let idx = 0;
    while (idx < result.length) {
      const current = result[idx++]!;
      for (const f of all) {
        if (f.parentId === current && !seen.has(f.id)) {
          seen.add(f.id);
          result.push(f.id);
        }
      }
    }
    return result;
  }
}

function toFolderView(row: TeamspaceFolderRow): TeamspaceFolderView {
  return {
    id: row.id,
    teamspaceId: row.teamspaceId,
    parentId: row.parentId,
    name: row.name,
    icon: row.icon,
    color: row.color,
    position: row.position,
  };
}

function requireName(value: unknown): string {
  const name = typeof value === 'string' ? value.trim() : '';
  if (!name) throw new ApiError('validation_failed', 'A name is required.');
  if (name.length > MAX_FOLDER_NAME_LENGTH) {
    throw new ApiError('validation_failed', `Name is at most ${MAX_FOLDER_NAME_LENGTH} characters.`);
  }
  return name;
}

function optionalChoice<const T extends readonly string[]>(field: string, value: unknown, allowed: T): T[number] | null {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string' || !allowed.includes(value)) {
    throw new ApiError('validation_failed', `${field} must be one of: ${allowed.join(', ')}.`);
  }
  return value as T[number];
}

function requireTeamspaceRole(value: unknown): TeamspaceRole {
  if (!isTeamspaceRole(value)) {
    throw new ApiError('validation_failed', 'role must be "admin", "editor", "commenter", or "viewer".');
  }
  return value;
}

function parseDefaultRole(value: unknown): ShareRole {
  if (value === undefined || value === null || value === '') return 'editor';
  if (isShareRole(value)) return value;
  throw new ApiError('validation_failed', 'defaultRole must be "viewer", "commenter", or "editor".');
}

function parseAndGuardAutoJoinDomain(value: unknown, caller: Person, isInstanceAdmin: boolean): string | null {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string') throw new ApiError('validation_failed', 'autoJoinDomain must be a domain string or null.');
  const cleaned = value.trim().toLowerCase().replace(/^@+/, '');
  if (!cleaned) return null;
  if (cleaned.length > 253 || !DOMAIN_RE.test(cleaned)) {
    throw new ApiError('validation_failed', `"${value}" is not a valid email domain (e.g. company.com).`);
  }
  if (isPublicEmailProvider(cleaned)) {
    throw new ApiError(
      'validation_failed',
      `"${cleaned}" is a public consumer email provider and cannot be used for Teamspace auto-join.`,
    );
  }
  if (!isInstanceAdmin) {
    const callerDomain = domainOf(normaliseEmail(caller.email));
    if (caller.emailVerified !== 1 || !callerDomain) {
      throw new ApiError('forbidden', 'Verify your organization email address before enabling domain auto-join.');
    }
    if (cleaned !== callerDomain) {
      throw new ApiError('forbidden', `You can only enable domain auto-join for your own email domain (${callerDomain}).`);
    }
  }
  return cleaned;
}

function parseInitialMembers(value: unknown, creatorEmail: string): { email: string; role: TeamspaceRole }[] {
  if (!Array.isArray(value)) return [];
  const creatorNorm = normaliseEmail(creatorEmail);
  const out: { email: string; role: TeamspaceRole }[] = [];
  const seen = new Set<string>([creatorNorm]);
  for (const item of value) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as { email?: unknown; role?: unknown };
    if (typeof rec.email !== 'string' || !isValidEmail(rec.email)) continue;
    const email = normaliseEmail(rec.email);
    if (seen.has(email)) continue;
    seen.add(email);
    const role = rec.role === undefined ? 'editor' : requireTeamspaceRole(rec.role);
    out.push({ email, role });
  }
  return out;
}
