/**
 * Spreadsheets (SPREADSHEETS_BRD.md): multi-tab workbooks in a Y.Doc, edited by
 * atomic ops from @open-artifact/sheet and evaluated with @univerjs/engine-formula.
 */

import type { ZodType } from 'zod';
import {
  MAX_OPS_PER_BATCH,
  SHEET_GUIDE,
  SheetOp,
  applySheetOps,
  checkLiveUpdate,
  emptyWorkbook,
  parseSheetOps,
  viewerWorkbook,
  workbookFromSnapshot,
  workbookRevision,
  workbookSnapshot,
  workbookToMarkdown,
  workbookToYDoc,
  writeWorkbook,
  yDocToWorkbook,
  type SheetOpError,
  type SheetWorkbook,
} from '@open-artifact/sheet';
import type { ArtifactTypeDriver, OpsError } from './driver.js';

export const SHEET_FALLBACK_TITLE = 'Untitled spreadsheet';

export function sheetOpsError(error: SheetOpError): OpsError {
  return {
    index: error.index,
    rule: error.rule,
    message: error.message,
    ...(error.target ? { target: error.target } : {}),
  };
}

function fromContent(content: string): SheetWorkbook {
  const stored = workbookFromSnapshot(content);
  if (stored) return stored;
  return emptyWorkbook(SHEET_FALLBACK_TITLE);
}

export const sheetDriver: ArtifactTypeDriver<SheetOp> = {
  type: 'sheet',
  live: true,
  contentFormat: 'markdown',
  noun: 'spreadsheet',
  allowsEmptyContent: true,
  fallbackTitle: SHEET_FALLBACK_TITLE,
  pages: false,
  aiComments: true,
  exports: [],
  viewerContent: (content) => {
    const wb = workbookFromSnapshot(content);
    return wb ? workbookSnapshot(viewerWorkbook(wb)) : content;
  },
  readableText: (content) => {
    const wb = workbookFromSnapshot(content);
    return wb ? workbookToMarkdown(viewerWorkbook(wb)) : content;
  },
  anchors: {
    kinds: ['document'],
    relocate(anchor) {
      return { found: anchor.kind === 'document', drifted: false };
    },
  },
  liveDoc: {
    seed: (content) => workbookToYDoc(fromContent(content)),
    settle(document) {
      const wb = yDocToWorkbook(document);
      return {
        snapshot: workbookSnapshot(wb),
        anchorTargets: new Set(wb.sheets.map((s) => s.id)),
        dropped: null,
      };
    },
    snapshot: (document) => workbookSnapshot(yDocToWorkbook(document)),
    replace(document, content) {
      writeWorkbook(document, fromContent(content), 'server:replace');
    },
    guard(before, update, subject) {
      const check = checkLiveUpdate(before, update, subject.role === 'editor' ? 'editor' : 'commenter');
      return check.ok ? null : (check.reason ?? 'That change is not allowed.');
    },
    revision: (document) => workbookRevision(yDocToWorkbook(document)),
    guardsEditors: true,
    commentersOnly: false,
  },
  ops: {
    schema: SheetOp as unknown as ZodType<SheetOp>,
    maxBatch: MAX_OPS_PER_BATCH,
    validate: (raw) => parseSheetOps(raw).errors.map(sheetOpsError),
    apply(document, ops, options) {
      const result = applySheetOps(document, ops, {
        ...(options.baseRevision !== undefined ? { baseRevision: options.baseRevision } : {}),
        origin: 'server:ops',
      });
      return {
        ok: result.ok,
        applied: result.applied,
        errors: result.errors.map(sheetOpsError),
        revision: result.revision,
        created: result.created.map((entry) => entry.id),
        suggestionIds: [],
        summary: result.ok ? result.summary.join('; ') : 'Nothing was changed.',
        extra: { summary: result.summary },
      };
    },
  },
  guide: () => SHEET_GUIDE,
};
