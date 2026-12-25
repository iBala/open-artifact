/**
 * Built-in `internal_metrics` connector (instance-admin-only).
 *
 * Computes live platform growth & usage datasets directly from Open Artifact's
 * SQLite database: `monthly`, `weekly`, `users`, and optional `countries`
 * (when METRICS_COUNTRIES_PATH points to a JSON file of country rows).
 */

import { existsSync, readFileSync } from 'node:fs';
import { isNull } from 'drizzle-orm';
import type { Column, Row } from '@open-artifact/dashboard';
import type { Db } from '../db/index.js';
import { artifacts, artifactVersions, authSessions, comments, users } from '../db/schema.js';
import { ApiError } from '../errors.js';

export interface InternalMetricsResult {
  schema?: Column[];
  rows: Row[];
  asOf: string;
}

const MONTHLY_SCHEMA: Column[] = [
  { key: 'month', type: 'string' },
  { key: 'month_date', type: 'date' },
  { key: 'new_users', type: 'integer' },
  { key: 'cumulative_users', type: 'integer' },
  { key: 'active_users', type: 'integer' },
  { key: 'active_creators', type: 'integer' },
  { key: 'new_artifacts', type: 'integer' },
  { key: 'cumulative_artifacts', type: 'integer' },
  { key: 'artifacts_per_user', type: 'number' },
  { key: 'artifacts_per_creator', type: 'number' },
];

const WEEKLY_SCHEMA: Column[] = [
  { key: 'week', type: 'date' },
  { key: 'new_users', type: 'integer' },
  { key: 'cumulative_users', type: 'integer' },
  { key: 'active_users', type: 'integer' },
  { key: 'new_artifacts', type: 'integer' },
  { key: 'cumulative_artifacts', type: 'integer' },
  { key: 'artifacts_per_user', type: 'number' },
];

const USERS_SCHEMA: Column[] = [
  { key: 'user_id', type: 'string' },
  { key: 'name', type: 'string' },
  { key: 'email', type: 'string' },
  { key: 'joined_at', type: 'datetime' },
  { key: 'joined_date', type: 'date' },
  { key: 'last_active_date', type: 'date' },
  { key: 'total_artifacts', type: 'integer' },
  { key: 'docs', type: 'integer' },
  { key: 'html_apps', type: 'integer' },
  { key: 'dashboards', type: 'integer' },
  { key: 'decks', type: 'integer' },
  { key: 'comments', type: 'integer' },
];

function mondayOfIso(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 10);
  const day = d.getUTCDay(); // 0=Sun..6=Sat
  const diff = day === 0 ? -6 : 1 - day;
  d.setUTCDate(d.getUTCDate() + diff);
  return d.toISOString().slice(0, 10);
}

