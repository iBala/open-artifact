/**
 * The dashboard composer (DASHBOARDS_PRD.md §2, "The composer is optional"):
 * compose_dashboard, and "@AI" in comment threads on a dashboard. Both run on
 * the server's AI (its key, limits and ai_usage) and both end in the same
 * thing every other way in sends: a batch of ops, checked by planOps.
 *
 * The model sees the guide and the op schema, the dashboard's structure, and
 * each dataset's schema, row count and at most three sample rows. It never
 * sees more rows than that, and it may not send data ops, change the
 * dashboard's settings or decide on suggestions.
 *
 * A batch the validator refuses goes back to the model once, with the exact
 * errors. compose_dashboard answers with a dry-run preview unless asked to
 * apply; applied, the batch goes through the ops kernel in the mode the
 * dashboard's AI setting allows the caller. A dashboard the caller composes
 * from nothing is theirs, and is created directly.
 */

import {
  emptyDashboard,
  headlineSummary,
  planOps,
  readingOrder,
  SERVER_QUERY_BUDGET_MS,
  DEFAULT_MAX_GROUPS,
  structureRevision,
  type ApplyResult,
  type DashboardStructure,
  type OpError,
  type Row,
} from '@open-artifact/dashboard';
import type { AppContext } from '../http/app.js';
import { isAgentCaller, requireScope, sessionCaller, type Caller } from '../auth/caller.js';
import { ApiError } from '../errors.js';
import type { ThreadView } from '../comments/service.js';
import { AI_AUTHOR } from '../ai/comment-responder.js';
import {
  AI_FORBIDDEN_OPS,
  COMPOSE_SYSTEM,
  COMPOSE_TOOL,
  DASHBOARD_COMMENT_SYSTEM,
  composePrompt,
  dashboardCommentPrompt,
  parseProposal,
  retryPrompt,
  sampleOf,
  withReference,
  type PromptDataset,
  type ProposedOps,
} from '../ai/dashboard-prompts.js';
import type { AiFeature } from '../ai/service.js';
import type { DashboardInput } from './inputs.js';
import type { DashboardAccess, DashboardService } from './service.js';
import { toOpsError } from '../types/dashboard-driver.js';

/** Room for a whole dashboard's batch. */
const COMPOSE_MAX_TOKENS = 12_000;
const COMMENT_MAX_TOKENS = 4_000;
/** A whole dashboard takes longer to write than a comment reply. */
const COMPOSE_TIMEOUT_MS = 180_000;

/** One composed batch that passed planOps, with how it got there. */
interface Composed {
  ops: unknown[];
  plan: ApplyResult;
  proposal: ProposedOps;
  attempts: number;
}

export class DashboardComposer {
  constructor(
    private readonly context: AppContext,
    private readonly dashboards: DashboardService,
  ) {}

  // -------------------------------------------------------------------------
  // compose_dashboard
  // -------------------------------------------------------------------------

  async compose(caller: Caller, input: DashboardInput<'compose_dashboard'>) {
    if (!caller.user) throw new ApiError('unauthenticated', 'You need to be signed in to do this.');
    return input.dashboard === undefined ? this.composeNew(caller, input) : this.composeExisting(caller, input, input.dashboard);
  }

