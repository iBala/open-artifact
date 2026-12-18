/**
 * The ops kernel (DASHBOARDS_PRD.md F2): one pipeline for every typed
 * artifact's operations.
 *
 * edit_doc, POST /api/artifacts/:id/ops and (later) edit_dashboard stay
 * separate for agents, each with its own schema. Underneath they all call
 * applyBatch, which does, once for every type:
 *
 *   1. the access check, narrowed by the caller's scopes;
 *   2. the page lock;
 *   3. the mode rules: suggest needs comment access; direct needs edit access,
 *      and an agent also needs the owner to have allowed direct edits;
 *   4. shape validation against the type's Zod op schema;
 *   5. idempotency: the same key from the same person answers what the first
 *      call did, without applying anything again;
 *   6. the revision check (base_revision);
 *   7. the driver's apply, inside the realtime transaction, all or nothing;
 *      or, for a dry run, against a copy that is thrown away;
 *   8. the version record, credited to the person, the agent or the AI
 *      (options.author: the AI placing a change somebody asked for);
 *   9. events (artifact.updated, from the version record).
 *
 * Errors are ApiErrors: 'validation_failed' (with details.errors listing each
 * op's problem), 'version_conflict' for a stale base_revision, 'forbidden',
 * 'not_found', 'unsupported_type'.
 */

import { createHash } from 'node:crypto';
import { and, eq, lt } from 'drizzle-orm';
import * as Y from 'yjs';
import type { Db } from '../db/index.js';
import { artifactYdocs, artifacts as artifactsTable, opIdempotency } from '../db/schema.js';
import { canAccess } from '../artifacts/access.js';
import type { ArtifactDetail, ArtifactService } from '../artifacts/service.js';
import type { SharingService } from '../artifacts/sharing.js';
import type { CommentService } from '../comments/service.js';
import type { PageService } from '../pages/service.js';
import type { Realtime } from '../realtime/server.js';
import { isAgentCaller, type Caller } from '../auth/caller.js';
import { actorOf, type EventActor } from '../events/bus.js';
import { ApiError, notFound } from '../errors.js';
import { nowIso } from '../time.js';
import { driverFor } from './registry.js';
import type { OpsApplyOptions, OpsAuthor, OpsError, OpsOutcome } from './driver.js';

export interface BatchOptions {
  /** 'suggest' (the default) or 'direct'. */
  mode?: 'suggest' | 'direct';
  /** Refuse the batch if the artifact moved on since this revision. */
  base_revision?: string;
  /** A repeated call with the same key is a no-op that answers what the first did. */
  idempotency_key?: string;
  /** Validate and try the batch on a copy; change nothing. */
  dry_run?: boolean;
  /** The comment thread this batch answers. Must be on the same artifact. */
  thread_id?: string;
  /**
   * Who the change is credited to, when it is not the caller: the server's AI
   * placing a change a person asked for. The caller is still the one whose
   * access is checked. Server-internal; never taken from a request.
   */
  author?: OpsAuthor;
  /**
   * Who set the change off, when the caller writes on their behalf: a viewer
   * pressing Refresh on a shared dataset, written as the owner because a viewer
   * may not edit. The version and the event name this person, and the version's
   * reason says why. Server-internal; never taken from a request.
   */
  triggeredBy?: { caller: Caller; reason: string };
}

export interface BatchResult {
  ok: true;
  /** How many ops were applied. */
  applied: number;
  /** The revision after the batch (for a dry run: what it would be). */
  revision: string;
  /** Ids of items the batch created. */
  created: string[];
  /** Ids of suggestions created, in suggest mode. */
  suggestionIds: string[];
  /** What changed, in a sentence. */
  summary: string;
  mode: 'suggest' | 'direct';
  dryRun: boolean;
  /** True when this answer was replayed for a repeated idempotency key. */
  replayed: boolean;
  /** What the type adds about the batch (OpsOutcome.extra). */
  extra?: Record<string, unknown>;
}

