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
import type { Db } from '../db/index.js';
import { artifacts, docLinks, users, type ArtifactRow, type UserRow } from '../db/schema.js';
import type { ArtifactService } from '../artifacts/service.js';
import type { SharingService } from '../artifacts/sharing.js';
import { canAccess } from '../artifacts/access.js';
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
   */
  tree(viewer: UserRow, workspaceId?: string | null): Record<string, PageRef[]> {
    const children = this.db
      .select()
      .from(artifacts)
      .where(isNotNull(artifacts.parentId))
      .orderBy(artifacts.createdAt)
      .limit(5000)
      .all();
    const byParent: Record<string, PageRef[]> = {};
    const parentVisible = new Map<string, boolean>();
    for (const child of children) {
      const parentId = child.parentId!;
      if (workspaceId && child.workspaceId !== workspaceId) continue;
      if (!parentVisible.has(parentId)) {
        const parent = this.db.select().from(artifacts).where(eq(artifacts.id, parentId)).get();
        parentVisible.set(parentId, parent ? this.canView(parent, viewer) : false);
      }
      if (!parentVisible.get(parentId) || !this.canView(child, viewer)) continue;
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

function toRef(row: ArtifactRow): PageRef {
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