  /** A new dashboard: its datasets come inline and are stored as put_dataset would; only samples reach the model. */
  private async composeNew(caller: Caller, input: DashboardInput<'compose_dashboard'>) {
    requireScope(caller, 'artifacts:write');
    if (input.widget_id !== undefined) throw new ApiError('validation_failed', 'widget_id names a widget of an existing dashboard; a new dashboard has none. Pass dashboard too.');
    if (Array.isArray(input.datasets)) {
      throw new ApiError('validation_failed', 'A new dashboard takes its datasets inline: {"<name>": {"rows": [...], "schema"?: [...]}}. Dataset ids only work with an existing dashboard.');
    }
    const named = Object.entries(input.datasets ?? {});
    const ids = datasetIds(named.map(([name]) => name));
    const datasets = named.map(([name, dataset], index) => ({
      dataset: ids[index]!,
      name: name.trim().slice(0, 200) || ids[index]!,
      rows: dataset.rows,
      ...(dataset.schema ? { schema: dataset.schema } : {}),
      ...(dataset.as_of ? { as_of: dataset.as_of } : {}),
    }));

    // The data first, without the model: rows that do not fit are the caller's to fix.
    const title = input.title ?? 'Untitled dashboard';
    const author = this.context.kernel.authorOf(caller);
    const base = datasets.length
      ? planOps(emptyDashboard(title), datasets.map((d) => ({ op: 'put_dataset', ...d })), { mode: 'direct', author, limits: this.dashboards.limits() })
      : null;
    if (base && !base.ok) throw new ApiError('validation_failed', `Nothing was composed: the datasets did not fit. ${base.errors.map((e) => e.message).join(' ')}`, { errors: base.errors.map(toOpsError) });
    const start = base?.structure ?? emptyDashboard(title);
    const data: Record<string, Row[]> = {};
    for (const write of base?.dataset_writes ?? []) data[write.dataset.id] = write.dataset.rows;

    const prompt = composePrompt({
      intent: input.intent,
      dashboard: null,
      ...(input.title ? { title: input.title } : {}),
      datasets: start.datasets.map((ref) => ({
        id: ref.id,
        name: ref.name,
        access: ref.access,
        row_count: data[ref.id]?.length ?? 0,
        schema: ref.schema,
        sample_rows: sampleOf(data[ref.id]),
      })),
    });
    const composed = await this.run(caller.user!.id, null, 'compose', COMPOSE_SYSTEM, prompt, start, true);
    const chosenTitle = input.title ?? composed.proposal.title ?? title;
    const headline = headlineSummary(composed.plan.structure, data, { budgetMs: SERVER_QUERY_BUDGET_MS, maxGroups: DEFAULT_MAX_GROUPS });
    const preview = {
      ops: composed.ops,
      summary: composed.plan.summary,
      ...(composed.proposal.summary ? { explanation: composed.proposal.summary } : {}),
      warnings: composed.plan.warnings,
      broken_widgets: composed.plan.broken_widgets,
      attempts: composed.attempts,
    };

    if (!input.apply) {
      return { dry_run: true as const, dashboard: null, title: chosenTitle, mode: 'direct' as const, headline_summary: headline, ...preview };
    }
    // Composed from nothing by the caller: their own dashboard, created directly.
    const created = await this.dashboards.create(caller, {
      title: chosenTitle,
      datasets,
      ops: composed.ops,
      ...(input.folder_id !== undefined ? { folder_id: input.folder_id } : {}),
    });
    return {
      dry_run: false as const,
      dashboard: created.id,
      url: created.url,
      title: created.title,
      mode: 'direct' as const,
      revision: created.revision,
      created: created.created,
      headline_summary: created.headline_summary,
      ...preview,
      summary: created.summary,
      warnings: created.warnings,
      broken_widgets: created.broken_widgets,
    };
  }