/**
 * A batch worked out before the realtime transaction, for types whose ops
 * carry work that cannot happen inside it: a dashboard stores its dataset
 * blobs first (async), then writes the structure.
 */
export interface PlannedBatch {
  /** What the batch does; for a dry run or a refusal, the whole answer. */
  outcome: OpsOutcome;
  /**
   * Runs inside the realtime transaction. Returns null when the state moved
   * on since it was planned; the kernel then plans again from the new state.
   */
  commit?(document: Y.Doc): OpsOutcome | null;
  /** Whether a batch that lands is recorded as a version now. Default true. */
  version?: boolean;
  /** After the batch landed and was stored. */
  landed?(outcome: OpsOutcome): void;
}

export interface BatchPlanner {
  plan(input: {
    artifactId: string;
    caller: Caller;
    /** A copy of the live state as it stands; the planner may read it, not keep it. */
    state: Y.Doc;
    ops: unknown[];
    options: OpsApplyOptions;
    dryRun: boolean;
    /** Who events should name: the caller, or whoever set the change off. */
    actor: EventActor;
  }): Promise<PlannedBatch>;
}

/** How many times a planned batch is re-planned when the state keeps moving under it. */
const PLAN_ATTEMPTS = 3;

/** Idempotency keys are kept this long. */
export const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;

export interface OpsKernelDeps {
  db: Db;
  artifacts: ArtifactService;
  sharing: SharingService;
  pages: PageService;
  comments: CommentService;
  realtime: Realtime;
}

export class OpsKernel {
  /** Planners by artifact type, registered by types that plan their batches (dashboards). */
  readonly planners = new Map<string, BatchPlanner>();

  constructor(private readonly deps: OpsKernelDeps) {}

  /** What a caller may do through ops on an artifact: read only, suggest, or edit. */
  accessOf(artifact: ArtifactDetail, caller: Caller): 'read' | 'suggest' | 'edit' {
    const facts = this.deps.sharing.accessFactsFor(artifact);
    if (canAccess(caller, facts, 'edit')) return 'edit';
    if (canAccess(caller, facts, 'comment')) return 'suggest';
    return 'read';
  }

  /** Whether the owner allows agents to apply changes directly. */
  agentsMayEditDirectly(artifactId: string): boolean {
    const row = this.deps.db
      .select({ mode: artifactsTable.aiEditMode })
      .from(artifactsTable)
      .where(eq(artifactsTable.id, artifactId))
      .get();
    return row?.mode === 'direct';
  }

  /** Who a change is credited to: the person in the browser, or their agent. */
  authorOf(caller: Caller): OpsAuthor {
    const user = caller.user;
    if (!user) throw new ApiError('unauthenticated', 'You need to be signed in to do this.');
    if (caller.actor?.kind === 'mcp') return { id: caller.actor.connectionId, kind: 'agent', name: caller.actor.label };
    if (isAgentCaller(caller)) return { id: user.id, kind: 'agent', name: 'Agent' };
    return { id: user.id, kind: 'user', name: user.displayName ?? user.email };
  }

