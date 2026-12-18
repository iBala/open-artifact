/**
 * The MCP tools for dashboards. Each one is the twin of a REST endpoint under
 * /api/v1/dashboards: the same input (one Zod schema, dashboards/inputs.ts),
 * the same service call, the same errors. The answer is the same JSON object
 * the REST endpoint returns.
 *
 * They act with the person's own access, narrowed by the connection's scopes:
 * the consumer MCP connection has no delete scope and no public sharing, so
 * delete_dashboard is refused here and nothing can be made public.
 */

import type { ZodType } from 'zod';
import { ApiError } from '../errors.js';
import type { AppContext } from '../http/app.js';
import { parseInput, jsonSchemaOf } from '../schema/zod.js';
import { DASHBOARD_INPUTS, DASHBOARD_INPUTS_DOCUMENTED, type DashboardToolName } from '../dashboards/inputs.js';
import { appOf, composerFor, dashboardsOf, pullOf } from '../dashboards/index.js';
import type { FilterValues } from '@open-artifact/dashboard';
import type { DashboardService } from '../dashboards/service.js';
import type { Caller } from '../auth/caller.js';
import type { OpsError } from '../types/driver.js';
import { callerOfTool, checkLimit, errorResult, textResult, type McpTool, type McpToolAnnotations, type McpToolContext, type McpToolResult } from './kit.js';

function service(ctx: McpToolContext): DashboardService {
  if (!ctx.app) throw new ApiError('internal_error', 'Dashboards are not available on this connection.');
  return dashboardsOf(ctx.app as AppContext);
}

function json(value: unknown): McpToolResult {
  return textResult(JSON.stringify(value));
}

/** A refused batch: every op's problem, so the agent can fix them all at once. */
function refusal(error: ApiError): McpToolResult | null {
  const errors = error.details?.errors as OpsError[] | undefined;
  if (!errors) return null;
  return errorResult(
    JSON.stringify({
      error: { code: error.code, message: 'Nothing was changed: the batch lands whole or not at all.', errors },
    }),
  );
}

interface ToolSpec<K extends DashboardToolName> {
  name: K;
  annotations: McpToolAnnotations;
  description: string;
  /** Counts against the person's publish budget, like any other write. */
  limited?: boolean;
  run(service: DashboardService, caller: Caller, input: ReturnType<(typeof DASHBOARD_INPUTS)[K]['parse']>): unknown;
}

function tool<K extends DashboardToolName>(spec: ToolSpec<K>): McpTool {
  return {
    name: spec.name,
    annotations: spec.annotations,
    description: spec.description,
    inputSchema: jsonSchemaOf(DASHBOARD_INPUTS_DOCUMENTED[spec.name]),
    async run(args, ctx) {
      const input = parseInput(DASHBOARD_INPUTS[spec.name] as ZodType, args, 'The input') as ReturnType<(typeof DASHBOARD_INPUTS)[K]['parse']>;
      if (spec.limited) {
        const limited = checkLimit(ctx, 'publish', ctx.config.limits.publishesPerHour);
        if (limited) return limited;
      }
      try {
        return json(await spec.run(service(ctx), callerOfTool(ctx), input));
      } catch (error) {
        if (error instanceof ApiError) {
          const refused = refusal(error);
          if (refused) return refused;
        }
        throw error;
      }
    },
  };
}

const READ = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };

