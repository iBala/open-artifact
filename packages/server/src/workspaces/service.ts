/**
 * Workspaces: the tenants inside an instance (DASHBOARDS_PRD.md §4).
 *
 * Artifacts, folders and templates belong to a workspace. People belong to
 * several and work in one at a time. Every access decision asks one question
 * of this module: is this person a member of the artifact's workspace? The
 * access layer reads the answer through the facts SharingService builds, so
 * there is exactly one place it is checked.
 *
 * A standalone install has one default workspace with open membership: every
 * account that signed in directly (by email or Google, not through a host) is
 * a member without needing a row, which is what keeps today's behaviour
 * unchanged for everybody, including accounts created before workspaces. Rows
 * in workspace_members are still written for them (the upgrade writes one per
 * existing account), and are where an admin role is held.
 *
 * People a host signed in (users.host_id set) are members only where they have
 * a row: the workspaces their host's role map put them in.
 */

import { and, asc, eq, inArray } from 'drizzle-orm';
import { isShareRole, type ShareRole } from '@open-artifact/shared';
import type { Db } from '../db/index.js';
import {
  users,
  workspaces,
  workspaceMembers,
  type UserRow,
  type WorkspaceRow,
} from '../db/schema.js';
import { ApiError, notFound } from '../errors.js';
import { newId } from '../ids.js';
import { nowIso } from '../time.js';

export const DEFAULT_WORKSPACE_ID = 'wsp_default';

export const WORKSPACE_ROLES = ['member', 'admin'] as const;
export type WorkspaceRole = (typeof WORKSPACE_ROLES)[number];

export function isWorkspaceRole(value: unknown): value is WorkspaceRole {
  return value === 'member' || value === 'admin';
}

export interface WorkspaceView {
  id: string;
  name: string;
  isDefault: boolean;
  allowPublic: boolean;
  /** Default workspace-wide role applied to newly created artifacts, or null for private. */
  defaultShareRole: ShareRole | null;
  /** Lowercase email domains whose direct accounts automatically belong to this workspace. */
  autoJoinDomains: string[];
  /** The caller's role in it. */
  role: WorkspaceRole;
}

export interface MemberView {
  userId: string;
  email: string;
  name: string | null;
  role: WorkspaceRole;
  /** Set for people a host signed in. */
  hostId: string | null;
}

type Person = Pick<UserRow, 'id' | 'hostId' | 'deletedAt'> & { email?: string | null };

export class WorkspaceService {
  constructor(
    private readonly db: Db,
    /** Instance admins (ADMIN_EMAILS) administer every workspace. */
    private readonly isInstanceAdmin: (user: Pick<UserRow, 'email'>) => boolean = () => false,
  ) {}

