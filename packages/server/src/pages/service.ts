/**
 * What a doc knows about its place among other docs: its sub-pages, the docs
 * that link to it, its page settings, and search across what a person can open.
 *
 * Every list here is filtered by the same access rules as everything else, so
 * a backlink or a search hit never reveals a doc the reader cannot open.
 */

import { driverFor, findDriver, readableText } from '../types/registry.js';
import { and, desc, eq, inArray, isNotNull, or, sql } from 'drizzle-orm';
import { linkedIdsOf, markdownToDoc } from '@open-artifact/doc';
import { strongerRole, type ShareRole } from '@open-artifact/shared';
import type { Db } from '../db/index.js';
import {
  artifacts,
  artifactShares,
  artifactDomainShares,
  docLinks,
  folderItems,
  folders,
  folderShares,
  folderDomainShares,
  users,
  type ArtifactRow,
  type FolderRow,
  type UserRow,
} from '../db/schema.js';
import type { ArtifactService } from '../artifacts/service.js';
import { parseDomains, roleOf, type SharingService } from '../artifacts/sharing.js';
import { canAccess, type ArtifactAccessFacts } from '../artifacts/access.js';
import { isFolderExpired } from '../folders/grants.js';
import type { TeamspaceRole } from '../teamspaces/service.js';
import { ApiError } from '../errors.js';
import type { EventActor } from '../events/bus.js';
import { nowIso } from '../time.js';
import type { AssetService } from '../assets/service.js';
import { DEFAULT_DESIGN, applyDesignChange, readDesign, type PageDesign } from './design.js';

export interface PageSettings extends PageDesign {
  fullWidth: boolean;
  smallText: boolean;
  font: 'sans' | 'serif' | 'mono';
  locked: boolean;
}

export const DEFAULT_PAGE_SETTINGS: PageSettings = {
  fullWidth: false,
  smallText: false,
  font: 'sans',
  locked: false,
  ...DEFAULT_DESIGN,
};

export interface PageRef {
  id: string;
  slug: string;
  title: string;
  type: string;
  icon: string | null;
}

export interface PageInfo {
  icon: string | null;
  settings: PageSettings;
  parent: PageRef | null;
  children: PageRef[];
  backlinks: PageRef[];
  updatedAt: string;
  /** Who last wrote the doc, when known. */
  updatedBy: { id: string; name: string } | null;
}

export interface SearchHit extends PageRef {
  /** A few words around the match, or the start of the text. */
  snippet: string;
}

/** How many candidates a search reads at a time before filtering by access. */
const SEARCH_BATCH = 400;
/** The most candidates one search reads in all, however few the person can open. */
const SEARCH_SCAN_LIMIT = 4000;
const SEARCH_RESULTS = 20;

/**
 * How many docs above a sub-page pass their sharing down to it. Matches the
 * walk in SharingService; a deeper page would stop inheriting.
 */
export const MAX_PAGE_DEPTH = 8;

export class PageService {
  constructor(
    private readonly db: Db,
    private readonly artifacts: ArtifactService,
    private readonly sharing: SharingService,
    /** For checking a header's logo is a file on the same doc. */
    private readonly assets?: AssetService,
  ) {}

  /** Keeps doc_links in step with a doc's text. Never throws: links are derived data. */
  syncLinks(sourceId: string, markdown: string): void {
    let targets: string[] = [];
    try {
      targets = linkedIdsOf(markdownToDoc(markdown)).filter((id) => id !== sourceId);
    } catch {
      return;
    }
    const existing = targets.length
      ? this.db.select({ id: artifacts.id }).from(artifacts).where(inArray(artifacts.id, targets)).all().map((r) => r.id)
      : [];
    this.db.transaction((tx) => {
      tx.delete(docLinks).where(eq(docLinks.sourceId, sourceId)).run();
      for (const targetId of existing) tx.insert(docLinks).values({ sourceId, targetId }).onConflictDoNothing().run();
    });
  }