export const DASHBOARD_TOOLS: readonly McpTool[] = [
  tool({
    name: 'dashboard_guide',
    annotations: { title: 'Read the guide to building dashboards', ...READ },
    description:
      'Read how to build Open Artifact dashboards with operations: every widget type as JSON Schema, which widget ' +
      'suits which shape of data, the query language, filters, theme tokens, limits and a worked example. Call it ' +
      'once per session before creating or editing a dashboard.',
    run: (s) => s.guide(),
  }),
  tool({
    name: 'create_dashboard',
    annotations: { title: 'Create a dashboard', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    description:
      'Create a dashboard, private to you until you share it: a title, optional datasets (rows plus an optional ' +
      'schema) and optional operations (widgets, filters, layout; see dashboard_guide), applied together. Returns ' +
      'its id, link, revision and headline_summary, and any broken widgets.',
    limited: true,
    run: (s, caller, input) => s.create(caller, input),
  }),
  tool({
    name: 'read_dashboard',
    annotations: { title: 'Read a dashboard', ...READ },
    description:
      'Read a dashboard you can open: its outline, every widget with its props and the values it shows now (so you ' +
      'can check your work without downloading rows), filters, each dataset with its schema, row count and three ' +
      'sample rows, pending suggestions, broken widgets, and the revision to pass as base_revision.',
    run: (s, caller, input) => s.read(caller, input),
  }),
  tool({
    name: 'read_dataset',
    annotations: { title: "Read a dashboard's data", ...READ },
    description: "Page through a dataset's rows (default 100 a page, at most 1000), at the version the dashboard shows or an earlier one.",
    run: (s, caller, input) => s.readDataset(caller, input),
  }),
  tool({
    name: 'edit_dashboard',
    annotations: { title: 'Edit a dashboard', readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    description:
      'Change a dashboard with a batch of operations (widgets, layout, filters, data, text, theme, settings; see ' +
      'dashboard_guide). The batch lands whole or not at all; every error names the item and field and suggests a ' +
      'fix. mode "suggest" (default) holds it for a person to accept; "direct" applies it where you may. Pass ' +
      'base_revision from read_dashboard, an idempotency_key to make retries safe, dry_run to check first.',
    limited: true,
    run: (s, caller, input) => s.edit(caller, input),
  }),
  tool({
    name: 'put_dataset',
    annotations: { title: 'Add or replace a dataset', readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    description:
      'Add a dataset to a dashboard, or replace one with a new version: rows (the schema is read from them unless ' +
      'given), as_of, access ("shared", or "per_viewer" with a source and no rows). Widgets that the new data ' +
      'breaks are listed, not refused. Returns the dataset id and version, revision and headline_summary.',
    limited: true,
    run: (s, caller, input) => s.putDataset(caller, input),
  }),
  tool({
    name: 'refresh',
    annotations: { title: "Refresh a dashboard's data", readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    description:
      'Push new rows for one or more datasets of a dashboard at once. No model runs. Returns headline_summary (its ' +
      'KPIs, e.g. "Open POs 128 (+12%)") and broken_widgets if a column the widgets use went missing.',
    limited: true,
    run: (s, caller, input) => s.refresh(caller, input),
  }),
  tool({
    name: 'pull_dataset',
    annotations: { title: "Pull a dataset's rows from its source", readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    description:
      'Fetch a dataset afresh from the host system its source names (the Refresh button). A shared dataset gets a ' +
      'new version everyone sees; a per_viewer dataset gets rows for you alone, never stored (page them with ' +
      'read_dataset). If the host cannot answer, the last data stays and the error is refresh_failed.',
    run: (s, caller, input) => pullOf(appOf(s)).pull(caller, input.dashboard, input.dataset, input.filters as FilterValues | undefined),
  }),
  tool({
    name: 'find_dashboards',
    annotations: { title: 'Find dashboards', ...READ },
    description:
      'Search the dashboards you can open by words (title, description, tags) and by the metrics and dimensions ' +
      'they cover. Each result has match_score and the parts it was made from.',
    run: (s, caller, input) => s.find(caller, input),
  }),
  tool({
    name: 'list_dashboard_versions',
    annotations: { title: "List a dashboard's versions", ...READ },
    description: "A dashboard's version history, newest first, with labels and who made each.",
    run: (s, caller, input) => s.listVersions(caller, input),
  }),
  tool({
    name: 'restore_dashboard_version',
    annotations: { title: 'Restore a dashboard version', readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    description:
      'Put an earlier version back, for everybody, as a new version. If the data that version showed has expired, ' +
      'its structure comes back and those datasets say so until refreshed (expired_datasets).',
    run: (s, caller, input) => s.restore(caller, input),
  }),
  tool({
    name: 'label_dashboard_version',
    annotations: { title: 'Name a dashboard version', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    description: 'Give a version a name (the current state if version is left out). A labelled version keeps its data.',
    run: (s, caller, input) => s.label(caller, input),
  }),
  tool({
    name: 'duplicate_dashboard',
    annotations: { title: 'Duplicate a dashboard', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    description: 'Copy a dashboard, with its current data, into a new one of your own (private until you share it).',
    limited: true,
    run: (s, caller, input) => s.duplicate(caller, input),
  }),
  tool({
    name: 'delete_dashboard',
    annotations: { title: 'Delete a dashboard', readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    description:
      'Delete a dashboard you own, permanently. Needs a credential with the delete scope; this connection may not ' +
      'have it, in which case the dashboard can be deleted in the browser.',
    run: (s, caller, input) => s.delete(caller, input),
  }),
  tool({
    name: 'compose_dashboard',
    annotations: { title: 'Compose a dashboard with the AI', readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    description:
      "Optional: let the server's AI write the operations for you. Give an intent and either inline datasets (a new " +
      'dashboard; they are stored as put_dataset stores them, and the AI sees only each schema, row count and 3 ' +
      'sample rows) or an existing dashboard (optionally a widget_id or dataset ids to focus on). Returns a dry-run ' +
      'preview (ops, summary, warnings, headline_summary) unless apply is true; applied, the batch arrives as the ' +
      "dashboard's AI setting allows (usually a suggestion). Uses the instance's AI quota. You can always send the " +
      'ops yourself with create_dashboard or edit_dashboard instead.',
    limited: true,
    run: (s, caller, input) => composerFor(s).compose(caller, input),
  }),
];