  private async composeExisting(caller: Caller, input: DashboardInput<'compose_dashboard'>, reference: string) {
    const { artifact, access } = this.dashboards.resolve(caller, reference);
    if (access === 'view') {
      requireScope(caller, 'artifacts:write');
      throw new ApiError('forbidden', 'You can read this dashboard but not change it, so the AI cannot compose on it for you. Ask its owner for comment or edit access.');
    }
    if (input.apply) requireScope(caller, 'artifacts:write');
    if (input.folder_id !== undefined) throw new ApiError('validation_failed', 'folder_id is for a new dashboard; this one already exists.');
    if (input.datasets !== undefined && !Array.isArray(input.datasets)) {
      throw new ApiError('validation_failed', 'To add data to an existing dashboard, call put_dataset first; then pass the dataset ids here.');
    }

    const { structure, revision } = await this.dashboards.live(artifact.id);
    if (structure.settings.ai_mode === 'off') {
      throw new ApiError('forbidden', "This dashboard's owner has turned AI off for it (settings.ai_mode is \"off\").");
    }
    if (input.widget_id !== undefined && !structure.widgets.some((w) => w.id === input.widget_id)) {
      throw new ApiError('validation_failed', `No widget ${input.widget_id} on this dashboard.${structure.widgets.length ? ` Its widgets: ${structure.widgets.map((w) => w.id).join(', ')}.` : ''}`);
    }
    const focus = input.datasets as string[] | undefined;
    for (const id of focus ?? []) {
      if (!structure.datasets.some((d) => d.id === id)) {
        throw new ApiError('validation_failed', `No dataset ${id} on this dashboard.${structure.datasets.length ? ` Its datasets: ${structure.datasets.map((d) => d.id).join(', ')}.` : ''}`);
      }
    }
    const mode = this.modeFor(caller, artifact.id, access, structure);

    const { data } = await this.dashboards.dataFor(artifact.id, structure, caller);
    const prompt = composePrompt({
      intent: input.intent,
      dashboard: outlineOf(structure),
      datasets: promptDatasets(structure, data, focus),
      ...(input.widget_id !== undefined ? { widgetId: input.widget_id } : {}),
    });
    const composed = await this.run(caller.user!.id, artifact.id, 'compose', COMPOSE_SYSTEM, prompt, structure, true);
    const preview = {
      ops: composed.ops,
      ...(composed.proposal.summary ? { explanation: composed.proposal.summary } : {}),
      attempts: composed.attempts,
    };

    if (!input.apply) {
      return {
        dry_run: true as const,
        dashboard: artifact.id,
        url: this.dashboards.url(artifact),
        title: composed.plan.structure.title,
        mode,
        revision,
        summary: composed.plan.summary,
        warnings: composed.plan.warnings,
        broken_widgets: composed.plan.broken_widgets,
        headline_summary: headlineSummary(composed.plan.structure, data, { budgetMs: SERVER_QUERY_BUDGET_MS, maxGroups: DEFAULT_MAX_GROUPS }),
        ...preview,
      };
    }
    // The caller asked and is the one checked; the change itself is the AI's.
    const applied = await this.dashboards.edit(caller, { dashboard: artifact.id, ops: composed.ops, mode }, { author: AI_AUTHOR });
    return { ...applied, dashboard: artifact.id, title: composed.plan.structure.title, ...preview };
  }

  /**
   * How the AI's batch arrives: directly only when the dashboard's AI mode is
   * direct and the caller could edit directly themselves; otherwise as one
   * suggestion for a person to accept.
   */
  private modeFor(caller: Caller, artifactId: string, access: DashboardAccess, structure: DashboardStructure): 'direct' | 'suggest' {
    if (structure.settings.ai_mode !== 'direct') return 'suggest';
    if (access !== 'edit' && access !== 'owner') return 'suggest';
    if (isAgentCaller(caller) && !this.context.kernel.agentsMayEditDirectly(artifactId)) return 'suggest';
    return 'direct';
  }

  // -------------------------------------------------------------------------
  // "@AI" in a thread on a dashboard
  // -------------------------------------------------------------------------