  /** The default workspace, created here if an install somehow lost it. */
  defaultWorkspace(): WorkspaceRow {
    const found = this.db.select().from(workspaces).where(eq(workspaces.isDefault, 1)).get();
    if (found) return found;
    const timestamp = nowIso();
    const row: WorkspaceRow = {
      id: DEFAULT_WORKSPACE_ID,
      name: 'Default',
      isDefault: 1,
      openMembership: 1,
      allowPublic: 1,
      defaultShareRole: null,
      autoJoinDomains: null,
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    this.db.insert(workspaces).values(row).onConflictDoNothing().run();
    return this.db.select().from(workspaces).where(eq(workspaces.id, DEFAULT_WORKSPACE_ID)).get() ?? row;
  }

  find(id: string): WorkspaceRow | undefined {
    return this.db.select().from(workspaces).where(eq(workspaces.id, id)).get();
  }

  get(id: string): WorkspaceRow {
    const found = this.find(id);
    if (!found) throw notFound('workspace');
    return found;
  }

  all(): WorkspaceRow[] {
    return this.db.select().from(workspaces).orderBy(asc(workspaces.createdAt)).all();
  }

  create(input: {
    name: string;
    allowPublic?: boolean;
    defaultShareRole?: unknown;
    autoJoinDomains?: unknown;
    createdBy?: string | null;
  }): WorkspaceRow {
    const name = requireName(input.name);
    const defaultShareRole =
      input.defaultShareRole === undefined ? null : parseDefaultShareRole(input.defaultShareRole);
    const domains = input.autoJoinDomains === undefined ? [] : parseAutoJoinDomainsInput(input.autoJoinDomains);
    const timestamp = nowIso();
    const row: WorkspaceRow = {
      id: newId('wsp'),
      name,
      isDefault: 0,
      openMembership: 0,
      allowPublic: input.allowPublic === false ? 0 : 1,
      defaultShareRole,
      autoJoinDomains: domains.length > 0 ? JSON.stringify(domains) : null,
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    this.db.insert(workspaces).values(row).run();
    if (input.createdBy) this.setMember(row.id, input.createdBy, 'admin');
    return row;
  }

  update(
    id: string,
    changes: { name?: unknown; allowPublic?: unknown; defaultShareRole?: unknown; autoJoinDomains?: unknown },
  ): WorkspaceRow {
    const row = this.get(id);
    const set: Partial<WorkspaceRow> = { updatedAt: nowIso() };
    if (changes.name !== undefined) set.name = requireName(changes.name);
    if (changes.allowPublic !== undefined) {
      if (typeof changes.allowPublic !== 'boolean') throw new ApiError('validation_failed', 'allowPublic must be true or false.');
      set.allowPublic = changes.allowPublic ? 1 : 0;
    }
    if (changes.defaultShareRole !== undefined) {
      set.defaultShareRole = parseDefaultShareRole(changes.defaultShareRole);
    }
    if (changes.autoJoinDomains !== undefined) {
      const domains = parseAutoJoinDomainsInput(changes.autoJoinDomains);
      set.autoJoinDomains = domains.length > 0 ? JSON.stringify(domains) : null;
    }
    this.db.update(workspaces).set(set).where(eq(workspaces.id, row.id)).run();
    return this.get(id);
  }

  /** The default workspace-wide share role stamped onto newly created artifacts, or null for private. */
  defaultShareRoleFor(workspaceId: string): ShareRole | null {
    const row = this.find(workspaceId);
    if (!row?.defaultShareRole) return null;
    return isShareRole(row.defaultShareRole) ? row.defaultShareRole : null;
  }

  /** Whether a direct user's email matches one of this workspace's auto-join domains. */
  matchesAutoJoinDomain(workspace: Pick<WorkspaceRow, 'autoJoinDomains'>, email: string | null | undefined): boolean {
    const domain = emailDomainOf(email);
    if (!domain) return false;
    return storedDomainsOf(workspace.autoJoinDomains).includes(domain);
  }

  /**
   * Guard against email enumeration: blocks free consumer domains (e.g. gmail.com)
   * and requires non-instance-admins to only configure their own verified email domain.
   */
  assertAllowedAutoJoinDomains(
    rawDomains: unknown,
    caller: Pick<UserRow, 'email' | 'emailVerified'>,
    isInstanceAdmin: boolean,
  ): void {
    if (rawDomains === undefined || rawDomains === null) return;
    const domains = parseAutoJoinDomainsInput(rawDomains);
    if (domains.length === 0) return;

    for (const domain of domains) {
      if (CONSUMER_EMAIL_DOMAINS.has(domain)) {
        throw new ApiError(
          'validation_failed',
          `"${domain}" is a public consumer email provider and cannot be used for domain auto-join.`,
        );
      }
    }

    if (isInstanceAdmin) return;

    const callerDomain = emailDomainOf(caller.email);
    if (!caller.emailVerified || !callerDomain) {
      throw new ApiError(
        'forbidden',
        'Verify your organization email address before enabling domain auto-join.',
      );
    }
    for (const domain of domains) {
      if (domain !== callerDomain) {
        throw new ApiError(
          'forbidden',
          `You can only enable domain auto-join for your own email domain (${callerDomain}).`,
        );
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Membership
  // ---------------------------------------------------------------------------

  /** The person's role in a workspace, or null when they are not a member. */
  roleOf(workspaceId: string, person: Person | null | undefined): WorkspaceRole | null {
    if (!person || person.deletedAt) return null;
    const row = this.db
      .select({ role: workspaceMembers.role })
      .from(workspaceMembers)
      .where(and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.userId, person.id)))
      .get();
    if (row) return isWorkspaceRole(row.role) ? row.role : 'member';
    if (person.hostId) return null;
    const workspace = this.find(workspaceId);
    if (!workspace) return null;
    if (workspace.openMembership === 1) return 'member';
    if (this.matchesAutoJoinDomain(workspace, person.email)) return 'member';
    return null;
  }

  isMember(workspaceId: string, person: Person | null | undefined): boolean {
    return this.roleOf(workspaceId, person) !== null;
  }

  /** Member check by user id, for the access facts. */
  isMemberById(workspaceId: string, userId: string): boolean {
    const person = this.db
      .select({ id: users.id, email: users.email, hostId: users.hostId, deletedAt: users.deletedAt })
      .from(users)
      .where(eq(users.id, userId))
      .get();
    return this.isMember(workspaceId, person);
  }

  /** Whether the person may administer the workspace: its admins and instance admins. */
  isAdmin(workspaceId: string, person: (Person & Pick<UserRow, 'email'>) | null | undefined): boolean {
    if (!person || person.deletedAt) return false;
    if (this.isInstanceAdmin(person) && !person.hostId) return true;
    return this.roleOf(workspaceId, person) === 'admin';
  }

  setMember(workspaceId: string, userId: string, role: WorkspaceRole): void {
    if (!isWorkspaceRole(role)) throw new ApiError('validation_failed', 'role must be "member" or "admin".');
    this.get(workspaceId);
    this.db
      .insert(workspaceMembers)
      .values({ workspaceId, userId, role, createdAt: nowIso() })
      .onConflictDoUpdate({ target: [workspaceMembers.workspaceId, workspaceMembers.userId], set: { role } })
      .run();
  }

  removeMember(workspaceId: string, userId: string): boolean {
    const result = this.db
      .delete(workspaceMembers)
      .where(and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.userId, userId)))
      .run();
    return result.changes > 0;
  }

  /**
   * Everybody in a workspace. For an open workspace that includes every
   * account that signed in directly, so the list is every such account.
   */
  members(workspaceId: string): MemberView[] {
    const workspace = this.get(workspaceId);
    const rows = this.db
      .select({ user: users, role: workspaceMembers.role })
      .from(workspaceMembers)
      .innerJoin(users, eq(users.id, workspaceMembers.userId))
      .where(eq(workspaceMembers.workspaceId, workspaceId))
      .all();
    const byId = new Map<string, MemberView>();
    for (const { user, role } of rows) {
      if (user.deletedAt) continue;
      byId.set(user.id, viewOf(user, isWorkspaceRole(role) ? role : 'member'));
    }
    const autoDomains = storedDomainsOf(workspace.autoJoinDomains);
    if (workspace.openMembership === 1 || autoDomains.length > 0) {
      for (const user of this.db.select().from(users).all()) {
        if (user.deletedAt || user.hostId || byId.has(user.id)) continue;
        if (workspace.openMembership === 1 || this.matchesAutoJoinDomain(workspace, user.email)) {
          byId.set(user.id, viewOf(user, 'member'));
        }
      }
    }
    return [...byId.values()].sort((a, b) => a.email.localeCompare(b.email));
  }

  /** The workspaces a person belongs to, default first, then oldest first. */
  workspacesOf(person: Person & Pick<UserRow, 'email'>): WorkspaceView[] {
    if (person.deletedAt) return [];
    const explicit = this.db
      .select({ workspace: workspaces, role: workspaceMembers.role })
      .from(workspaceMembers)
      .innerJoin(workspaces, eq(workspaces.id, workspaceMembers.workspaceId))
      .where(eq(workspaceMembers.userId, person.id))
      .all();
    const found = new Map<string, WorkspaceView>();
    for (const { workspace, role } of explicit) {
      found.set(workspace.id, toView(workspace, isWorkspaceRole(role) ? role : 'member'));
    }
    if (!person.hostId) {
      for (const workspace of this.all()) {
        if (found.has(workspace.id)) continue;
        if (workspace.openMembership === 1 || this.matchesAutoJoinDomain(workspace, person.email)) {
          found.set(workspace.id, toView(workspace, 'member'));
        }
      }
    }
    // Instance admins see their admin role everywhere they are a member.
    if (this.isInstanceAdmin(person) && !person.hostId) {
      for (const view of found.values()) view.role = 'admin';
    }
    const order = new Map(this.all().map((workspace, index) => [workspace.id, index]));
    return [...found.values()].sort((a, b) => {
      if (a.isDefault !== b.isDefault) return a.isDefault ? -1 : 1;
      return (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0);
    });
  }

  /**
   * The workspace a request acts in: the one asked for if the person belongs
   * to it, else their default (the instance default when they belong to it,
   * else the first they joined). Null for somebody with no workspace at all.
   */
  resolve(person: (Person & Pick<UserRow, 'email'>) | null | undefined, preferred?: string | null): WorkspaceView | null {
    if (!person) return null;
    const mine = this.workspacesOf(person);
    if (preferred) {
      const chosen = mine.find((workspace) => workspace.id === preferred);
      if (chosen) return chosen;
    }
    return mine[0] ?? null;
  }

  /** The workspace ids of a list, for filters. */
  idsOf(person: Person & Pick<UserRow, 'email'>): string[] {
    return this.workspacesOf(person).map((workspace) => workspace.id);
  }

  /** Workspace rows by id, for listing a host's workspaces. */
  byIds(ids: string[]): WorkspaceRow[] {
    if (ids.length === 0) return [];
    return this.db.select().from(workspaces).where(inArray(workspaces.id, ids)).all();
  }
}

function requireName(value: unknown): string {
  const name = typeof value === 'string' ? value.trim() : '';
  if (!name) throw new ApiError('validation_failed', 'A workspace needs a name.');
  if (name.length > 80) throw new ApiError('validation_failed', 'A workspace name is at most 80 characters.');
  return name;
}

function toView(workspace: WorkspaceRow, role: WorkspaceRole): WorkspaceView {
  return {
    id: workspace.id,
    name: workspace.name,
    isDefault: workspace.isDefault === 1,
    allowPublic: workspace.allowPublic === 1,
    defaultShareRole: workspace.defaultShareRole && isShareRole(workspace.defaultShareRole) ? workspace.defaultShareRole : null,
    autoJoinDomains: storedDomainsOf(workspace.autoJoinDomains),
    role,
  };
}

function parseDefaultShareRole(value: unknown): ShareRole | null {
  if (value === null || value === '') return null;
  if (isShareRole(value)) return value;
  throw new ApiError('validation_failed', 'defaultShareRole must be "viewer", "commenter", "editor", or null.');
}

const DOMAIN_RE = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/;

const CONSUMER_EMAIL_DOMAINS = new Set([
  'gmail.com',
  'googlemail.com',
  'yahoo.com',
  'yahoo.co.in',
  'yahoo.co.uk',
  'outlook.com',
  'hotmail.com',
  'live.com',
  'msn.com',
  'icloud.com',
  'me.com',
  'mac.com',
  'proton.me',
  'protonmail.com',
  'aol.com',
  'zoho.com',
  'yandex.com',
  'mail.com',
  'gmx.com',
  'hey.com',
  'foxmail.com',
  'qq.com',
  '163.com',
  '126.com',
]);

function parseAutoJoinDomainsInput(value: unknown): string[] {
  if (value === null) return [];
  if (!Array.isArray(value)) {
    throw new ApiError('validation_failed', 'autoJoinDomains must be a list of domain names.');
  }
  const seen = new Set<string>();
  for (const item of value) {
    if (typeof item !== 'string') {
      throw new ApiError('validation_failed', 'Each domain must be a string.');
    }
    const cleaned = item.trim().toLowerCase().replace(/^@+/, '');
    if (!cleaned) continue;
    if (cleaned.length > 253 || !DOMAIN_RE.test(cleaned)) {
      throw new ApiError('validation_failed', `"${item}" is not a valid email domain (e.g. company.com).`);
    }
    seen.add(cleaned);
  }
  if (seen.size > 20) {
    throw new ApiError('validation_failed', 'A workspace can have at most 20 auto-join domains.');
  }
  return [...seen].sort();
}

function storedDomainsOf(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((d): d is string => typeof d === 'string' && d.length > 0) : [];
  } catch {
    return [];
  }
}

function emailDomainOf(email: string | null | undefined): string | null {
  if (!email) return null;
  const at = email.lastIndexOf('@');
  if (at <= 0 || at === email.length - 1) return null;
  return email.slice(at + 1).trim().toLowerCase();
}

function viewOf(user: UserRow, role: WorkspaceRole): MemberView {
  return { userId: user.id, email: user.email, name: user.displayName, role, hostId: user.hostId };
}
