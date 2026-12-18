/**
 * Every dashboard tool's input, defined once in Zod (F3). The MCP tool's
 * inputSchema, the REST twin's validation and the OpenAPI request body all
 * come from these.
 *
 * Ops are validated op by op by the kernel (with teaching errors), so the
 * schema a request is checked with takes any list of ops; the documented
 * schema (MCP and OpenAPI) spells each op out.
 */

import { z } from 'zod';
import { Column, DashboardOp, DataSource, DatasetAccess, DatasetId } from '@open-artifact/dashboard';

const dashboard = z.string().min(1).describe('The dashboard id, or its link.');
const baseRevision = z
  .string()
  .optional()
  .describe('Refuse the batch if the dashboard changed since this revision (from read_dashboard or the last change).');
const idempotencyKey = z
  .string()
  .min(1)
  .max(200)
  .optional()
  .describe('Send the same key again and the batch is not applied twice; you get the first answer.');
const dryRun = z.boolean().optional().describe('Check the batch and report what it would do, changing nothing.');
const rows = z
  .union([z.array(z.record(z.string(), z.unknown())), z.record(z.string(), z.unknown())])
  .describe('The rows, as objects keyed by column. One object for a scalar dataset.');
const folderId = z.string().describe('One of your folders, from list_folders.');

/** A dataset as put_dataset and create_dashboard take it: put_dataset's op without "op". */
const datasetFields = {
  dataset: DatasetId.optional().describe('Left out: a new dataset. Given: a new version of that dataset, or a new dataset with this id.'),
  name: z.string().trim().min(1).max(200).optional(),
  schema: z.array(Column).min(1).max(500).optional().describe('Left out: read from the rows.'),
  rows: rows.optional(),
  as_of: z.string().max(40).optional().describe('ISO time the data describes. Default: now.'),
  access: DatasetAccess.optional().describe('"shared" (default) or "per_viewer": per_viewer datasets never store rows.'),
  source: DataSource.optional().describe('Where a pull refresh fetches it; required for per_viewer.'),
  key: z.string().optional().describe('The column that identifies a row, for patch_rows.'),
};
const datasetInput = z.object(datasetFields);

const ops = z.array(z.unknown()).describe('Operations, in order (see dashboard_guide). The batch lands whole or not at all.');
const documentedOps = z.array(DashboardOp).describe('Operations, in order (see dashboard_guide). The batch lands whole or not at all.');