  /**
   * Answers a thread: the reply to post, after placing any change it asked
   * for (as a suggestion linked to the thread, or directly where the
   * dashboard's AI mode and the asker's access allow).
   */
  async answerThread(thread: ThreadView, askedBy: string, options: { locked: boolean }): Promise<string> {
    const { structure } = await this.dashboards.live(thread.artifactId);
    const asker = this.context.auth.findUserById(askedBy);
    if (!asker) throw new ApiError('not_found', 'The person who asked is gone.');
    const caller = sessionCaller(asker);
    const changesAllowed = structure.settings.ai_mode !== 'off';
    const { data } = await this.dashboards.dataFor(thread.artifactId, structure, caller);

    const anchor = thread.anchorLost
      ? null
      : thread.anchor.kind === 'widget'
        ? { widgetId: thread.anchor.widgetId, snippet: thread.anchor.snippet }
        : thread.anchor.kind === 'datum'
          ? { widgetId: thread.anchor.widgetId, key: thread.anchor.key, snippet: thread.anchor.snippet }
          : null;
    const prompt = dashboardCommentPrompt({
      dashboard: outlineOf(structure),
      datasets: promptDatasets(structure, data),
      anchor,
      thread: thread.comments
        .filter((comment) => !comment.deleted)
        .map((comment) => ({
          name: comment.authorKind === 'ai' ? 'AI' : (comment.author?.displayName ?? comment.author?.email ?? 'Someone'),
          body: comment.body,
        })),
      changesAllowed,
    });

    const first = await this.ask(askedBy, thread.artifactId, 'comment', DASHBOARD_COMMENT_SYSTEM, prompt, false);
    let reply = first.reply || 'I have nothing to add.';
    const proposed = first.ops ?? [];
    if (proposed.length === 0) return reply;
    if (!changesAllowed) return `${reply}\n\nAI changes are off for this dashboard, so I did not make the change.`;
    if (options.locked) return `${reply}\n\nThe dashboard is locked, so I did not suggest the change.`;

    let composed: Composed;
    try {
      composed = await this.settle(askedBy, thread.artifactId, 'comment', DASHBOARD_COMMENT_SYSTEM, prompt, structure, first, false);
    } catch (error) {
      if (error instanceof ApiError && error.code === 'validation_failed' && error.details?.errors) {
        return `${reply}\n\nI could not put the change into a form the dashboard accepts, so nothing was changed.`;
      }
      throw error;
    }
    if (composed.proposal.reply) reply = composed.proposal.reply;

    const access = this.context.kernel.accessOf(this.context.artifacts.get(thread.artifactId), caller);
    if (access === 'read') return `${reply}\n\nYou cannot change this dashboard, so I did not suggest the change.`;
    const mode = structure.settings.ai_mode === 'direct' && access === 'edit' ? 'direct' : 'suggest';
    const placed = await this.place(caller, thread.artifactId, thread.id, composed.ops, mode);
    if (!placed) return `${reply}\n\nI could not place the change on the dashboard, so nothing was changed.`;
    return mode === 'direct'
      ? `${reply}\n\nI made the change on the dashboard (its AI setting lets me edit directly).`
      : `${reply}\n\nI suggested the change on the dashboard. Accept or reject it there.`;
  }

  /**
   * Applies the AI's batch through the ops kernel: checked as the person who
   * asked, credited to the AI and linked to the thread.
   */
  private async place(caller: Caller, artifactId: string, threadId: string, ops: unknown[], mode: 'direct' | 'suggest'): Promise<boolean> {
    try {
      await this.context.kernel.applyBatch(artifactId, caller, ops, { mode, thread_id: threadId, author: AI_AUTHOR });
      return true;
    } catch (error) {
      if (error instanceof ApiError) {
        this.context.logger.info('ai.dashboard_ops_refused', { artifactId, code: error.code, errors: error.details?.errors });
      } else {
        this.context.logger.error('ai.dashboard_ops_failed', { artifactId, error: String(error) });
      }
      return false;
    }
  }

  // -------------------------------------------------------------------------
  // The model, the validator and the one retry
  // -------------------------------------------------------------------------

  private async run(
    userId: string,
    artifactId: string | null,
    feature: AiFeature,
    system: string,
    prompt: string,
    structure: DashboardStructure,
    compose: boolean,
  ): Promise<Composed> {
    const first = await this.ask(userId, artifactId, feature, system, prompt, compose);
    return this.settle(userId, artifactId, feature, system, prompt, structure, first, compose);
  }

  /** Checks a proposal; on errors asks once more with exactly those errors. Throws when the second try fails too. */
  private async settle(
    userId: string,
    artifactId: string | null,
    feature: AiFeature,
    system: string,
    prompt: string,
    structure: DashboardStructure,
    first: ProposedOps,
    compose: boolean,
  ): Promise<Composed> {
    let proposal = first;
    let errors = this.check(structure, proposal);
    let attempts = 1;
    if (errors.length) {
      proposal = await this.ask(userId, artifactId, feature, system, retryPrompt(prompt, proposal.ops ?? [], errors.map(describe)), compose);
      attempts = 2;
      errors = this.check(structure, proposal);
    }
    if (errors.length) {
      throw new ApiError(
        'validation_failed',
        `The AI's batch was refused twice, so nothing was changed. ${errors.map(describe).join(' ')}`,
        { errors: errors.map(toOpsError), ops: proposal.ops ?? [] },
      );
    }
    const ops = proposal.ops!;
    const plan = planOps(structure, ops, { mode: 'direct', author: AI_AUTHOR, dry_run: true, limits: this.dashboards.limits() });
    return { ops, plan, proposal, attempts };
  }

