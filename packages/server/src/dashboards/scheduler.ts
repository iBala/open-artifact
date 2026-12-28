/**
 * Lightweight background scheduler for dashboard datasets that declare a
 * `ConnectionDataSource.schedule` (hourly, daily at UTC hour, or interval_minutes).
 *
 * Uses durable `dataset_sync_runs` rows as a cross-restart/replica lease (with
 * 5-minute stale-run recovery) and bounds work per tick so a single server
 * cannot be overwhelmed by scheduled refreshes.
 */

import { and, eq, inArray, like } from 'drizzle-orm';
import { isConnectionDataSource, type DatasetSchedule } from '@open-artifact/dashboard';
import type { AppContext } from '../http/app.js';
import { artifacts } from '../db/schema.js';
import { trustedCaller } from '../auth/caller.js';
import { dashboardsOf, pullOf } from './index.js';

const TICK_INTERVAL_MS = 60_000;
const MAX_SYNCS_PER_TICK = 20;

export function isScheduleDue(
  schedule: DatasetSchedule,
  lastRunIso: string | null,
  now: Date = new Date(),
): boolean {
  const nowMs = now.getTime();
  if (!lastRunIso) {
    if (schedule.cadence === 'daily') {
      return now.getUTCHours() >= (schedule.hour_utc ?? 0);
    }
    return true;
  }

  const last = new Date(lastRunIso);
  if (Number.isNaN(last.getTime())) return true;
  const elapsedMs = nowMs - last.getTime();

  if (schedule.cadence === 'interval') {
    const intervalMs = Math.max(15, schedule.interval_minutes ?? 60) * 60_000;
    return elapsedMs >= intervalMs;
  }

  if (schedule.cadence === 'hourly') {
    const lastHourKey = last.toISOString().slice(0, 13);
    const nowHourKey = now.toISOString().slice(0, 13);
    return nowHourKey > lastHourKey;
  }

  // daily
  const lastDay = last.toISOString().slice(0, 10);
  const nowDay = now.toISOString().slice(0, 10);
  const targetHour = schedule.hour_utc ?? 0;
  return nowDay > lastDay && now.getUTCHours() >= targetHour;
}

export class DashboardScheduler {
  private timer: NodeJS.Timeout | null = null;
  private ticking = false;

  constructor(private readonly context: AppContext) {}

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.tick();
    }, TICK_INTERVAL_MS);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  async tick(now: Date = new Date()): Promise<{ attempted: number; succeeded: number; failed: number }> {
    if (this.ticking) return { attempted: 0, succeeded: 0, failed: 0 };
    this.ticking = true;
    let attempted = 0;
    let succeeded = 0;
    let failed = 0;

    try {
      this.context.connections.recoverStaleRuns();
      const openIds = [...this.context.realtime.hocuspocus.documents.keys()];
      const scheduledRows = this.context.database.db
        .select({ id: artifacts.id, ownerId: artifacts.ownerId })
        .from(artifacts)
        .where(and(eq(artifacts.type, 'dashboard'), like(artifacts.content, '%"schedule"%')))
        .all();

      const dashRows = [...scheduledRows];
      if (openIds.length > 0) {
        const seen = new Set(scheduledRows.map((row) => row.id));
        const missingOpen = openIds.filter((id) => !seen.has(id));
        for (let i = 0; i < missingOpen.length; i += 500) {
          const chunk = missingOpen.slice(i, i + 500);
          const openRows = this.context.database.db
            .select({ id: artifacts.id, ownerId: artifacts.ownerId })
            .from(artifacts)
            .where(and(eq(artifacts.type, 'dashboard'), inArray(artifacts.id, chunk)))
            .all();
          dashRows.push(...openRows);
        }
      }

      const dashboards = dashboardsOf(this.context);
      const pull = pullOf(this.context);

      for (const dash of dashRows) {
        if (attempted >= MAX_SYNCS_PER_TICK) break;
        let structure;
        try {
          ({ structure } = await dashboards.live(dash.id));
        } catch {
          continue;
        }

        const scheduled = structure.datasets.filter(
          (d) => d.access === 'shared' && d.source && isConnectionDataSource(d.source) && d.source.schedule,
        );
        if (scheduled.length === 0) continue;

        const owner = this.context.auth.findUserById(dash.ownerId);
        if (!owner || owner.deletedAt) continue;
        const caller = trustedCaller(owner);

        for (const ds of scheduled) {
          if (attempted >= MAX_SYNCS_PER_TICK) break;
          if (!ds.source || !isConnectionDataSource(ds.source) || !ds.source.schedule) continue;
          if (this.context.connections.hasActiveRun(dash.id, ds.id)) continue;

          const latest = this.context.connections.latestRun(dash.id, ds.id);
          const referenceIso = latest?.startedAt ?? ds.as_of ?? null;
          if (!isScheduleDue(ds.source.schedule, referenceIso, now)) continue;

          attempted += 1;
          try {
            await pull.pull(caller, dash.id, ds.id, undefined, 'scheduled');
            succeeded += 1;
          } catch {
            failed += 1;
          }
        }
      }
    } finally {
      this.ticking = false;
    }

    return { attempted, succeeded, failed };
  }
}
