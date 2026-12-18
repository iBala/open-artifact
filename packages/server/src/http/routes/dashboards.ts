/**
 * Dashboards over REST: the twin of every dashboard MCP tool, under
 * /api/v1/dashboards, with the same names, inputs (the same Zod schemas) and
 * errors, plus what the web app needs: the rows endpoint and CSV exports.
 *
 * The rows endpoint, GET /api/v1/dashboards/:id/datasets/:datasetId, streams a
 * dataset version's gzipped JSON ({"schema", "rows"}) as stored. Asked for by
 * version, it is immutable and cached for a year; the ETag is the blob's hash.
 * A per_viewer dataset answers 409 per_viewer_dataset: its rows come from the
 * pull protocol, never from storage. Expired data answers 410 dataset_expired.
 */

import type { Context, Hono } from 'hono';
import { gunzipSync } from 'node:zlib';
import { TEXT_PROP, type FilterValues } from '@open-artifact/dashboard';
import { docToHtml, markdownToDoc } from '@open-artifact/doc';
import type { AppContext, AppEnv } from '../app.js';
import { callerOf, currentCaller, requireUser } from '../session.js';
import { readJsonObject } from '../body.js';
import { parseInput } from '../../schema/zod.js';
import { ApiError } from '../../errors.js';
import { DASHBOARD_INPUTS } from '../../dashboards/inputs.js';
import { composerOf, dashboardsOf, pullOf, setUpDashboards } from '../../dashboards/index.js';
import { expiredError, perViewerError } from '../../dashboards/service.js';

/** Ops and datasets can carry rows: up to the dataset limit, with JSON's own overhead. */
function bodyCap(context: AppContext): number {
  return context.config.limits.datasetMaxBytes * 2 + 1024 * 1024;
}