  /** What is wrong with a proposal: its shape, the ops the AI may not send, then everything planOps checks. */
  private check(structure: DashboardStructure, proposal: ProposedOps): OpError[] {
    if (!proposal.ops) {
      return [{ index: -1, rule: 'no_ops', message: 'The answer held no "ops" list. Call propose_dashboard_ops with {"ops": [...]}.' }];
    }
    const forbidden: OpError[] = [];
    proposal.ops.forEach((op, index) => {
      const name = (op as { op?: unknown } | null)?.op;
      if (typeof name === 'string' && AI_FORBIDDEN_OPS.has(name)) {
        forbidden.push({ index, op: name, rule: 'not_allowed_for_ai', message: `op ${index}: ${name} is not allowed here. The data is already stored and the settings are the owner's; use the datasets as they are.` });
      }
    });
    if (forbidden.length) return forbidden;
    const plan = planOps(structure, proposal.ops, { mode: 'direct', author: AI_AUTHOR, dry_run: true, limits: this.dashboards.limits() });
    return plan.ok ? [] : plan.errors;
  }

  private async ask(userId: string, artifactId: string | null, feature: AiFeature, system: string, prompt: string, compose: boolean): Promise<ProposedOps> {
    const result = await this.context.ai.complete({
      userId,
      artifactId,
      feature,
      system: withReference(system),
      prompt,
      maxTokens: compose ? COMPOSE_MAX_TOKENS : COMMENT_MAX_TOKENS,
      tool: COMPOSE_TOOL,
      cacheSystem: true,
      ...(compose ? { timeoutMs: COMPOSE_TIMEOUT_MS } : {}),
    });
    return parseProposal(result);
  }
}

// ---------------------------------------------------------------------------

function describe(error: OpError): string {
  return error.message.startsWith('op ') || error.index < 0 ? error.message : `op ${error.index}${error.op ? ` (${error.op})` : ''}: ${error.message}`;
}

/** The structure as the model reads it: no rows, no suggestions, no dataset internals. */
export function outlineOf(structure: DashboardStructure): Record<string, unknown> {
  return {
    title: structure.title,
    description: structure.meta.description,
    revision: structureRevision(structure),
    sections: structure.sections.map((s) => ({ id: s.id, title: s.title, kind: s.kind })),
    filters: structure.filters,
    widgets: readingOrder(structure).map((w) => ({
      id: w.id,
      type: w.type,
      ...(w.title !== undefined ? { title: w.title } : {}),
      ...(w.section_id ? { section_id: w.section_id } : {}),
      layout: w.layout,
      ...(w.query ? { query: w.query } : {}),
      props: w.props,
      ...(w.style ? { style: w.style } : {}),
      ...(w.ignore_filters ? { ignore_filters: w.ignore_filters } : {}),
    })),
  };
}

/** Each dataset's schema, row count and at most three sample rows; per-viewer rows are never shown. */
function promptDatasets(structure: DashboardStructure, data: Record<string, Row[] | undefined>, only?: string[]): PromptDataset[] {
  return structure.datasets
    .filter((ref) => !only || only.includes(ref.id))
    .map((ref) => {
      const rows = ref.access === 'per_viewer' ? undefined : data[ref.id];
      return {
        id: ref.id,
        name: ref.name,
        access: ref.access,
        row_count: ref.access === 'per_viewer' ? 0 : (rows?.length ?? ref.row_count),
        schema: ref.schema,
        sample_rows: sampleOf(rows),
        ...(ref.access === 'per_viewer'
          ? { note: 'Rows differ by viewer and are not shown.' }
          : rows === undefined
            ? { note: 'Its rows have expired; only the schema is known.' }
            : {}),
      };
    });
}

/** Dataset ids for inline datasets, from their names: "Purchase orders" → d:purchase_orders. */
function datasetIds(names: string[]): string[] {
  const used = new Set<string>();
  return names.map((name, index) => {
    const body = name
      .toLowerCase()
      .replace(/[^0-9a-z]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 28) || `data${index + 1}`;
    let id = `d:${/^[0-9a-z]/.test(body) ? body : `d${body}`}`;
    for (let n = 2; used.has(id); n += 1) id = `d:${body.slice(0, 26)}_${n}`;
    used.add(id);
    return id;
  });
}