  async applyBatch(artifactId: string, caller: Caller, rawOps: unknown, options: BatchOptions = {}): Promise<BatchResult> {
    const { artifacts, sharing, pages, comments, realtime } = this.deps;
    const user = caller.user;
    if (!user) throw new ApiError('unauthenticated', 'You need to be signed in to do this.');

    // 1. Access. Somebody who cannot see it is told it does not exist.
    const artifact = artifacts.get(artifactId);
    const facts = sharing.accessFactsFor(artifact);
    if (!canAccess(caller, facts, 'view')) throw notFound('artifact');
    const driver = driverFor(artifact.type);
    if (!driver.ops || !driver.liveDoc) {
      throw new ApiError('unsupported_type', `That artifact is ${artifact.type}, which is not edited by ops.`);
    }
    const noun = driver.noun;
    const access = this.accessOf(artifact, caller);
    if (access === 'read') {
      throw new ApiError(
        'forbidden',
        `You can read this ${noun} but not change it. Ask its owner for comment or edit access.`,
      );
    }

    // 2. The page lock.
    if (driver.pages) pages.requireUnlocked(artifact.id);

    // 3. Mode.
    const mode = options.mode ?? 'suggest';
    if (mode !== 'suggest' && mode !== 'direct') throw new ApiError('validation_failed', 'mode must be "suggest" or "direct".');
    if (mode === 'direct') {
      if (access !== 'edit') {
        throw new ApiError(
          'forbidden',
          `You can suggest changes to this ${noun} but not edit it directly. Send the same ops in suggest mode.`,
        );
      }
      if (
        isAgentCaller(caller) &&
        !this.agentsMayEditDirectly(artifact.id) &&
        !(Array.isArray(rawOps) && driver.ops.agentMayApplyDirectly?.(rawOps))
      ) {
        throw new ApiError(
          'forbidden',
          `This ${noun}'s owner lets agents suggest changes only. Send the same ops in suggest mode; a person will accept them.`,
        );
      }
    }

    // 4. Shape.
    if (!Array.isArray(rawOps)) throw new ApiError('validation_failed', `ops must be a list of ops (see ${driver.type}_guide).`);
    const shapeErrors = driver.ops.validate(rawOps);
    if (shapeErrors.length) throw opsRefused(shapeErrors);

    if (options.thread_id !== undefined && comments.artifactIdFor(options.thread_id) !== artifact.id) {
      throw new ApiError('validation_failed', `That thread is on a different ${noun}.`);
    }

    // 5. Idempotency.
    const key = options.idempotency_key;
    const requestHash = key ? fingerprint({ ops: rawOps, mode, thread: options.thread_id ?? null, dry: !!options.dry_run }) : '';
    if (key) {
      const earlier = this.recall(artifact.id, user.id, key);
      if (earlier) {
        if (earlier.requestHash !== requestHash) {
          throw new ApiError('validation_failed', 'That idempotency_key was already used for a different batch. Use a new key.');
        }
        return { ...(JSON.parse(earlier.response) as BatchResult), replayed: true };
      }
    }

    const author = options.author ?? this.authorOf(options.triggeredBy?.caller ?? caller);
    const versionReason = options.triggeredBy?.reason ?? (author.kind === 'user' ? 'saved' : author.kind);
    const eventActor = actorOf(options.triggeredBy?.caller ?? caller);
    const versionUserId = options.triggeredBy ? (options.triggeredBy.caller.user?.id ?? null) : author.kind === 'user' ? author.id : null;
    const applyOptions = {
      mode,
      author,
      ...(options.thread_id ? { threadId: options.thread_id } : {}),
      ...(options.base_revision !== undefined ? { baseRevision: options.base_revision } : {}),
    };

    // Pins ids on an artifact nobody has opened yet, so the ids a read showed
    // are the ids the batch finds.
    await this.pinLiveState(artifact.id);

    // 6 and 7. Revision check and apply (the driver checks the revision, inside
    // the same transaction, so nothing can land between the check and the apply).
    let outcome: OpsOutcome;
    const planner = this.planners.get(artifact.type);
    if (planner) {
      outcome = await this.runPlanned(planner, artifact.id, caller, rawOps, applyOptions, !!options.dry_run, {
        reason: versionReason,
        userId: versionUserId,
        actor: eventActor,
      });
    } else if (options.dry_run) {
      const copy = await realtime.snapshotState(artifact.id);
      try {
        outcome = driver.ops.apply(copy, rawOps, applyOptions);
      } finally {
        copy.destroy();
      }
    } else {
      // 8. A batch that lands is stored at once and recorded as a version,
      // which also announces artifact.updated (9).
      outcome = await realtime.applyBatch(artifact.id, (document) => driver.ops!.apply(document, rawOps, applyOptions), {
        reason: versionReason,
        userId: versionUserId,
        // The event names who made the change: the caller (or whoever set it
        // off), even when the AI is credited with it.
        actor: eventActor,
      });
    }
    if (!outcome.ok) throw opsRefused(outcome.errors);

    const result: BatchResult = {
      ok: true,
      applied: outcome.applied,
      revision: outcome.revision,
      created: outcome.created,
      suggestionIds: outcome.suggestionIds,
      summary: (options.dry_run ? 'Dry run, nothing changed. ' : '') + (outcome.summary ?? `Applied ${outcome.applied} op(s).`),
      mode,
      dryRun: !!options.dry_run,
      replayed: false,
      ...(outcome.extra ? { extra: outcome.extra } : {}),
    };
    if (key && !options.dry_run) this.remember(artifact.id, user.id, key, requestHash, result);
    return result;
  }

