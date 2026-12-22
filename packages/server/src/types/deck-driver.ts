/**
 * Decks (DECKS_BRD.md): slides in a Y.Doc, edited by ops from
 * @open-artifact/deck. The browser's editor and agents send the same ops.
 */

import type { ZodType } from 'zod';
import {
  DECK_GUIDE,
  DeckOp,
  MAX_OPS_PER_BATCH,
  applyOps,
  checkLiveUpdate,
  deckFromMarkdown,
  deckFromSnapshot,
  deckRevision,
  deckSnapshot,
  deckToMarkdown,
  deckToYDoc,
  emptyDeck,
  parseOps,
  readYDoc,
  viewerDeck,
  writeDeck,
  yDocToDeck,
  planOps,
  type Deck,
  type OpError,
} from '@open-artifact/deck';
import type { ArtifactTypeDriver, OpsError } from './driver.js';

export const DECK_FALLBACK_TITLE = 'Untitled deck';

export function deckOpsError(error: OpError): OpsError {
  return { index: error.index, rule: error.rule, message: error.message, ...(error.id ? { target: error.id } : {}) };
}

/** The stored deck, or slides made from plain Markdown (a deck published or updated as text). */
function fromContent(content: string): Deck {
  const stored = deckFromSnapshot(content);
  if (stored) return stored;
  const read = deckFromMarkdown(content, DECK_FALLBACK_TITLE);
  const start = emptyDeck(read.title.slice(0, 300));
  if (!read.ops.length) return start;
  const result = planOps(start, read.ops.slice(0, MAX_OPS_PER_BATCH), { mode: 'direct', author: { id: 'server', kind: 'user', name: '' } });
  return result.ok ? result.deck : start;
}

export const deckDriver: ArtifactTypeDriver<DeckOp> = {
  type: 'deck',
  live: true,
  contentFormat: 'markdown',
  noun: 'deck',
  allowsEmptyContent: true,
  fallbackTitle: DECK_FALLBACK_TITLE,
  pages: false,
  aiComments: true,
  exports: ['pptx', 'pdf', 'html', 'md'],
  viewerContent: (content) => {
    const deck = deckFromSnapshot(content);
    return deck ? deckSnapshot(viewerDeck(deck)) : content;
  },
  readableText: (content, { mayComment }) => {
    const deck = deckFromSnapshot(content);
    if (!deck) return content;
    return mayComment ? deckToMarkdown(deck, { notes: true }) : deckToMarkdown(viewerDeck(deck));
  },
  anchors: {
    kinds: ['document', 'slide'],
    relocate(anchor) {
      // Slides and objects are found again by id against the live state (settle).
      return { found: anchor.kind === 'document' || anchor.kind === 'slide', drifted: false };
    },
  },
  liveDoc: {
    seed: (content) => deckToYDoc(fromContent(content)),
    settle(document) {
      const { deck, dropped } = readYDoc(document);
      if (dropped.length) writeDeck(document, deck, 'server:sanitize');
      return {
        snapshot: deckSnapshot(deck),
        anchorTargets: new Set(deck.slides.flatMap((slide) => [slide.id, ...slide.elements.map((el) => el.id)])),
        dropped: dropped.length ? { entries: dropped.length } : null,
      };
    },
    snapshot: (document) => deckSnapshot(yDocToDeck(document)),
    replace(document, content) {
      writeDeck(document, fromContent(content), 'server:replace');
    },
    guard(before, update, subject) {
      const check = checkLiveUpdate(before, update, subject.role === 'editor' ? 'editor' : 'commenter');
      return check.ok ? null : (check.reason ?? 'That change is not allowed.');
    },
    revision: (document) => deckRevision(yDocToDeck(document)),
    guardsEditors: true,
    // The live state holds speaker notes and suggestions; a viewer reads the cleaned deck over REST.
    commentersOnly: true,
  },
  ops: {
    schema: DeckOp as unknown as ZodType<DeckOp>,
    maxBatch: MAX_OPS_PER_BATCH,
    validate: (raw) => parseOps(raw).errors.map(deckOpsError),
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
        errors: result.errors.map(deckOpsError),
        revision: result.revision,
        created: result.created,
        suggestionIds: result.suggestion_id ? [result.suggestion_id] : [],
        summary: result.ok ? result.summary.join('; ') : 'Nothing was changed.',
        extra: { summary: result.summary, warnings: result.warnings.map((w) => w.message), slides: result.slides },
      };
    },
  },
  guide: () => DECK_GUIDE,
};
