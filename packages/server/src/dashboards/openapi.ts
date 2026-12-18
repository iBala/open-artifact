/**
 * The dashboard endpoints as openapi.ts describes them. Request bodies come
 * from the same Zod schemas the routes and the MCP tools validate with.
 */

import type { ZodObject, ZodType } from 'zod';
import { DASHBOARD_INPUTS_DOCUMENTED, type DashboardToolName } from './inputs.js';

interface DashboardOperation {
  summary: string;
  description?: string;
  auth: 'required' | 'optional' | 'none';
  responses: Record<string, string>;
  requestBody?: ZodType;
}

/** A tool's input as a REST body: the dashboard comes from the path. */
function bodyOf(tool: DashboardToolName): ZodType {
  return (DASHBOARD_INPUTS_DOCUMENTED[tool] as ZodObject).omit({ dashboard: true } as never);
}

const READ_ERRORS = { '404': 'No such dashboard you can open', '400': 'Not a dashboard, or a bad parameter' };
const WRITE_ERRORS = {
  '400': 'A bad input or op, with errors naming each one and what to do',
  '401': 'Not signed in',
  '403': 'Not allowed to change it, or not directly',
  '404': 'No such dashboard you can open',
  '409': 'The dashboard changed since base_revision',
};

export const DASHBOARD_API_OPERATIONS: Record<string, DashboardOperation> = {
  'GET /api/v1/dashboards/guide': {
    summary: 'The guide to building dashboards (dashboard_guide)',
    description: 'The widget catalogue as JSON Schema, which widget suits which data, the query language, theme tokens, limits and a worked example.',
    auth: 'none',
    responses: { '200': 'The guide' },
  },
  'POST /api/v1/dashboards': {
    summary: 'Create a dashboard (create_dashboard)',
    description: 'A title, optional datasets and optional ops, applied together. Private until shared.',
    auth: 'required',
    requestBody: DASHBOARD_INPUTS_DOCUMENTED.create_dashboard,
    responses: { '201': '{ id, url, title, revision, version, created, summary, headline_summary, broken_widgets, warnings }', ...WRITE_ERRORS },
  },
  'POST /api/v1/dashboards/compose': {
    summary: 'Compose a new dashboard with the AI (compose_dashboard)',
    description:
      'intent plus datasets inline ({name: {rows, schema?, as_of?}}). The AI sees each schema, row count and 3 sample rows, never more. A dry-run preview (ops, summary, warnings, headline_summary) unless apply is true, which creates the dashboard with those datasets and ops.',
    auth: 'required',
    requestBody: (DASHBOARD_INPUTS_DOCUMENTED.compose_dashboard as ZodObject).omit({ dashboard: true } as never),
    responses: { '200': '{ dry_run, dashboard, title, mode, ops, summary, warnings, broken_widgets, headline_summary, attempts, ... }', ...WRITE_ERRORS },
  },
  'POST /api/v1/dashboards/:id/compose': {
    summary: 'Compose on a dashboard with the AI (compose_dashboard)',
    description:
      "intent, optionally widget_id and dataset ids to focus on. A dry-run preview unless apply is true; applied, the batch arrives as the dashboard's AI setting allows the caller (a suggestion unless the setting is direct and the caller may edit).",
    auth: 'required',
    requestBody: bodyOf('compose_dashboard'),
    responses: { '200': '{ dry_run, mode, ops, summary, warnings, broken_widgets, headline_summary, suggestion_id?, ... }', ...WRITE_ERRORS },
  },
  'POST /api/v1/dashboards/find': {
    summary: 'Find dashboards (find_dashboards)',
    description: 'Full-text search over title, description and tags, plus overlap of metrics, dimensions and tags. Only dashboards you can open.',
    auth: 'required',
    requestBody: DASHBOARD_INPUTS_DOCUMENTED.find_dashboards,
    responses: { '200': '{ dashboards: [{ id, url, title, match_score, score_parts, ... }] }', '401': 'Not signed in' },
  },
  'GET /api/v1/dashboards/:id': {
    summary: 'Read a dashboard (read_dashboard)',
    description:
      'The outline, widgets with their props and current values, filters, datasets (schema, row count, 3 sample rows), suggestions, broken widgets, revision and headline_summary. ?filters= takes JSON filter values by filter id; ?max_rows= rows per chart.',
    auth: 'optional',
    responses: { '200': 'The read', ...READ_ERRORS },
  },
  'DELETE /api/v1/dashboards/:id': {
    summary: 'Delete a dashboard (delete_dashboard)',
    description: 'Permanent. Needs ?confirm=true, a credential with the artifacts:delete scope, and ownership.',
    auth: 'required',
    responses: { '200': '{ deleted: true, id }', '400': 'Not confirmed', '401': 'Not signed in', '403': 'Not the owner, or no delete scope', '404': 'No such dashboard you can open' },
  },
  'POST /api/v1/dashboards/:id/ops': {
    summary: 'Edit a dashboard (edit_dashboard)',
    description: 'A batch of ops; it lands whole or not at all. mode suggest (default) or direct; base_revision, idempotency_key and dry_run as for docs.',
    auth: 'required',
    requestBody: bodyOf('edit_dashboard'),
    responses: { '200': '{ ok, revision, applied, created, summary, broken_widgets, warnings, headline_summary, ... }', ...WRITE_ERRORS },
  },
  'POST /api/v1/dashboards/:id/datasets': {
    summary: 'Add or replace a dataset (put_dataset)',
    description: 'Rows (schema read from them unless given), as_of, access, source. per_viewer datasets take a schema and source, never rows.',
    auth: 'required',
    requestBody: bodyOf('put_dataset'),
    responses: { '200': '{ dataset, revision, datasets, broken_widgets, headline_summary, ... }', ...WRITE_ERRORS },
  },
  'POST /api/v1/dashboards/:id/refresh': {
    summary: "Refresh a dashboard's data (refresh)",
    description: 'New rows for several datasets at once. No model runs. Returns headline_summary and broken_widgets.',
    auth: 'required',
    requestBody: bodyOf('refresh'),
    responses: { '200': '{ revision, datasets, headline_summary, broken_widgets, ... }', ...WRITE_ERRORS },
  },
  'GET /api/v1/dashboards/:id/datasets/:datasetId': {
    summary: "A dataset version's rows, for the viewer",
    description:
      'The stored JSON ({ schema, rows }), gzipped (Content-Encoding: gzip) when accepted. ?version= pins a version: then it is immutable and cached for a year; the ETag is the blob hash. 409 per_viewer_dataset: its rows come per viewer from the pull protocol. 410 dataset_expired: refresh to load current data.',
    auth: 'optional',
    responses: { '200': '{ schema, rows }', '304': 'Not modified', '404': 'No such dashboard, dataset or version', '409': 'per_viewer_dataset', '410': 'dataset_expired' },
  },
  'GET /api/v1/dashboards/:id/datasets/:datasetId/rows': {
    summary: "Page through a dataset's rows (read_dataset)",
    description: '?version= (default: what the dashboard shows), ?offset=, ?limit= (default 100, at most 1000).',
    auth: 'optional',
    responses: { '200': '{ dataset, version, schema, row_count, offset, rows, next_offset }', '409': 'per_viewer_dataset', '410': 'dataset_expired', ...READ_ERRORS },
  },
  'GET /api/v1/dashboards/:id/datasets/:datasetId/viewer': {
    summary: "A per_viewer dataset's rows, for the person asking",
    description:
      'Fetched for this viewer from the host the source names (pull protocol), or served from memory while fresh (max_age, at most 10 minutes). Never stored, and Cache-Control: private, no-store. ?filters= (JSON, by filter id) is sent to the host. When the host cannot answer but earlier rows are kept, they come back with stale: true and refresh_error.',
    auth: 'required',
    responses: {
      '200': '{ dataset, access, schema, rows, row_count, as_of, fetched_at, cached, stale?, refresh_error? } (400 when the dataset is shared: read it from the rows endpoint)',
      '401': 'Not signed in',
      '403': 'You did not sign in through the host this data comes from',
      '429': 'Too many host calls for you or this dashboard',
      '502': 'refresh_failed: the host did not answer, or answered wrongly (details.reason)',
      ...READ_ERRORS,
    },
  },
  'POST /api/v1/dashboards/:id/datasets/:datasetId/pull': {
    summary: 'Refresh a dataset from its source now (pull_dataset)',
    description:
      'The Refresh button. A shared dataset gets a new version from the host (scope "workspace"), which everyone sees; a per_viewer dataset gets fresh rows for you alone (scope "viewer"), never stored: then load them from the viewer endpoint. Identical concurrent pulls share one host call. On failure the last data stays and the answer is 502 refresh_failed.',
    auth: 'required',
    requestBody: (DASHBOARD_INPUTS_DOCUMENTED.pull_dataset as ZodObject).omit({ dashboard: true, dataset: true } as never),
    responses: {
      '200': '{ id, dataset, access, as_of, row_count, stored, version?, revision?, headline_summary?, broken_widgets?, schema?, sample_rows? }',
      '401': 'Not signed in',
      '403': 'You did not sign in through the host this data comes from',
      '429': 'Too many host calls for you or this dashboard',
      '502': 'refresh_failed: the host did not answer, or answered wrongly (details.reason)',
      ...READ_ERRORS,
    },
  },
  'GET /api/v1/dashboards/:id/datasets/:datasetId/versions': {
    summary: "A dataset's stored versions",
    description: 'Newest first, each with its schema, row count, as_of, access, state and whether its rows can still be read.',
    auth: 'optional',
    responses: { '200': '{ dataset, versions }', ...READ_ERRORS },
  },
  'GET /api/v1/dashboards/:id/datasets/:datasetId/csv': {
    summary: 'Export a dataset as CSV',
    description: 'Needs edit access, or the dashboard to allow exports. ?version= for an earlier version.',
    auth: 'optional',
    responses: { '200': 'CSV', '403': 'Exports are not allowed', '409': 'per_viewer_dataset', '410': 'dataset_expired', ...READ_ERRORS },
  },
  'GET /api/v1/dashboards/:id/widgets/:widgetId/csv': {
    summary: 'Export what a widget shows as CSV',
    description: 'The widget\'s query result under ?filters= (JSON, by filter id). Needs edit access, or the dashboard to allow exports.',
    auth: 'optional',
    responses: { '200': 'CSV', '403': 'Exports are not allowed', ...READ_ERRORS },
  },
  'GET /api/v1/dashboards/:id/export': {
    summary: "Export a dashboard's spec as JSON",
    description: 'The structure (widgets, filters, layout, theme, dataset references; no rows). ?format=json.',
    auth: 'optional',
    responses: { '200': '{ format, schema_version, id, revision, structure }', ...READ_ERRORS },
  },
  'GET /api/v1/dashboards/:id/text': {
    summary: 'Text and callout widgets rendered to HTML',
    description:
      "The Markdown of each text and callout widget, rendered on the server with the doc package's sanitiser, so a reader needs no Markdown code. Keyed by widget id: { source, html }.",
    auth: 'optional',
    responses: { '200': '{ revision, widgets }', ...READ_ERRORS },
  },
  'GET /api/v1/dashboards/:id/versions': {
    summary: "A dashboard's versions (list_dashboard_versions)",
    auth: 'optional',
    responses: { '200': '{ id, current, versions }', ...READ_ERRORS },
  },
  'POST /api/v1/dashboards/:id/versions/label': {
    summary: 'Name a version (label_dashboard_version)',
    description: 'Body: { label, version? }. Without a version, the dashboard as it stands. A labelled version keeps its data.',
    auth: 'required',
    requestBody: bodyOf('label_dashboard_version'),
    responses: { '200': '{ version }', ...WRITE_ERRORS },
  },
  'POST /api/v1/dashboards/:id/versions/:version/restore': {
    summary: 'Restore a version (restore_dashboard_version)',
    description: 'Puts it back as a new version. Datasets whose data expired are listed in expired_datasets and say so until refreshed. Needs edit access.',
    auth: 'required',
    responses: { '200': '{ restored_from, version, revision, expired_datasets, headline_summary }', ...WRITE_ERRORS },
  },
  'POST /api/v1/dashboards/:id/duplicate': {
    summary: 'Duplicate a dashboard (duplicate_dashboard)',
    description: 'Body (optional): { title?, folder_id? }. The copy is yours, with the current data. A viewer may copy only where exports are allowed.',
    auth: 'required',
    requestBody: bodyOf('duplicate_dashboard'),
    responses: { '201': '{ id, url, title, revision }', ...WRITE_ERRORS },
  },
};
