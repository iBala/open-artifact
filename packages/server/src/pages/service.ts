/**
 * What a doc knows about its place among other docs: its sub-pages, the docs
 * that link to it, its page settings, and search across what a person can open.
 *
 * Every list here is filtered by the same access rules as everything else, so
 * a backlink or a search hit never reveals a doc the reader cannot open.
 */

import { desc, eq, inArray, isNotNull, like, or } from 'drizzle-orm';
import { linkedIdsOf, markdownToDoc } from '@open-artifact/doc';
import type { Db } from '../db/index.js';
import { artifacts, docLinks, users, type ArtifactRow, type UserRow } from '../db/schema.js';
import type { ArtifactService } from '../artifacts/service.js';
import type { SharingService } from '../artifacts/sharing.js';
import { canAccess } from '../artifacts/access.js';
import { ApiError } from '../errors.js';
import { nowIso } from '../time.js';

export interface PageSettings {
  fullWidth: boolean;
  smallText: boolean;
  font: 'sans' | 'serif' | 'mono';
  locked: boolean;
}

export const DEFAULT_PAGE_SETTINGS: PageSettings = { fullWidth: false, smallText: false, font: 'sans', locked: false };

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

/** How many candidates a search reads before filtering by access. */
const SEARCH_CANDIDATES = 400;
const SEARCH_RESULTS = 20;

export class PageService {
  constructor(
    private readonly db: Db,
    private readonly artifacts: ArtifactService,
    private readonly sharing: SharingService,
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
  update(artifactId: string, input: { icon?: unknown; settings?: unknown }): PageInfo {
    const row = this.row(artifactId);
    const changes: Partial<ArtifactRow> = {};
    if ('icon' in input) {
      if (input.icon === null || input.icon === '') changes.icon = null;
      else if (typeof input.icon === 'string' && [...input.icon].length <= 8 && !/[<>"'\s]/.test(input.icon)) changes.icon = input.icon;
      else throw new ApiError('validation_failed', 'icon must be an emoji, or null to remove it.');
    }
    if ('settings' in input) {
      if (!input.settings || typeof input.settings !== 'object') {
        throw new ApiError('validation_failed', 'settings must be an object of fullWidth, smallText, font and locked.');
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
      changes.pageSettings = JSON.stringify(next);
    }
    if (Object.keys(changes).length) {
      this.db.update(artifacts).set(changes).where(eq(artifacts.id, artifactId)).run();
    }
    return this.info({ id: artifactId }, null);
  }

  /** True when the page is locked against edits. */
  isLocked(artifactId: string): boolean {
    return parseSettings(this.row(artifactId).pageSettings).locked;
  }

  /** Makes a sub-page under a doc. Its owner is whoever made it; sharing comes from the parent. */
  createSubPage(parentId: string, author: UserRow, title: string | null): ArtifactRow {
    const parent = this.row(parentId);
    if (parent.type !== 'doc') throw new ApiError('unsupported_type', 'Only a doc can have sub-pages.');
    const heading = (title ?? '').replace(/\s+/g, ' ').trim().slice(0, 200);
    const created = this.artifacts.create({ ownerId: author.id, type: 'doc', content: heading ? `# ${heading}\n` : '' });
    this.db.update(artifacts).set({ parentId: parent.id, updatedAt: nowIso() }).where(eq(artifacts.id, created.id)).run();
    return this.row(created.id);
  }

  /**
   * Sub-pages the person can open, grouped by parent, for nesting in the
   * sidebar. Only parents the person can open are listed.
   */
  tree(viewer: UserRow): Record<string, PageRef[]> {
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
  search(viewer: UserRow, query: string): SearchHit[] {
    const q = query.replace(/\s+/g, ' ').trim().slice(0, 100);
    if (q.length < 1) {
      // Nothing typed yet: what the person can open, most recently changed first.
      return this.db
        .select()
        .from(artifacts)
        .where(eq(artifacts.ownerId, viewer.id))
        .orderBy(desc(artifacts.updatedAt))
        .limit(SEARCH_RESULTS)
        .all()
        .map((row) => ({ ...toRef(row), snippet: snippetOf(row, '') }));
    }
    const pattern = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    const candidates = this.db
      .select()
      .from(artifacts)
      .where(or(like(artifacts.title, pattern), like(artifacts.content, pattern)))
      .orderBy(desc(artifacts.updatedAt))
      .limit(SEARCH_CANDIDATES)
      .all();
    const lower = q.toLowerCase();
    return candidates
      .filter((row) => this.canView(row, viewer))
      .sort((a, b) => Number(b.title.toLowerCase().includes(lower)) - Number(a.title.toLowerCase().includes(lower)))
      .slice(0, SEARCH_RESULTS)
      .map((row) => ({ ...toRef(row), snippet: snippetOf(row, lower) }));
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
    const value = JSON.parse(stored) as Partial<PageSettings>;
    return {
      fullWidth: value.fullWidth === true,
      smallText: value.smallText === true,
      font: value.font === 'serif' || value.font === 'mono' ? value.font : 'sans',
      locked: value.locked === true,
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
  const text = row.type === 'html' ? row.content.replace(/<[^>]*>/g, ' ') : row.content;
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

