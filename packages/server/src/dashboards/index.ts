/**
 * Dashboards, wired into one app: the dataset store and its retention, the
 * search index, the kernel's planner, the service the MCP tools and REST
 * routes share, and pull refresh (§5). One per app, set up when its routes
 * are registered.
 */

import { eq } from 'drizzle-orm';
import type { AppContext } from '../http/app.js';
import { artifacts } from '../db/schema.js';
import { DatasetStore } from './datasets.js';
import { DashboardService } from './service.js';
import { PullService } from './pull.js';
import { dashboardIsSensitive } from './sensitive.js';
import { DashboardComposer } from './composer.js';

const services = new WeakMap<AppContext, DashboardService>();
const pulls = new WeakMap<AppContext, PullService>();
const contexts = new WeakMap<DashboardService, AppContext>();
const composers = new WeakMap<DashboardService, DashboardComposer>();

export function setUpDashboards(context: AppContext): DashboardService {
  const existing = services.get(context);
  if (existing) return existing;
  const store = new DatasetStore(context.database.db, context.assets.blobs);
  store.attach(context.events);
  const service = new DashboardService(context, store);
  service.search.attach(context.events);
  context.kernel.planners.set('dashboard', service.planner);
  services.set(context, service);
  contexts.set(service, context);

  // Pull refresh: per_viewer rows come from the host for each caller, and sources are checked against its catalogue.
  const pull = new PullService(context, service);
  pulls.set(context, pull);
  service.viewerRows = async ({ artifactId, dataset, caller, filters }) => {
    if (!caller.user) return null;
    const rows = await pull.viewerRows({ artifactId, ref: dataset, caller, ...(filters ? { filters } : {}) });
    return { rows: rows.rows, as_of: rows.as_of };
  };
  service.validateSource = (workspaceId, source, label, teamspaceId) =>
    pull.sourceProblems(workspaceId, source, label, teamspaceId ?? null);

  // A dashboard marked sensitive is sensitive to webhooks, and is never public.
  const db = context.database.db;
  const sensitiveBefore = context.workspaceWebhooks.sensitiveOf;
  context.workspaceWebhooks.sensitiveOf = (artifactId) => dashboardIsSensitive(db, artifactId) || sensitiveBefore(artifactId);
  // Marked sensitive while public, by an op or a live edit: the link closes
  // (the access facts already read it as private), recorded as share.changed.
  context.events.on('artifact.updated', (event) => {
    if (event.data.type !== 'dashboard') return;
    const row = db.select({ isPublic: artifacts.isPublic }).from(artifacts).where(eq(artifacts.id, event.data.artifactId)).get();
    if (row?.isPublic !== 1 || !dashboardIsSensitive(db, event.data.artifactId)) return;
    context.events
      .atomically((record) => {
        context.sharing.setPublic(event.data.artifactId, false);
        record('share.changed', { artifactId: event.data.artifactId, change: 'public' }, event.actor);
      })
      .dispatch();
  });
  const refusalBefore = context.sharing.publicRefusal;
  context.sharing.publicRefusal = (artifactId) =>
    dashboardIsSensitive(db, artifactId)
      ? 'This dashboard is marked sensitive, so it cannot be made public. Share it with people or the workspace, or clear "sensitive" in its settings first.'
      : (refusalBefore?.(artifactId) ?? null);
  return service;
}

/** The dashboard service of an app. */
export function dashboardsOf(context: AppContext): DashboardService {
  return services.get(context) ?? setUpDashboards(context);
}

/** The app a dashboard service belongs to. */
export function appOf(service: DashboardService): AppContext {
  const context = contexts.get(service);
  if (!context) throw new Error('That dashboard service was not set up with setUpDashboards.');
  return context;
}

/** The composer (compose_dashboard, "@AI" on widgets) working with a dashboard service. */
export function composerFor(service: DashboardService): DashboardComposer {
  const existing = composers.get(service);
  if (existing) return existing;
  const context = contexts.get(service);
  if (!context) throw new Error('That dashboard service was not set up with setUpDashboards.');
  const composer = new DashboardComposer(context, service);
  composers.set(service, composer);
  return composer;
}

/** The composer of an app. */
export function composerOf(context: AppContext): DashboardComposer {
  return composerFor(dashboardsOf(context));
}

/** Pull refresh of an app. */
export function pullOf(context: AppContext): PullService {
  dashboardsOf(context);
  return pulls.get(context)!;
}

export { DashboardService, type ViewerRowsResolver, type ViewerRowsRequest, type SourceValidator } from './service.js';
export { DatasetStore, DATA_EXPIRED_MESSAGE, KEEP_DATASET_VERSIONS } from './datasets.js';
export { PullService, DATA_REQUEST_TYP } from './pull.js';
export { DashboardComposer } from './composer.js';
