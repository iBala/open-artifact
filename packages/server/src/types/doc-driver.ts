/**
 * Docs: edited live through the realtime server, by block id through ops, with
 * a Markdown snapshot kept in artifacts.content so everything that reads text
 * keeps working.
 */

import type { ZodType } from 'zod';
import {
  MAX_OPS_PER_BATCH,
  applyDocToYDoc,
  applyMarkdownToYDoc,
  applyOps,
  blockIdsOf,
  docOpSchema,
  docRevision,
  docToMarkdown,
  docToYDoc,
  markdownToDoc,
  sanitizeDoc,
  validateOpShape,
  yDocToDoc,
  type DocOp,
  type OpError,
} from '@open-artifact/doc';
import { checkSuggestOnlyUpdate } from '../realtime/suggest-guard.js';
import { DOC_GUIDE } from '../mcp/doc-guide.js';
import { markdownAnchors } from './text-drivers.js';
import type { ArtifactTypeDriver, OpsError } from './driver.js';

/** The title an empty doc shows: what an empty page says in the app. */
export const DOC_FALLBACK_TITLE = 'Untitled';

function toOpsError(error: OpError): OpsError {
  return {
    index: error.index,
    rule: error.rule,
    message: error.message,
    ...(error.blockId ? { blockId: error.blockId, target: error.blockId } : {}),
  };
}

export const docDriver: ArtifactTypeDriver<DocOp> = {
  type: 'doc',
  live: true,
  contentFormat: 'markdown',
  noun: 'doc',
  allowsEmptyContent: true,
  fallbackTitle: DOC_FALLBACK_TITLE,
  pages: true,
  aiComments: true,
  exports: ['md', 'html', 'docx', 'pdf'],
  anchors: {
    // A doc's comments sit on blocks. Older threads made on its Markdown
    // snapshot (before it was a doc) keep anchoring like Markdown.
    kinds: ['document', 'heading', 'block'],
    relocate(anchor, content) {
      // Blocks are re-found by id against the live state (settle), not here.
      if (anchor.kind === 'block') return { found: true, drifted: false };
      return markdownAnchors.relocate(anchor, content);
    },
  },
  liveDoc: {
    seed(content) {
      return docToYDoc(markdownToDoc(content));
    },
    settle(document) {
      // Whatever a client sent, only safe links and images are kept. A client
      // could write any attribute straight into the Yjs state, bypassing the
      // editor that would normally refuse it.
      const { doc: clean, report } = sanitizeDoc(yDocToDoc(document));
      const droppedAny = report.droppedLinks + report.droppedImages + report.droppedBlocks > 0;
      if (droppedAny) applyDocToYDoc(document, clean, 'server:sanitize');
      return {
        snapshot: docToMarkdown(clean),
        anchorTargets: new Set(blockIdsOf(clean)),
        dropped: droppedAny ? { ...report } : null,
      };
    },
    snapshot(document) {
      return docToMarkdown(sanitizeDoc(yDocToDoc(document)).doc);
    },
    replace(document, content) {
      applyMarkdownToYDoc(document, content, 'server:replace');
    },
    guard(before, update, subject) {
      return checkSuggestOnlyUpdate(before, update, subject);
    },
    revision(document) {
      return docRevision(document);
    },
  },
  ops: {
    // Zod's inferred op and the hand-written DocOp are the same shapes.
    schema: docOpSchema as unknown as ZodType<DocOp>,
    maxBatch: MAX_OPS_PER_BATCH,
    validate(raw) {
      return raw.map((op, index) => validateOpShape(op, index)).filter((e): e is OpError => e !== null).map(toOpsError);
    },
    apply(document, ops, options) {
      const result = applyOps(document, ops, {
        mode: options.mode,
        author: options.author,
        ...(options.threadId ? { threadId: options.threadId } : {}),
        ...(options.baseRevision !== undefined ? { ifRevision: options.baseRevision } : {}),
      });
      return {
        ok: result.ok,
        applied: result.applied,
        errors: result.errors.map(toOpsError),
        revision: result.revision,
        // applyOps does not report the block ids it mints; read_doc shows them.
        created: [],
        suggestionIds: result.suggestionIds,
        summary: result.ok
          ? options.mode === 'suggest'
            ? `Proposed ${result.applied} change(s) as ${result.suggestionIds.length} suggestion(s).`
            : `Applied ${result.applied} change(s).`
          : 'Nothing was changed.',
      };
    },
  },
  guide: () => DOC_GUIDE,
};