export const DASHBOARD_INPUTS = {
  dashboard_guide: z.object({}),
  create_dashboard: z.object({
    title: z.string().trim().min(1).max(300),
    datasets: z.array(datasetInput).max(30).optional().describe('Datasets to add first, each like put_dataset.'),
    ops: ops.optional(),
    folder_id: folderId.optional(),
  }),
  read_dashboard: z.object({
    dashboard,
    filters: z.record(z.string(), z.unknown()).optional().describe('Filter values by filter id; left out, each filter shows its default.'),
    max_rows: z.number().int().min(1).max(200).optional().describe('Result rows shown per chart widget. Default 20; tables show 10.'),
  }),
  read_dataset: z.object({
    dashboard,
    dataset: z.string().min(1).describe('The dataset id, e.g. "d:po".'),
    version: z.number().int().min(0).optional().describe('Default: the version the dashboard shows now.'),
    offset: z.number().int().min(0).optional(),
    limit: z.number().int().min(1).max(1000).optional().describe('Default 100.'),
  }),
  edit_dashboard: z.object({
    dashboard,
    ops,
    mode: z.enum(['suggest', 'direct']).optional().describe('Defaults to suggest. Data ops (put_dataset, append_rows, patch_rows) need direct.'),
    base_revision: baseRevision,
    idempotency_key: idempotencyKey,
    dry_run: dryRun,
    thread_id: z.string().optional().describe('The comment thread these changes answer.'),
  }),
  put_dataset: z.object({
    dashboard,
    ...datasetFields,
    base_revision: baseRevision,
    idempotency_key: idempotencyKey,
    dry_run: dryRun,
  }),
  refresh: z.object({
    dashboard,
    datasets: z
      .array(
        z.object({
          dataset: DatasetId,
          rows,
          schema: z.array(Column).min(1).max(500).optional(),
          as_of: z.string().max(40).optional(),
        }),
      )
      .min(1)
      .max(30)
      .describe('New rows for one or more existing datasets, applied together.'),
    base_revision: baseRevision,
    idempotency_key: idempotencyKey,
    dry_run: dryRun,
  }),
  pull_dataset: z.object({
    dashboard,
    dataset: z.string().min(1).describe('The dataset id, e.g. "d:po". It must have a source (set_data_source).'),
    filters: z.record(z.string(), z.unknown()).optional().describe('Filter values by filter id, sent to the host with the pull.'),
  }),
  find_dashboards: z.object({
    query: z.string().max(500).optional().describe('Words to look for in the title, description and tags.'),
    metrics: z.array(z.string().min(1).max(80)).max(50).optional().describe('What it should measure, e.g. "open_po_value".'),
    dimensions: z.array(z.string().min(1).max(80)).max(50).optional().describe('What it should slice by, e.g. "supplier".'),
    tags: z.array(z.string().min(1).max(60)).max(30).optional(),
    limit: z.number().int().min(1).max(100).optional().describe('Default 20.'),
  }),
  list_dashboard_versions: z.object({ dashboard }),
  restore_dashboard_version: z.object({ dashboard, version: z.number().int().min(1) }),
  label_dashboard_version: z.object({
    dashboard,
    version: z.number().int().min(1).optional().describe('Default: the dashboard as it stands now.'),
    label: z.string().trim().min(1).max(120),
  }),
  duplicate_dashboard: z.object({
    dashboard,
    title: z.string().trim().min(1).max(300).optional(),
    folder_id: folderId.optional(),
  }),
  delete_dashboard: z.object({
    dashboard,
    confirm: z.literal(true).describe('Deleting is permanent: pass true to go ahead.'),
  }),
  compose_dashboard: z.object({
    dashboard: dashboard.optional().describe('An existing dashboard to compose on. Left out: a new dashboard, from the datasets given inline.'),
    intent: z.string().trim().min(1).max(4000).describe('What the dashboard should show or what to change, in plain words.'),
    title: z.string().trim().min(1).max(300).optional().describe('For a new dashboard. Left out: the AI proposes one.'),
    datasets: z
      .union([
        z
          .record(
            z.string().min(1).max(200),
            z.object({
              rows,
              schema: z.array(Column).min(1).max(500).optional().describe('Left out: read from the rows.'),
              as_of: z.string().max(40).optional(),
            }),
          )
          .describe('For a new dashboard: datasets by name, stored as put_dataset stores them. The AI sees only the schema, row count and 3 sample rows.'),
        z.array(z.string().min(1)).max(30).describe('For an existing dashboard: the dataset ids to focus on. Left out: all of them.'),
      ])
      .optional(),
    apply: z.boolean().optional().describe('Default false: a dry-run preview (ops, summary, warnings, headline_summary). true: apply, in the mode the dashboard\'s AI setting allows you.'),
    widget_id: z.string().min(1).optional().describe('Focus on this widget of an existing dashboard.'),
    folder_id: folderId.optional().describe('For a new dashboard applied now: one of your folders.'),
  }),
} as const;

export type DashboardToolName = keyof typeof DASHBOARD_INPUTS;
export type DashboardInput<K extends DashboardToolName> = z.output<(typeof DASHBOARD_INPUTS)[K]>;

/** The same inputs as documented: with each op's shape spelled out. */
export const DASHBOARD_INPUTS_DOCUMENTED: Record<DashboardToolName, z.ZodType> = {
  ...DASHBOARD_INPUTS,
  create_dashboard: DASHBOARD_INPUTS.create_dashboard.extend({ ops: documentedOps.optional() }),
  edit_dashboard: DASHBOARD_INPUTS.edit_dashboard.extend({ ops: documentedOps }),
};