export function registerDashboardRoutes(app: Hono<AppEnv>, context: AppContext): void {
  setUpDashboards(context);
  const dashboards = () => dashboardsOf(context);
  const { rateLimiter, config } = context;
  const writeLimit = rateLimiter.middleware({ by: 'user', bucket: 'publish', limit: config.limits.publishesPerHour, windowSeconds: 3600 });

  const body = async (c: Context<AppEnv>) => readJsonObject(c.req.raw, bodyCap(context));
  const id = (c: Context<AppEnv>) => c.req.param('id') ?? '';

  // Static paths first, so they are never read as a dashboard id.
  app.get('/api/v1/dashboards/guide', (c) => c.json(dashboards().guide()));

  app.post('/api/v1/dashboards/find', requireUser, async (c) => {
    const input = parseInput(DASHBOARD_INPUTS.find_dashboards, await body(c), 'The request');
    return c.json(dashboards().find(currentCaller(c), input));
  });

  // compose_dashboard: a new dashboard from inline datasets, or one that exists.
  app.post('/api/v1/dashboards/compose', requireUser, writeLimit, async (c) => {
    // A new dashboard: there is none to name.
    const input = parseInput(DASHBOARD_INPUTS.compose_dashboard, { ...(await body(c)), dashboard: undefined }, 'The request');
    return c.json(await composerOf(context).compose(currentCaller(c), input));
  });

  app.post('/api/v1/dashboards/:id/compose', requireUser, writeLimit, async (c) => {
    const input = parseInput(DASHBOARD_INPUTS.compose_dashboard, { ...(await body(c)), dashboard: id(c) }, 'The request');
    return c.json(await composerOf(context).compose(currentCaller(c), input));
  });

  app.post('/api/v1/dashboards', requireUser, writeLimit, async (c) => {
    const input = parseInput(DASHBOARD_INPUTS.create_dashboard, await body(c), 'The request');
    return c.json(await dashboards().create(currentCaller(c), input), 201);
  });

  app.get('/api/v1/dashboards/:id', async (c) => {
    const input = parseInput(
      DASHBOARD_INPUTS.read_dashboard,
      {
        dashboard: id(c),
        ...(c.req.query('filters') !== undefined ? { filters: jsonQuery(c.req.query('filters')!, 'filters') } : {}),
        ...(c.req.query('max_rows') !== undefined ? { max_rows: Number(c.req.query('max_rows')) } : {}),
      },
      'The request',
    );
    return c.json(await dashboards().read(callerOf(c), input));
  });

  app.delete('/api/v1/dashboards/:id', requireUser, (c) => {
    const input = parseInput(DASHBOARD_INPUTS.delete_dashboard, { dashboard: id(c), confirm: c.req.query('confirm') === 'true' ? true : undefined }, 'The request');
    return c.json(dashboards().delete(currentCaller(c), input));
  });

  app.post('/api/v1/dashboards/:id/ops', requireUser, writeLimit, async (c) => {
    const input = parseInput(DASHBOARD_INPUTS.edit_dashboard, { ...(await body(c)), dashboard: id(c) }, 'The request');
    return c.json(await dashboards().edit(currentCaller(c), input));
  });

  app.post('/api/v1/dashboards/:id/datasets', requireUser, writeLimit, async (c) => {
    const input = parseInput(DASHBOARD_INPUTS.put_dataset, { ...(await body(c)), dashboard: id(c) }, 'The request');
    return c.json(await dashboards().putDataset(currentCaller(c), input));
  });

  app.post('/api/v1/dashboards/:id/refresh', requireUser, writeLimit, async (c) => {
    const input = parseInput(DASHBOARD_INPUTS.refresh, { ...(await body(c)), dashboard: id(c) }, 'The request');
    return c.json(await dashboards().refresh(currentCaller(c), input));
  });

  /** The rows of one dataset version, gzipped, as stored. */
  app.get('/api/v1/dashboards/:id/datasets/:datasetId', async (c) => {
    const caller = callerOf(c);
    const service = dashboards();
    const { artifact } = service.resolve(caller, id(c));
    const datasetId = c.req.param('datasetId');
    const asked = c.req.query('version');
    let version: number;
    if (asked !== undefined) {
      version = Number(asked);
      if (!Number.isInteger(version) || version < 1) throw new ApiError('validation_failed', 'version must be a whole number from 1.');
    } else {
      const { structure } = await service.live(artifact.id);
      const ref = structure.datasets.find((dataset) => dataset.id === datasetId);
      if (!ref) throw new ApiError('not_found', `No dataset ${datasetId} on this dashboard.`);
      if (ref.access === 'per_viewer') throw perViewerError(datasetId);
      version = ref.version;
    }
    const row = service.store.versionRow(artifact.id, datasetId, version);
    const why = service.store.unavailable(row);
    if (why === 'not_found') throw new ApiError('not_found', `${datasetId} has no version ${version}.`);
    if (why === 'per_viewer') throw perViewerError(datasetId);
    const blob = why ? null : await service.store.blobOf(row!);
    if (!blob) throw expiredError(datasetId, version);

    const etag = `"${blob.sha256}"`;
    // Private: who may read it is decided per person. Pinned to a version, it never changes.
    c.header('Cache-Control', asked !== undefined ? 'private, max-age=31536000, immutable' : 'private, no-cache');
    c.header('ETag', etag);
    c.header('Vary', 'Cookie, Authorization, Accept-Encoding');
    c.header('X-Dataset-Version', String(version));
    if (c.req.header('if-none-match') === etag) return c.body(null, 304);
    const acceptsGzip = /\bgzip\b/.test(c.req.header('accept-encoding') ?? '');
    if (!acceptsGzip) {
      return c.body(new Uint8Array(gunzipSync(blob.gzipped)), 200, { 'Content-Type': 'application/json; charset=utf-8' });
    }
    return c.body(new Uint8Array(blob.gzipped), 200, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Encoding': 'gzip' });
  });

  app.get('/api/v1/dashboards/:id/datasets/:datasetId/rows', async (c) => {
    const query = (name: string) => (c.req.query(name) !== undefined ? { [name]: Number(c.req.query(name)) } : {});
    const input = parseInput(
      DASHBOARD_INPUTS.read_dataset,
      { dashboard: id(c), dataset: c.req.param('datasetId'), ...query('version'), ...query('offset'), ...query('limit') },
      'The request',
    );
    return c.json(await dashboards().readDataset(callerOf(c), input));
  });

  /**
   * A per_viewer dataset's rows for the person asking (§5): fetched from the
   * host for them, or from memory while fresh. Never stored, and never kept by
   * a shared cache. ?filters= as on read. When the host cannot answer and
   * earlier rows are still kept, they come back with stale: true and
   * refresh_error; otherwise 502 refresh_failed.
   */
  app.get('/api/v1/dashboards/:id/datasets/:datasetId/viewer', async (c) => {
    c.header('Cache-Control', 'private, no-store');
    c.header('Vary', 'Cookie, Authorization');
    const caller = callerOf(c);
    const service = dashboards();
    const { artifact } = service.resolve(caller, id(c));
    const datasetId = c.req.param('datasetId');
    const { structure } = await service.live(artifact.id);
    const ref = structure.datasets.find((dataset) => dataset.id === datasetId);
    if (!ref) throw new ApiError('not_found', `No dataset ${datasetId} on this dashboard.`);
    const filters = c.req.query('filters') !== undefined ? (jsonQuery(c.req.query('filters')!, 'filters') as FilterValues) : undefined;
    const rows = await pullOf(context).viewerRows({ artifactId: artifact.id, ref, caller, ...(filters ? { filters } : {}) });
    return c.json({ dataset: ref.id, access: 'per_viewer', row_count: rows.rows.length, ...rows });
  });

  /**
   * The Refresh button (pull_dataset): a shared dataset gets a new version
   * from its host for everyone; a per_viewer one, fresh rows for this person
   * (then read them from the viewer endpoint above). Body: {filters?}.
   */
  app.post('/api/v1/dashboards/:id/datasets/:datasetId/pull', requireUser, async (c) => {
    c.header('Cache-Control', 'private, no-store');
    const raw = await readJsonObject(c.req.raw, 64 * 1024).catch(() => ({}));
    const input = parseInput(DASHBOARD_INPUTS.pull_dataset, { ...raw, dashboard: id(c), dataset: c.req.param('datasetId') }, 'The request');
    return c.json(await pullOf(context).pull(currentCaller(c), input.dashboard, input.dataset, input.filters as FilterValues | undefined));
  });

  app.get('/api/v1/dashboards/:id/datasets/:datasetId/versions', (c) => {
    return c.json(dashboards().datasetVersions(callerOf(c), id(c), c.req.param('datasetId')));
  });

  app.get('/api/v1/dashboards/:id/datasets/:datasetId/csv', async (c) => {
    const asked = c.req.query('version');
    const version = asked === undefined ? undefined : Number(asked);
    if (version !== undefined && (!Number.isInteger(version) || version < 0)) throw new ApiError('validation_failed', 'version must be a whole number.');
    const { filename, csv } = await dashboards().datasetCsv(callerOf(c), id(c), c.req.param('datasetId'), version);
    return csvResponse(c, filename, csv);
  });

  app.get('/api/v1/dashboards/:id/widgets/:widgetId/csv', async (c) => {
    const filters = c.req.query('filters') !== undefined ? (jsonQuery(c.req.query('filters')!, 'filters') as FilterValues) : undefined;
    const { filename, csv } = await dashboards().widgetCsv(callerOf(c), id(c), c.req.param('widgetId'), filters);
    return csvResponse(c, filename, csv);
  });

  app.get('/api/v1/dashboards/:id/export', async (c) => {
    const format = c.req.query('format') ?? 'json';
    if (format !== 'json') throw new ApiError('validation_failed', 'format must be "json". CSV is per dataset or widget.');
    return c.json(await dashboards().exportSpec(callerOf(c), id(c)));
  });

  /**
   * Text and callout widgets as HTML, rendered and sanitised by the doc
   * package exactly as docs render Markdown, so people reading a dashboard
   * never download that package. Only the dashboard's own text, for somebody
   * who may view it.
   */
  app.get('/api/v1/dashboards/:id/text', async (c) => {
    const { artifact } = dashboards().resolve(callerOf(c), id(c));
    const { structure, revision } = await dashboards().live(artifact.id);
    const widgets: Record<string, { source: string; html: string }> = {};
    for (const widget of structure.widgets) {
      if (widget.type !== 'text' && widget.type !== 'callout') continue;
      const prop = TEXT_PROP[widget.type];
      const source = prop ? (widget.props as Record<string, unknown>)[prop] : undefined;
      if (typeof source !== 'string' || !source) continue;
      let html: string;
      try {
        html = docToHtml(markdownToDoc(source));
      } catch {
        html = `<p>${source.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`)}</p>`;
      }
      widgets[widget.id] = { source, html };
    }
    c.header('Cache-Control', 'private, no-cache');
    return c.json({ revision, widgets });
  });

  app.get('/api/v1/dashboards/:id/versions', (c) => {
    const input = parseInput(DASHBOARD_INPUTS.list_dashboard_versions, { dashboard: id(c) }, 'The request');
    return c.json(dashboards().listVersions(callerOf(c), input));
  });

  app.post('/api/v1/dashboards/:id/versions/label', requireUser, async (c) => {
    const input = parseInput(DASHBOARD_INPUTS.label_dashboard_version, { ...(await body(c)), dashboard: id(c) }, 'The request');
    return c.json(await dashboards().label(currentCaller(c), input));
  });

  app.post('/api/v1/dashboards/:id/versions/:version/restore', requireUser, async (c) => {
    const input = parseInput(
      DASHBOARD_INPUTS.restore_dashboard_version,
      { dashboard: id(c), version: Number(c.req.param('version')) },
      'The request',
    );
    return c.json(await dashboards().restore(currentCaller(c), input));
  });

  app.post('/api/v1/dashboards/:id/duplicate', requireUser, writeLimit, async (c) => {
    const raw = await readJsonObject(c.req.raw, 64 * 1024).catch(() => ({}));
    const input = parseInput(DASHBOARD_INPUTS.duplicate_dashboard, { ...raw, dashboard: id(c) }, 'The request');
    return c.json(await dashboards().duplicate(currentCaller(c), input), 201);
  });
}

function jsonQuery(value: string, name: string): unknown {
  try {
    return JSON.parse(value);
  } catch {
    throw new ApiError('validation_failed', `${name} must be JSON, e.g. {"f:region":"North"}.`);
  }
}

function csvResponse(c: Context<AppEnv>, filename: string, csv: string) {
  c.header('Content-Disposition', `attachment; filename="${filename}"`);
  c.header('Cache-Control', 'private, no-store');
  return c.body(csv, 200, { 'Content-Type': 'text/csv; charset=utf-8' });
}
