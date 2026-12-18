/**
 * Dashboards (DASHBOARDS_PRD.md §1–§3): a live structure in a Y.Doc, edited
 * by ops from @open-artifact/dashboard, with data in versioned dataset blobs
 * the structure points at.
 *
 * This driver is the pure part: the Y.Doc, its snapshot, the live guard, the
 * anchors and the op schema. Batches that store data (put_dataset and the
 * rest) go through the dashboard planner (dashboards/planner.ts), which the
 * kernel prefers when it is registered; `ops.apply` here is the fallback for
 * batches without rows.
 */

import type { ZodType } from 'zod';
import {
  DASHBOARD_GUIDE,
  DashboardOp,
  MAX_OPS_PER_BATCH,
  applyOps,
  checkLiveUpdate,
  dashboardRevision,
  emptyDashboard,
  parseOps,
  readYDoc,
  structureToYDoc,
  writeStructure,
  yDocToStructure,
  type OpError,
} from '@open-artifact/dashboard';
import { dashboardSnapshot, structureFromSnapshot } from '../dashboards/content.js';
import type { ArtifactTypeDriver, OpsError } from './driver.js';

export const DASHBOARD_FALLBACK_TITLE = 'Untitled dashboard';

/** Ops that only push data: they cannot be suggested, so an agent with edit access may always send them. */
const DATA_OPS = new Set(['put_dataset', 'append_rows', 'patch_rows']);

export function toOpsError(error: OpError): OpsError {
  return {
    index: error.index,
    rule: error.rule,
    message: error.message,
    ...(error.id ? { target: error.id } : {}),
  };
}

function titleOf(content: string): string {
  const heading = /^#\s+(.+)$/m.exec(content)?.[1]?.trim();
  return heading && heading.length <= 300 ? heading : DASHBOARD_FALLBACK_TITLE;
}

export const dashboardDriver: ArtifactTypeDriver<DashboardOp> = {
  type: 'dashboard',
  live: true,
  contentFormat: 'markdown',
  noun: 'dashboard',
  allowsEmptyContent: true,
  fallbackTitle: DASHBOARD_FALLBACK_TITLE,
  pages: false,
  // @AI answers on a widget or the dashboard (dashboards/composer.ts).
  aiComments: true,
  // CSV and the JSON spec come from /api/v1/dashboards/:id/export and friends.
  exports: [],
  anchors: {
    kinds: ['document', 'widget', 'datum'],
    relocate(anchor) {
      // Widgets are re-found by id against the live state (settle), not here.
      return { found: anchor.kind === 'document' || anchor.kind === 'widget' || anchor.kind === 'datum', drifted: false };
    },
  },
  liveDoc: {
    seed(content) {
      return structureToYDoc(structureFromSnapshot(content) ?? emptyDashboard(titleOf(content)));
    },
    settle(document) {
      const { structure, dropped } = readYDoc(document);
      // Whatever a client wrote straight into the Yjs state, only entries
      // that parse are kept.
      if (dropped.length) writeStructure(document, structure, 'server:sanitize');
      return {
        snapshot: dashboardSnapshot(structure),
        anchorTargets: new Set(structure.widgets.map((widget) => widget.id)),
        dropped: dropped.length ? { entries: dropped.length } : null,
      };
    },
    snapshot(document) {
      return dashboardSnapshot(yDocToStructure(document));
    },
    replace(document, content) {
      const next = structureFromSnapshot(content);
      if (!next) return;
      // Datasets change only through data ops: a replaced snapshot keeps the current pointers.
      const current = yDocToStructure(document);
      writeStructure(document, { ...next, datasets: current.datasets }, 'server:replace');
    },
    guard(before, update, subject) {
      const check = checkLiveUpdate(before, update, subject.role === 'editor' ? 'editor' : 'commenter');
      return check.ok ? null : (check.reason ?? 'That change is not allowed.');
    },
    revision(document) {
      return dashboardRevision(document);
    },
    guardsEditors: true,
  },
  ops: {
    schema: DashboardOp as unknown as ZodType<DashboardOp>,
    maxBatch: MAX_OPS_PER_BATCH,
    validate(raw) {
      return parseOps(raw).errors.map(toOpsError);
    },
    apply(document, ops, options) {
      const result = applyOps(document, ops, {
        mode: options.mode,
        author: options.author,
        ...(options.threadId ? { thread_id: options.threadId } : {}),
        ...(options.baseRevision !== undefined ? { base_revision: options.baseRevision } : {}),
      });
      return {
        ok: result.ok,
        applied: result.applied,
        errors: result.errors.map(toOpsError),
        revision: result.revision,
        created: result.created.map((entry) => entry.id),
        suggestionIds: result.suggestion_id ? [result.suggestion_id] : [],
        summary: result.ok ? result.summary.join('; ') : 'Nothing was changed.',
      };
    },
    agentMayApplyDirectly(ops) {
      return (
        ops.length > 0 &&
        ops.every((op) => {
          const name = (op as { op?: unknown } | null)?.op;
          return typeof name === 'string' && DATA_OPS.has(name);
        })
      );
    },
  },
  guide: () => DASHBOARD_GUIDE,
};