  info(artifact: ArtifactRow | { id: string }, viewer: UserRow | null): PageInfo {
    const row = this.row(artifact.id);
    const parent = row.parentId ? this.visibleRef(row.parentId, viewer) : null;
    const children = this.db
      .select()
      .from(artifacts)
      .where(eq(artifacts.parentId, row.id))
      .orderBy(artifacts.createdAt)
      .all()
      .filter((child) => this.canView(child, viewer))
      .map(toRef);
    const backlinkIds = this.db
      .select({ id: docLinks.sourceId })
      .from(docLinks)
      .where(eq(docLinks.targetId, row.id))
      .all()
      .map((r) => r.id);
    const backlinks = backlinkIds.length
      ? this.db
          .select()
          .from(artifacts)
          .where(inArray(artifacts.id, backlinkIds))
          .orderBy(desc(artifacts.updatedAt))
          .all()
          .filter((source) => this.canView(source, viewer))
          .map(toRef)
      : [];
    const owner = this.db.select().from(users).where(eq(users.id, row.ownerId)).get();
    return {
      icon: row.icon,
      settings: parseSettings(row.pageSettings),
      parent,
      children,
      backlinks,
      updatedAt: row.updatedAt,
      updatedBy: owner ? { id: owner.id, name: owner.displayName ?? owner.email } : null,
    };
  }

