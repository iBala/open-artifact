/**
 * find_dashboards (DASHBOARDS_PRD.md §2): the dashboards a caller can see,
 * ranked by full-text match (SQLite FTS5 over title, description and tags)
 * and by overlap of metrics, dimensions and tags with what was asked for.
 *
 * match_score is the mean of the parts that were asked for, each from 0 to 1,
 * and the parts come back with it so the ranking can be explained:
 * - text: the FTS5 bm25 rank, relative to the best match (1 for the best);
 * - metrics / dimensions / tags: the share of the requested ones it has.
 *
 * The index is one FTS5 row per dashboard, kept current by event
 * subscribers from the structure in its snapshot.
 */

import { canAccess } from '../artifacts/access.js';
import type { Caller } from '../auth/caller.js';
import type { EventBus } from '../events/bus.js';
import type { AppContext } from '../http/app.js';
import { structureFromSnapshot } from './content.js';

export interface FindInput {
  query?: string | undefined;
  metrics?: string[] | undefined;
  dimensions?: string[] | undefined;
  tags?: string[] | undefined;
  limit?: number | undefined;
}

export interface FoundDashboard {
  id: string;
  url: string;
  title: string;
  description: string;
  tags: string[];
  metrics: string[];
  dimensions: string[];
  updated_at: string;
  match_score: number;
  score_parts: {
    text: number | null;
    metrics: number | null;
    dimensions: number | null;
    tags: number | null;
    matched_metrics: string[];
    matched_dimensions: string[];
    matched_tags: string[];
  };
}

interface IndexRow {
  artifact_id: string;
  title: string;
  description: string;
  tags: string;
  metrics: string;
  dimensions: string;
}

/** Field values are stored one per line, so a value with spaces stays one value. */
const SEP = '\n';

function norm(value: string): string {
  return value.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '_').replace(/^_+|_+$/g, '');
}

function overlap(asked: string[] | undefined, has: string[]): { score: number | null; matched: string[] } {
  if (!asked?.length) return { score: null, matched: [] };
  const mine = new Map(has.map((value) => [norm(value), value]));
  const matched = [...new Set(asked.map(norm))].filter((value) => mine.has(value)).map((value) => mine.get(value)!);
  return { score: matched.length / new Set(asked.map(norm)).size, matched };
}

/** Words of a query as an FTS5 expression: each word as a quoted prefix, any of them. */
function ftsQuery(query: string): string | null {
  const words = query.match(/[\p{L}\p{N}]+/gu)?.slice(0, 20) ?? [];
  return words.length ? words.map((word) => `"${word}"*`).join(' OR ') : null;
}

export class DashboardSearch {
  constructor(private readonly context: AppContext) {}

  private get raw() {
    return this.context.database.raw;
  }

  /** Keeps the index current as dashboards are created, change and go. */
  attach(events: EventBus): void {
    const refresh = (artifactId: string, type: string) => {
      if (type === 'dashboard') this.index(artifactId);
    };
    events.on('artifact.created', (event) => refresh(event.data.artifactId, event.data.type));
    events.on('artifact.updated', (event) => refresh(event.data.artifactId, event.data.type));
    events.on('artifact.deleted', (event) => {
      if (event.data.type === 'dashboard') this.remove(event.data.artifactId);
    });
  }

  index(artifactId: string): void {
    let artifact;
    try {
      artifact = this.context.artifacts.get(artifactId);
    } catch {
      this.remove(artifactId);
      return;
    }
    const structure = structureFromSnapshot(artifact.content);
    const meta = structure?.meta;
    this.raw.transaction(() => {
      this.raw.prepare('DELETE FROM dashboard_search WHERE artifact_id = ?').run(artifactId);
      this.raw
        .prepare('INSERT INTO dashboard_search (artifact_id, title, description, tags, metrics, dimensions) VALUES (?, ?, ?, ?, ?, ?)')
        .run(
          artifactId,
          structure?.title ?? artifact.title,
          meta?.description ?? '',
          (meta?.tags ?? []).join(SEP),
          (meta?.metrics ?? []).join(SEP),
          (meta?.dimensions ?? []).join(SEP),
        );
    })();
  }

  remove(artifactId: string): void {
    this.raw.prepare('DELETE FROM dashboard_search WHERE artifact_id = ?').run(artifactId);
  }

  find(caller: Caller, input: FindInput): FoundDashboard[] {
    const limit = Math.max(1, Math.min(100, input.limit ?? 20));
    const expression = input.query ? ftsQuery(input.query) : null;
    const asked = !!expression || !!input.metrics?.length || !!input.dimensions?.length || !!input.tags?.length;

    const textRank = new Map<string, number>();
    if (expression) {
      const ranked = this.raw
        .prepare('SELECT artifact_id, bm25(dashboard_search, 0, 10, 4, 6, 3, 3) AS rank FROM dashboard_search WHERE dashboard_search MATCH ?')
        .all(expression) as Array<{ artifact_id: string; rank: number }>;
      // bm25 is negative; lower is better. Scale to 0..1 against the best.
      const best = Math.min(...ranked.map((row) => row.rank), -1e-9);
      for (const row of ranked) textRank.set(row.artifact_id, Math.max(0, Math.min(1, row.rank / best)));
    }

    const rows = this.raw.prepare('SELECT artifact_id, title, description, tags, metrics, dimensions FROM dashboard_search').all() as IndexRow[];
    const found: FoundDashboard[] = [];
    for (const row of rows) {
      const split = (value: string) => (value ? value.split(SEP) : []);
      const tags = split(row.tags);
      const metrics = split(row.metrics);
      const dimensions = split(row.dimensions);
      const text = expression ? (textRank.get(row.artifact_id) ?? 0) : null;
      const m = overlap(input.metrics, metrics);
      const d = overlap(input.dimensions, dimensions);
      const t = overlap(input.tags, tags);
      const parts = [text, m.score, d.score, t.score].filter((part): part is number => part !== null);
      const score = parts.length ? parts.reduce((sum, part) => sum + part, 0) / parts.length : 0;
      if (asked && score <= 0) continue;

      let artifact;
      try {
        artifact = this.context.artifacts.get(row.artifact_id);
      } catch {
        continue;
      }
      if (!canAccess(caller, this.context.sharing.accessFactsFor(artifact), 'view')) continue;
      found.push({
        id: artifact.id,
        url: `${this.context.config.baseUrl}/a/${artifact.slug}`,
        title: artifact.title,
        description: row.description,
        tags,
        metrics,
        dimensions,
        updated_at: artifact.updatedAt,
        match_score: Math.round(score * 1000) / 1000,
        score_parts: {
          text: text === null ? null : Math.round(text * 1000) / 1000,
          metrics: m.score,
          dimensions: d.score,
          tags: t.score,
          matched_metrics: m.matched,
          matched_dimensions: d.matched,
          matched_tags: t.matched,
        },
      });
    }
    found.sort((a, b) => b.match_score - a.match_score || (a.updated_at < b.updated_at ? 1 : a.updated_at > b.updated_at ? -1 : 0));
    return found.slice(0, limit);
  }
}