  /** A planned batch: plan on a copy, then commit in the realtime transaction, re-planning if the state moved. */
  private async runPlanned(
    planner: BatchPlanner,
    artifactId: string,
    caller: Caller,
    ops: unknown[],
    options: OpsApplyOptions,
    dryRun: boolean,
    version: { reason: string; userId: string | null; actor: EventActor },
  ): Promise<OpsOutcome> {
    const { realtime } = this.deps;
    for (let attempt = 0; attempt < PLAN_ATTEMPTS; attempt += 1) {
      const state = await realtime.snapshotState(artifactId);
      let planned: PlannedBatch;
      try {
        planned = await planner.plan({ artifactId, caller, state, ops, options, dryRun, actor: version.actor });
      } finally {
        state.destroy();
      }
      if (dryRun || !planned.outcome.ok || !planned.commit) return planned.outcome;
      const commit = planned.commit;
      let moved = false;
      const outcome = await realtime.applyBatch(
        artifactId,
        (document) => {
          const landed = commit(document);
          if (landed) return landed;
          moved = true;
          return { ...planned.outcome, ok: false, errors: [] };
        },
        planned.version === false ? false : version,
      );
      if (moved) continue;
      if (outcome.ok) planned.landed?.(outcome);
      return outcome;
    }
    throw new ApiError('version_conflict', 'The artifact kept changing while this batch was applied. Read it again and resend the batch.');
  }

  /**
   * The live state, loaded through the server and stored once, so a type that
   * mints ids on first load (a doc's block ids) keeps the same ones after.
   */
  async pinLiveState(artifactId: string): Promise<void> {
    const state = await this.deps.realtime.transact(artifactId, (document) => Buffer.from(Y.encodeStateAsUpdate(document)));
    // Two first reads can race here; whichever stores first wins.
    this.deps.db.insert(artifactYdocs).values({ artifactId, state, updatedAt: nowIso() }).onConflictDoNothing().run();
  }

  private recall(artifactId: string, userId: string, key: string) {
    const cutoff = new Date(Date.now() - IDEMPOTENCY_TTL_MS).toISOString();
    this.deps.db.delete(opIdempotency).where(lt(opIdempotency.createdAt, cutoff)).run();
    return this.deps.db
      .select()
      .from(opIdempotency)
      .where(and(eq(opIdempotency.artifactId, artifactId), eq(opIdempotency.userId, userId), eq(opIdempotency.key, key)))
      .get();
  }

  private remember(artifactId: string, userId: string, key: string, requestHash: string, result: BatchResult): void {
    this.deps.db
      .insert(opIdempotency)
      .values({ artifactId, userId, key, requestHash, response: JSON.stringify(result), createdAt: nowIso() })
      .onConflictDoNothing()
      .run();
  }
}

/** The error for a refused batch: what was wrong with each op, and that nothing changed. */
export function opsRefused(errors: OpsError[]): ApiError {
  const stale = errors.some((error) => error.rule === 'stale_revision');
  return new ApiError(
    stale ? 'version_conflict' : 'validation_failed',
    `Nothing was changed. ${errors.map((error) => `${error.index >= 0 ? `op ${error.index}: ` : ''}${error.message}`).join(' ')}`,
    { errors },
  );
}

function fingerprint(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}