  /** Changes the icon or page settings. Needs edit access; checked by the caller. */
  update(artifactId: string, input: { icon?: unknown; settings?: unknown }, viewer: UserRow | null = null): PageInfo {
    const row = this.row(artifactId);
    const changes: Partial<ArtifactRow> = {};
    if ('icon' in input) {
      if (input.icon === null || input.icon === '') changes.icon = null;
      else if (typeof input.icon === 'string' && [...input.icon].length <= 8 && !/[<>"'\s]/.test(input.icon)) changes.icon = input.icon;
      else throw new ApiError('validation_failed', 'icon must be an emoji, or null to remove it.');
    }
    if ('settings' in input) {
      if (!input.settings || typeof input.settings !== 'object') {
        throw new ApiError(
          'validation_failed',
          'settings must be an object of fullWidth, smallText, font, locked, layout, header, footer and watermark.',
        );
      }
      const given = input.settings as Record<string, unknown>;
      const next = { ...parseSettings(row.pageSettings) };
      for (const key of ['fullWidth', 'smallText', 'locked'] as const) {
        if (key in given) {
          if (typeof given[key] !== 'boolean') throw new ApiError('validation_failed', `${key} must be true or false.`);
          next[key] = given[key];
        }
      }
      if ('font' in given) {
        if (given.font !== 'sans' && given.font !== 'serif' && given.font !== 'mono') {
          throw new ApiError('validation_failed', 'font must be "sans", "serif" or "mono".');
        }
        next.font = given.font;
      }
      Object.assign(
        next,
        applyDesignChange(next, given, (assetId) => this.assets?.belongsTo(assetId, artifactId) ?? false),
      );
      changes.pageSettings = JSON.stringify(next);
    }
    if (Object.keys(changes).length) {
      this.db.update(artifacts).set(changes).where(eq(artifacts.id, artifactId)).run();
    }
    // As the person who made the change sees it: with no viewer, a private
    // parent, sub-pages and backlinks would all be filtered out.
    return this.info({ id: artifactId }, viewer);
  }

  /** True when the page is locked against edits. */
  isLocked(artifactId: string): boolean {
    return parseSettings(this.row(artifactId).pageSettings).locked;
  }

  /**
   * Refuses a change to a locked page. The live editor makes everyone
   * read-only on a locked page, owner included; every other way of changing
   * the doc follows the same rule. Unlocking is a page setting, so whoever may
   * edit can unlock first.
   */
  requireUnlocked(artifactId: string): void {
    if (this.isLocked(artifactId)) {
      throw new ApiError('forbidden', 'This page is locked. Unlock it in the page settings before changing it.');
    }
  }

  /** Makes a sub-page under a doc. Its owner is whoever made it; sharing comes from the parent. */
  createSubPage(parentId: string, author: UserRow, title: string | null, actor?: EventActor): ArtifactRow {
    const parent = this.row(parentId);
    if (!driverFor(parent.type).pages) throw new ApiError('unsupported_type', 'Only a doc can have sub-pages.');
    // Sharing is inherited from at most MAX_PAGE_DEPTH docs above, so a page
    // any deeper would quietly lose the access its parents give it.
    if (this.ancestorCount(parent.id) + 1 > MAX_PAGE_DEPTH) {
      throw new ApiError(
        'validation_failed',
        `Pages nest at most ${MAX_PAGE_DEPTH} deep. Add this page higher up, or link to it instead.`,
      );
    }
    const heading = (title ?? '').replace(/\s+/g, ' ').trim().slice(0, 200);
    // A sub-page lives in its parent's workspace, whoever writes it.
    const created = this.artifacts.create({
      ownerId: author.id,
      type: 'doc',
      content: heading ? `# ${heading}\n` : '',
      workspaceId: parent.workspaceId,
      ...(actor ? { actor } : {}),
    });
    this.db.update(artifacts).set({ parentId: parent.id, updatedAt: nowIso() }).where(eq(artifacts.id, created.id)).run();
    return this.row(created.id);
  }

  /**
   * Sub-pages the person can open, grouped by parent, for nesting in the
   * sidebar. Only parents the person can open are listed.
   *
   * Filters by workspace in SQL, projects summary columns only (covered by
   * artifacts_subpages_covering_idx with zero content blob reads), and
   * batch-loads ancestors, shares, folders, workspace & teamspace access in a
   * small constant number of queries instead of N+1 per row.
   */
  tree(viewer: UserRow, workspaceId?: string | null): Record<string, PageRef[]> {
    if (viewer.deletedAt) return {};

    const children = this.db
      .select(TREE_ARTIFACT_COLUMNS)
      .from(artifacts)
      .where(
        workspaceId
          ? and(isNotNull(artifacts.parentId), eq(artifacts.workspaceId, workspaceId))
          : isNotNull(artifacts.parentId),
      )
      .orderBy(artifacts.createdAt)
      .limit(5000)
      .all();

    if (children.length === 0) return {};

    // 1. Collect all subpages and their ancestor chains (up to MAX_PAGE_DEPTH)
    //    in batched summary-column queries.
    const artifactMap = new Map<string, TreeArtifactRow>();
    for (const child of children) artifactMap.set(child.id, child);

    let frontier = [...new Set(children.map((c) => c.parentId!).filter((id) => !artifactMap.has(id)))];
    for (let depth = 0; depth < MAX_PAGE_DEPTH && frontier.length > 0; depth += 1) {
      const fetched = chunkedQuery(frontier, (chunk) =>
        this.db.select(TREE_ARTIFACT_COLUMNS).from(artifacts).where(inArray(artifacts.id, chunk)).all(),
      );
      const nextFrontier: string[] = [];
      for (const row of fetched) {
        artifactMap.set(row.id, row);
        if (row.parentId && !artifactMap.has(row.parentId)) {
          nextFrontier.push(row.parentId);
        }
      }
      frontier = [...new Set(nextFrontier)];
    }

    const allIds = [...artifactMap.keys()];

    // 2. Batch-load direct person and domain shares for all involved artifacts.
    const sharesByArtifact = new Map<string, { email: string; role: string }[]>();
    for (const row of chunkedQuery(allIds, (chunk) =>
      this.db
        .select({ artifactId: artifactShares.artifactId, email: artifactShares.email, role: artifactShares.role })
        .from(artifactShares)
        .where(inArray(artifactShares.artifactId, chunk))
        .all(),
    )) {
      const list = sharesByArtifact.get(row.artifactId);
      if (list) list.push(row);
      else sharesByArtifact.set(row.artifactId, [row]);
    }

    const domainSharesByArtifact = new Map<string, { domain: string; role: string }[]>();
    for (const row of chunkedQuery(allIds, (chunk) =>
      this.db
        .select({
          artifactId: artifactDomainShares.artifactId,
          domain: artifactDomainShares.domain,
          role: artifactDomainShares.role,
        })
        .from(artifactDomainShares)
        .where(inArray(artifactDomainShares.artifactId, chunk))
        .all(),
    )) {
      const list = domainSharesByArtifact.get(row.artifactId);
      if (list) list.push(row);
      else domainSharesByArtifact.set(row.artifactId, [row]);
    }

    // 3. Batch-load cross-owner parent emails (for parent-owner edit inheritance).
    const crossOwnerIds = new Set<string>();
    for (const art of artifactMap.values()) {
      let cur = art;
      const seen = new Set([art.id]);
      for (let d = 0; d < MAX_PAGE_DEPTH && cur.parentId; d += 1) {
        if (seen.has(cur.parentId)) break;
        seen.add(cur.parentId);
        const parent = artifactMap.get(cur.parentId);
        if (!parent) break;
        if (parent.ownerId !== art.ownerId) crossOwnerIds.add(parent.ownerId);
        cur = parent;
      }
    }
    const ownerEmailById = new Map<string, string>();
    if (crossOwnerIds.size > 0) {
      for (const u of chunkedQuery([...crossOwnerIds], (chunk) =>
        this.db.select({ id: users.id, email: users.email }).from(users).where(inArray(users.id, chunk)).all(),
      )) {
        ownerEmailById.set(u.id, u.email.toLowerCase());
      }
    }

    // 4. Batch-load owner folder placements and folder share chains (only if any).
    const ownerFolderByArtifact = new Map<string, string>();
    const folderItemsRows = chunkedQuery(allIds, (chunk) =>
      this.db
        .select({
          artifactId: folderItems.artifactId,
          userId: folderItems.userId,
          folderId: folderItems.folderId,
        })
        .from(folderItems)
        .where(inArray(folderItems.artifactId, chunk))
        .all(),
    );
    for (const item of folderItemsRows) {
      const art = artifactMap.get(item.artifactId);
      if (art && art.ownerId === item.userId) {
        ownerFolderByArtifact.set(item.artifactId, item.folderId);
      }
    }

    const folderMap = new Map<string, FolderRow>();
    const folderPeopleById = new Map<string, { email: string; role: string }[]>();
    const folderDomainsById = new Map<string, { domain: string; role: string }[]>();
    if (ownerFolderByArtifact.size > 0) {
      let folderFrontier = [...new Set(ownerFolderByArtifact.values())];
      for (let depth = 0; depth < 12 && folderFrontier.length > 0; depth += 1) {
        const fetched = chunkedQuery(folderFrontier, (chunk) =>
          this.db.select().from(folders).where(inArray(folders.id, chunk)).all(),
        );
        const next: string[] = [];
        for (const f of fetched) {
          folderMap.set(f.id, f);
          if (f.parentId && !folderMap.has(f.parentId)) next.push(f.parentId);
        }
        folderFrontier = [...new Set(next)];
      }
      const allFolderIds = [...folderMap.keys()];
      if (allFolderIds.length > 0) {
        for (const s of chunkedQuery(allFolderIds, (chunk) =>
          this.db
            .select({ folderId: folderShares.folderId, email: folderShares.email, role: folderShares.role })
            .from(folderShares)
            .where(inArray(folderShares.folderId, chunk))
            .all(),
        )) {
          const list = folderPeopleById.get(s.folderId);
          if (list) list.push(s);
          else folderPeopleById.set(s.folderId, [s]);
        }
        for (const s of chunkedQuery(allFolderIds, (chunk) =>
          this.db
            .select({
              folderId: folderDomainShares.folderId,
              domain: folderDomainShares.domain,
              role: folderDomainShares.role,
            })
            .from(folderDomainShares)
            .where(inArray(folderDomainShares.folderId, chunk))
            .all(),
        )) {
          const list = folderDomainsById.get(s.folderId);
          if (list) list.push(s);
          else folderDomainsById.set(s.folderId, [s]);
        }
      }
    }

    // 5. Cache workspace membership and teamspace roles for the viewer.
    const wsMemberCache = new Map<string, boolean>();
    const isWsMember = (wsId: string): boolean => {
      const cached = wsMemberCache.get(wsId);
      if (cached !== undefined) return cached;
      const ans = this.sharing.workspaces.isMemberById(wsId, viewer.id);
      wsMemberCache.set(wsId, ans);
      return ans;
    };

    const tsCache = new Map<string, { id: string; allowPublic: boolean; role: TeamspaceRole | null } | null>();
    const teamspaceFor = (tsId: string) => {
      const cached = tsCache.get(tsId);
      if (cached !== undefined) return cached;
      const ts = this.sharing.teamspaces.find(tsId);
      if (!ts) {
        tsCache.set(tsId, null);
        return null;
      }
      const entry = {
        id: ts.id,
        allowPublic: ts.allowPublic === 1,
        role: this.sharing.teamspaces.roleOfById(ts.id, viewer.id),
      };
      tsCache.set(tsId, entry);
      return entry;
    };

    const now = nowIso();
    const applyFolderGrants = (artifactId: string, ownerId: string, facts: ArtifactAccessFacts) => {
      const startFolderId = ownerFolderByArtifact.get(artifactId);
      if (!startFolderId) return;
      const emails = facts.roles!.emails!;
      const domainRoles = facts.roles!.domains!;
      const seen = new Set<string>();
      let cursor: string | null = startFolderId;
      for (let d = 0; d < 12 && cursor && !seen.has(cursor); d += 1) {
        seen.add(cursor);
        const folder = folderMap.get(cursor);
        if (!folder) break;
        if (folder.userId === ownerId && !isFolderExpired(folder)) {
          const people = folderPeopleById.get(folder.id) ?? [];
          const domains = folderDomainsById.get(folder.id) ?? [];
          if (people.length > 0 || domains.length > 0 || folder.isPublic === 1 || folder.workspaceRole) {
            if (folder.isPublic === 1) facts.isPublic = true;
            for (const s of people) grantAccessRole(emails, facts.sharedEmails, s.email, roleOf(s.role));
            for (const s of domains) grantAccessRole(domainRoles, facts.sharedDomains, s.domain, roleOf(s.role));
            if (folder.workspaceRole && facts.workspace && folder.workspaceId === facts.workspace.id) {
              facts.workspace.role = strongerRole(facts.workspace.role, roleOf(folder.workspaceRole));
            }
          }
        }
        cursor = folder.parentId;
      }
    };

    const visibility = new Map<string, boolean>();
    const isVisible = (artifactId: string): boolean => {
      const cached = visibility.get(artifactId);
      if (cached !== undefined) return cached;
      const art = artifactMap.get(artifactId);
      if (!art) {
        visibility.set(artifactId, false);
        return false;
      }

      const people = sharesByArtifact.get(art.id) ?? [];
      const domains = domainSharesByArtifact.get(art.id) ?? [];
      const emails: Record<string, ShareRole> = {};
      const sharedEmails: string[] = [];
      for (const s of people) grantAccessRole(emails, sharedEmails, s.email, roleOf(s.role));
      const domainRoles: Record<string, ShareRole> = {};
      const sharedDomains: string[] = [];
      for (const s of domains) grantAccessRole(domainRoles, sharedDomains, s.domain, roleOf(s.role));

      const wsId = art.workspaceId;
      const facts: ArtifactAccessFacts = {
        ownerId: art.ownerId,
        isPublic: art.isPublic === 1,
        expiresAt: art.expiresAt,
        requireVerification: art.requireVerification === 1,
        verifyDomains: parseDomains(art.verifyDomains),
        sharedEmails,
        sharedDomains,
        roles: { emails, domains: domainRoles },
        type: art.type,
        workspace: {
          id: wsId,
          isMember: () => isWsMember(wsId),
          role: art.workspaceRole ? roleOf(art.workspaceRole) : null,
        },
      };

      if (art.teamspaceId) {
        const ts = teamspaceFor(art.teamspaceId);
        if (ts) {
          facts.teamspace = {
            id: ts.id,
            allowPublic: ts.allowPublic,
            roleFor: () => ts.role,
          };
        }
      }

      // Inherit from parent chain (same rules as SharingService.inheritFromParents).
      const seen = new Set([art.id]);
      let parentId = art.parentId;
      for (let depth = 0; depth < MAX_PAGE_DEPTH && parentId; depth += 1) {
        if (seen.has(parentId)) break;
        seen.add(parentId);
        const parent = artifactMap.get(parentId);
        if (!parent) break;
        const expired = parent.expiresAt !== null && parent.expiresAt <= now;
        if (!expired) {
          if (parent.isPublic === 1 && parent.requireVerification !== 1) facts.isPublic = true;
          if (parent.ownerId !== art.ownerId) {
            const ownerEmail = ownerEmailById.get(parent.ownerId);
            if (ownerEmail) grantAccessRole(emails, facts.sharedEmails, ownerEmail, 'editor');
          }
          for (const s of sharesByArtifact.get(parent.id) ?? []) {
            grantAccessRole(emails, facts.sharedEmails, s.email, roleOf(s.role));
          }
          for (const s of domainSharesByArtifact.get(parent.id) ?? []) {
            grantAccessRole(domainRoles, facts.sharedDomains, s.domain, roleOf(s.role));
          }
          if (parent.workspaceRole && facts.workspace && parent.workspaceId === facts.workspace.id) {
            facts.workspace.role = strongerRole(facts.workspace.role, roleOf(parent.workspaceRole));
          }
          applyFolderGrants(parent.id, parent.ownerId, facts);
        }
        parentId = parent.parentId;
      }

      applyFolderGrants(art.id, art.ownerId, facts);

      if (facts.isPublic && ((facts.teamspace && !facts.teamspace.allowPublic) || this.sharing.publicRefusal?.(art.id))) {
        facts.isPublic = false;
      }

      const allowed = canAccess(viewer, facts, 'view');
      visibility.set(artifactId, allowed);
      return allowed;
    };

    const byParent: Record<string, PageRef[]> = {};
    for (const child of children) {
      const parentId = child.parentId!;
      if (!isVisible(parentId) || !isVisible(child.id)) continue;
      (byParent[parentId] ??= []).push(toRef(child));
    }
    return byParent;
  }

  /** Titles and text of what the person can open. */
  search(viewer: UserRow, query: string, workspaceId?: string | null): SearchHit[] {
    const q = query.replace(/\s+/g, ' ').trim().slice(0, 100);
    // Search covers one workspace: the one the caller is working in.
    const inWorkspace = workspaceId ? eq(artifacts.workspaceId, workspaceId) : undefined;
    if (q.length < 1) {
      // Nothing typed yet: what the person can open, most recently changed first.
      return this.db
        .select()
        .from(artifacts)
        .where(inWorkspace ? and(eq(artifacts.ownerId, viewer.id), inWorkspace) : eq(artifacts.ownerId, viewer.id))
        .orderBy(desc(artifacts.updatedAt))
        .limit(SEARCH_RESULTS)
        .all()
        .map((row) => ({ ...toRef(row), snippet: snippetOf({ ...row, content: this.textFor(row, viewer) }, '') }));
    }
    // LIKE needs ESCAPE named for the backslashes to mean anything: without it
    // "50%" or "a_b" would match far more than they say.
    const pattern = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    const matches = or(
      sql`${artifacts.title} LIKE ${pattern} ESCAPE '\\'`,
      sql`${artifacts.content} LIKE ${pattern} ESCAPE '\\'`,
    );
    // Read in batches until there are enough the person can open: the newest
    // matches may all be other people's, and those must not crowd out theirs.
    const visible: ArtifactRow[] = [];
    for (let offset = 0; offset < SEARCH_SCAN_LIMIT && visible.length < SEARCH_RESULTS * 3; offset += SEARCH_BATCH) {
      const batch = this.db
        .select()
        .from(artifacts)
        .where(inWorkspace ? and(matches, inWorkspace) : matches)
        .orderBy(desc(artifacts.updatedAt), desc(artifacts.id))
        .limit(SEARCH_BATCH)
        .offset(offset)
        .all();
      visible.push(
        ...batch
          .filter((row) => this.canView(row, viewer))
          .flatMap((row) => {
            if (!findDriver(row.type)?.readableText) return [row];
            // The match may be in what this person cannot see, or in the stored structure.
            const text = this.textFor(row, viewer);
            const found = [row.title, text].some((words) => words.toLowerCase().includes(q.toLowerCase()));
            return found ? [{ ...row, content: text }] : [];
          }),
      );
      if (batch.length < SEARCH_BATCH) break;
    }
    const lower = q.toLowerCase();
    return visible
      .sort((a, b) => Number(b.title.toLowerCase().includes(lower)) - Number(a.title.toLowerCase().includes(lower)))
      .slice(0, SEARCH_RESULTS)
      .map((row) => ({ ...toRef(row), snippet: snippetOf(row, lower) }));
  }

  /** How many docs sit above this one. Stops at a loop or past the limit. */
  private ancestorCount(artifactId: string): number {
    const seen = new Set([artifactId]);
    let count = 0;
    let current = this.db.select({ parentId: artifacts.parentId }).from(artifacts).where(eq(artifacts.id, artifactId)).get();
    while (current?.parentId && !seen.has(current.parentId) && count <= MAX_PAGE_DEPTH) {
      seen.add(current.parentId);
      count += 1;
      current = this.db.select({ parentId: artifacts.parentId }).from(artifacts).where(eq(artifacts.id, current.parentId)).get();
    }
    return count;
  }

  private textFor(row: ArtifactRow, viewer: UserRow): string {
    return readableText(row, canAccess(viewer, this.sharing.accessFactsFor(row), 'comment'));
  }

  private canView(row: ArtifactRow, viewer: UserRow | null): boolean {
    return canAccess(viewer, this.sharing.accessFactsFor(row), 'view');
  }

  private visibleRef(id: string, viewer: UserRow | null): PageRef | null {
    const row = this.db.select().from(artifacts).where(eq(artifacts.id, id)).get();
    return row && this.canView(row, viewer) ? toRef(row) : null;
  }

  private row(id: string): ArtifactRow {
    const row = this.db.select().from(artifacts).where(eq(artifacts.id, id)).get();
    if (!row) throw new ApiError('not_found', 'No such artifact.');
    return row;
  }
}

export function parseSettings(stored: string | null): PageSettings {
  if (!stored) return { ...DEFAULT_PAGE_SETTINGS };
  try {
    const value = JSON.parse(stored) as Record<string, unknown>;
    if (!value || typeof value !== 'object') return { ...DEFAULT_PAGE_SETTINGS };
    return {
      fullWidth: value.fullWidth === true,
      smallText: value.smallText === true,
      font: value.font === 'serif' || value.font === 'mono' ? value.font : 'sans',
      locked: value.locked === true,
      ...readDesign(value),
    };
  } catch {
    return { ...DEFAULT_PAGE_SETTINGS };
  }
}

const TREE_ARTIFACT_COLUMNS = {
  id: artifacts.id,
  slug: artifacts.slug,
  title: artifacts.title,
  type: artifacts.type,
  icon: artifacts.icon,
  ownerId: artifacts.ownerId,
  parentId: artifacts.parentId,
  workspaceId: artifacts.workspaceId,
  workspaceRole: artifacts.workspaceRole,
  teamspaceId: artifacts.teamspaceId,
  isPublic: artifacts.isPublic,
  expiresAt: artifacts.expiresAt,
  requireVerification: artifacts.requireVerification,
  verifyDomains: artifacts.verifyDomains,
  createdAt: artifacts.createdAt,
};

type TreeArtifactRow = Pick<
  ArtifactRow,
  | 'id'
  | 'slug'
  | 'title'
  | 'type'
  | 'icon'
  | 'ownerId'
  | 'parentId'
  | 'workspaceId'
  | 'workspaceRole'
  | 'teamspaceId'
  | 'isPublic'
  | 'expiresAt'
  | 'requireVerification'
  | 'verifyDomains'
  | 'createdAt'
>;

function chunkedQuery<T>(ids: string[], run: (chunk: string[]) => T[]): T[] {
  if (ids.length === 0) return [];
  if (ids.length <= 500) return run(ids);
  const out: T[] = [];
  for (let i = 0; i < ids.length; i += 500) {
    out.push(...run(ids.slice(i, i + 500)));
  }
  return out;
}

function grantAccessRole(map: Record<string, ShareRole>, list: string[], key: string, role: ShareRole): void {
  if (!(key in map)) list.push(key);
  map[key] = key in map ? (strongerRole(map[key]!, role) ?? role) : role;
}

function toRef(row: Pick<ArtifactRow, 'id' | 'slug' | 'title' | 'type' | 'icon'>): PageRef {
  return { id: row.id, slug: row.slug, title: row.title, type: row.type, icon: row.icon };
}

function snippetOf(row: ArtifactRow, lower: string): string {
  // Markdown and directive syntax read as noise in a result list.
  const text = findDriver(row.type)?.contentFormat === 'html' ? row.content.replace(/<[^>]*>/g, ' ') : row.content;
  const plain = text
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/^:{2,}\w*(\{[^\n]*\})?$/gm, ' ')
    .replace(/[#*_`>|~=[\]()]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const at = plain.toLowerCase().indexOf(lower);
  if (at < 0) return plain.slice(0, 120);
  const start = Math.max(0, at - 40);
  return `${start > 0 ? '…' : ''}${plain.slice(start, at + lower.length + 80)}${at + lower.length + 80 < plain.length ? '…' : ''}`;
}