function monthOfIso(iso: string): string {
  return iso.slice(0, 7);
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export function fetchInternalMetrics(db: Db, resource: string): InternalMetricsResult | null {
  const key = resource.trim().replace(/^\/+/, '').toLowerCase();
  const asOf = new Date().toISOString();

  if (key === 'countries') {
    const file = process.env.METRICS_COUNTRIES_PATH;
    if (!file || !existsSync(file)) return null;
    try {
      const parsed = JSON.parse(readFileSync(file, 'utf8')) as unknown;
      const rows = Array.isArray(parsed)
        ? (parsed as Row[])
        : parsed && typeof parsed === 'object' && Array.isArray((parsed as { rows?: unknown }).rows)
          ? ((parsed as { rows: Row[] }).rows)
          : null;
      if (!rows) return null;
      return { rows, asOf };
    } catch {
      return null;
    }
  }

  if (key !== 'monthly' && key !== 'weekly' && key !== 'users') {
    throw new ApiError(
      'validation_failed',
      `Unknown internal_metrics resource "${resource}". Use monthly, weekly, users, or countries.`,
    );
  }

  const allUsers = db
    .select({
      id: users.id,
      email: users.email,
      displayName: users.displayName,
      createdAt: users.createdAt,
    })
    .from(users)
    .where(isNull(users.deletedAt))
    .all();

  const allArtifacts = db
    .select({
      id: artifacts.id,
      ownerId: artifacts.ownerId,
      type: artifacts.type,
      createdAt: artifacts.createdAt,
      updatedAt: artifacts.updatedAt,
    })
    .from(artifacts)
    .all();

  const allSessions = db
    .select({
      userId: authSessions.userId,
      createdAt: authSessions.createdAt,
      lastSeenAt: authSessions.lastSeenAt,
    })
    .from(authSessions)
    .all();

  const allVersions = db
    .select({
      createdBy: artifactVersions.createdByUserId,
      createdAt: artifactVersions.createdAt,
    })
    .from(artifactVersions)
    .all();

  const allComments = db
    .select({
      authorId: comments.authorId,
      createdAt: comments.createdAt,
    })
    .from(comments)
    .all();

  if (key === 'users') {
    const artByUser = new Map<string, { total: number; docs: number; html: number; dashboards: number; decks: number }>();
    const lastActiveByUser = new Map<string, string>();
    const bumpActive = (userId: string | null, ts: string | null) => {
      if (!userId || !ts) return;
      const cur = lastActiveByUser.get(userId);
      if (!cur || ts > cur) lastActiveByUser.set(userId, ts);
    };

    for (const u of allUsers) bumpActive(u.id, u.createdAt);
    for (const s of allSessions) {
      bumpActive(s.userId, s.createdAt);
      bumpActive(s.userId, s.lastSeenAt);
    }
    for (const v of allVersions) bumpActive(v.createdBy, v.createdAt);

    const commentCounts = new Map<string, number>();
    for (const c of allComments) {
      if (c.authorId) {
        commentCounts.set(c.authorId, (commentCounts.get(c.authorId) ?? 0) + 1);
        bumpActive(c.authorId, c.createdAt);
      }
    }

    for (const a of allArtifacts) {
      const counts = artByUser.get(a.ownerId) ?? { total: 0, docs: 0, html: 0, dashboards: 0, decks: 0 };
      counts.total += 1;
      if (a.type === 'doc' || a.type === 'markdown') counts.docs += 1;
      else if (a.type === 'html') counts.html += 1;
      else if (a.type === 'dashboard') counts.dashboards += 1;
      else if (a.type === 'deck') counts.decks += 1;
      artByUser.set(a.ownerId, counts);
      bumpActive(a.ownerId, a.createdAt);
      bumpActive(a.ownerId, a.updatedAt);
    }

    const rows: Row[] = allUsers.map((u) => {
      const counts = artByUser.get(u.id) ?? { total: 0, docs: 0, html: 0, dashboards: 0, decks: 0 };
      const fallbackName = u.email.split('@')[0] ?? u.email;
      const last = lastActiveByUser.get(u.id) ?? u.createdAt;
      return {
        user_id: u.id,
        name: u.displayName?.trim() || fallbackName,
        email: u.email,
        joined_at: u.createdAt,
        joined_date: u.createdAt.slice(0, 10),
        last_active_date: last.slice(0, 10),
        total_artifacts: counts.total,
        docs: counts.docs,
        html_apps: counts.html,
        dashboards: counts.dashboards,
        decks: counts.decks,
        comments: commentCounts.get(u.id) ?? 0,
      };
    });

    return { schema: USERS_SCHEMA, rows, asOf };
  }

  // Build activity events (userId, timestamp) for monthly & weekly timelines
  const events: { userId: string; ts: string }[] = [];
  for (const u of allUsers) events.push({ userId: u.id, ts: u.createdAt });
  for (const s of allSessions) {
    events.push({ userId: s.userId, ts: s.createdAt });
    if (s.lastSeenAt) events.push({ userId: s.userId, ts: s.lastSeenAt });
  }
  for (const a of allArtifacts) {
    events.push({ userId: a.ownerId, ts: a.createdAt });
    events.push({ userId: a.ownerId, ts: a.updatedAt });
  }
  for (const v of allVersions) {
    if (v.createdBy) events.push({ userId: v.createdBy, ts: v.createdAt });
  }
  for (const c of allComments) {
    if (c.authorId) events.push({ userId: c.authorId, ts: c.createdAt });
  }

  if (key === 'monthly') {
    const months = new Set<string>();
    const newUsersByM = new Map<string, number>();
    const newArtsByM = new Map<string, number>();
    const activeByM = new Map<string, Set<string>>();
    const creatorsByM = new Map<string, Set<string>>();

    for (const u of allUsers) {
      const m = monthOfIso(u.createdAt);
      months.add(m);
      newUsersByM.set(m, (newUsersByM.get(m) ?? 0) + 1);
    }
    for (const a of allArtifacts) {
      const m = monthOfIso(a.createdAt);
      months.add(m);
      newArtsByM.set(m, (newArtsByM.get(m) ?? 0) + 1);
      const set = creatorsByM.get(m) ?? new Set<string>();
      set.add(a.ownerId);
      creatorsByM.set(m, set);
    }
    for (const ev of events) {
      const m = monthOfIso(ev.ts);
      months.add(m);
      const set = activeByM.get(m) ?? new Set<string>();
      set.add(ev.userId);
      activeByM.set(m, set);
    }

    const sorted = [...months].sort();
    let cumUsers = 0;
    let cumArts = 0;
    const seenCreators = new Set<string>();
    const rows: Row[] = sorted.map((m) => {
      const nu = newUsersByM.get(m) ?? 0;
      const na = newArtsByM.get(m) ?? 0;
      cumUsers += nu;
      cumArts += na;
      const creatorsThisMonth = creatorsByM.get(m) ?? new Set<string>();
      for (const c of creatorsThisMonth) seenCreators.add(c);
      return {
        month: m,
        month_date: `${m}-01`,
        new_users: nu,
        cumulative_users: cumUsers,
        active_users: activeByM.get(m)?.size ?? 0,
        active_creators: creatorsThisMonth.size,
        new_artifacts: na,
        cumulative_artifacts: cumArts,
        artifacts_per_user: cumUsers > 0 ? round2(cumArts / cumUsers) : 0,
        artifacts_per_creator: seenCreators.size > 0 ? round2(cumArts / seenCreators.size) : 0,
      };
    });
    return { schema: MONTHLY_SCHEMA, rows: rows.slice(-12), asOf };
  }

  // weekly
  const weeks = new Set<string>();
  const newUsersByW = new Map<string, number>();
  const newArtsByW = new Map<string, number>();
  const activeByW = new Map<string, Set<string>>();

  for (const u of allUsers) {
    const w = mondayOfIso(u.createdAt);
    weeks.add(w);
    newUsersByW.set(w, (newUsersByW.get(w) ?? 0) + 1);
  }
  for (const a of allArtifacts) {
    const w = mondayOfIso(a.createdAt);
    weeks.add(w);
    newArtsByW.set(w, (newArtsByW.get(w) ?? 0) + 1);
  }
  for (const ev of events) {
    const w = mondayOfIso(ev.ts);
    weeks.add(w);
    const set = activeByW.get(w) ?? new Set<string>();
    set.add(ev.userId);
    activeByW.set(w, set);
  }

  const sortedWeeks = [...weeks].sort();
  let cumUsers = 0;
  let cumArts = 0;
  const rows: Row[] = sortedWeeks.map((w) => {
    const nu = newUsersByW.get(w) ?? 0;
    const na = newArtsByW.get(w) ?? 0;
    cumUsers += nu;
    cumArts += na;
    return {
      week: w,
      new_users: nu,
      cumulative_users: cumUsers,
      active_users: activeByW.get(w)?.size ?? 0,
      new_artifacts: na,
      cumulative_artifacts: cumArts,
      artifacts_per_user: cumUsers > 0 ? round2(cumArts / cumUsers) : 0,
    };
  });
  return { schema: WEEKLY_SCHEMA, rows: rows.slice(-26), asOf };
}
