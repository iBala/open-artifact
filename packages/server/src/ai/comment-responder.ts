/**
 * Answers @AI in comment threads.
 *
 * Runs after the request that asked has returned, so a comment is never slow
 * to post. The thread is marked 'asked' at once (the page shows that the AI is
 * thinking), then gets the AI's reply and, when the comment asked for a change,
 * suggestions on the doc linked to the thread.
 */

import { applyOps, docToMarkdown, type DocOp } from '@open-artifact/doc';
import type { CommentService, ThreadView } from '../comments/service.js';
import type { Realtime } from '../realtime/server.js';
import type { Logger } from '../logging.js';
import { ApiError } from '../errors.js';
import type { AiService } from './service.js';
import { COMMENT_SYSTEM, commentPrompt, parseCommentAnswer } from './prompts.js';

const AI_MENTION = /(^|[\s(])@ai\b/i;
const AGENT_MENTION = /(^|[\s(])@agent\b/i;

export function mentionsAi(body: string): boolean {
  return AI_MENTION.test(body);
}

export function mentionsAgent(body: string): boolean {
  return AGENT_MENTION.test(body);
}

export const AI_AUTHOR = { id: 'ai', kind: 'ai' as const, name: 'AI' };

export class CommentResponder {
  private readonly pending = new Set<Promise<void>>();
  /** Threads with an answer on its way, so asking twice does not answer twice. */
  private readonly inFlight = new Set<string>();

  constructor(
    private readonly deps: {
      ai: AiService;
      comments: CommentService;
      realtime: Realtime;
      logger: Logger;
      /** The artifact's type. The AI answers on docs only. */
      artifactType?: (artifactId: string) => string;
      /** True when the doc's page is locked; the AI then answers without suggesting. */
      isLocked?: (artifactId: string) => boolean;
    },
  ) {}

  /**
   * Marks the thread as asked and answers it in the background. Returns false,
   * and does nothing, when the thread is not on a doc or is already being answered.
   */
  ask(threadId: string, askedBy: string): boolean {
    if (this.inFlight.has(threadId)) return false;
    const artifactId = this.deps.comments.artifactIdFor(threadId);
    // The AI reads the live doc. Any other kind of artifact has none, and
    // reading one as a doc would store a stray doc state for it.
    if (this.deps.artifactType && this.deps.artifactType(artifactId) !== 'doc') return false;
    this.inFlight.add(threadId);
    this.deps.comments.setAiState(threadId, 'asked');
    const job = this.answer(threadId, askedBy).finally(() => {
      this.inFlight.delete(threadId);
      this.pending.delete(job);
    });
    this.pending.add(job);
    return true;
  }

  /** Resolves once every answer in flight has landed. For tests and shutdown. */
  async idle(): Promise<void> {
    while (this.pending.size > 0) await Promise.all([...this.pending]);
  }

  private async answer(threadId: string, askedBy: string): Promise<void> {
    const { ai, comments, realtime, logger } = this.deps;
    let thread: ThreadView;
    try {
      thread = comments.threadView(threadId);
    } catch {
      return; // Deleted in the meantime.
    }

    try {
      const doc = realtime.readDoc(thread.artifactId);
      const prompt = commentPrompt({
        docMarkdown: docToMarkdown(doc, { withIds: true }),
        anchor:
          thread.anchor.kind === 'block' && !thread.anchorLost
            ? { blockId: thread.anchor.blockId, snippet: thread.anchor.snippet }
            : null,
        thread: thread.comments
          .filter((comment) => !comment.deleted)
          .map((comment) => ({
            name:
              comment.authorKind === 'ai'
                ? 'AI'
                : (comment.author?.displayName ?? comment.author?.email ?? 'Someone'),
            body: comment.body,
          })),
      });

      const result = await ai.complete({
        userId: askedBy,
        artifactId: thread.artifactId,
        feature: 'comment',
        system: COMMENT_SYSTEM,
        prompt,
        maxTokens: 2048,
      });
      const answer = parseCommentAnswer(result.text);
      let reply = answer.reply || 'I have nothing to add.';

      if (answer.ops.length > 0 && this.deps.isLocked?.(thread.artifactId)) {
        reply += `\n\nThe page is locked, so I did not suggest the change in the doc.`;
      } else if (answer.ops.length > 0) {
        const placed = await this.suggest(thread.artifactId, threadId, answer.ops as DocOp[]);
        if (placed) reply += `\n\nI suggested the change in the doc. Accept or reject it there.`;
        else reply += `\n\nI could not place the change in the doc, so nothing was suggested.`;
      }

      comments.postAs(threadId, { kind: 'ai' }, reply.slice(0, 9000));
      comments.setAiState(threadId, 'answered');
    } catch (error) {
      logger.error('ai.comment_failed', { threadId, error: String(error) });
      const message =
        error instanceof ApiError ? error.message : 'I could not answer just now. Ask again in a moment.';
      try {
        comments.postAs(threadId, { kind: 'ai' }, message);
        comments.setAiState(threadId, 'none');
      } catch {
        // The thread went away.
      }
    }
  }

  private async suggest(artifactId: string, threadId: string, ops: DocOp[]): Promise<boolean> {
    try {
      const outcome = await this.deps.realtime.transact(artifactId, (document) =>
        applyOps(document, ops, { mode: 'suggest', author: AI_AUTHOR, threadId }),
      );
      if (!outcome.ok) {
        this.deps.logger.info('ai.ops_refused', { artifactId, errors: outcome.errors });
      }
      return outcome.ok;
    } catch (error) {
      this.deps.logger.error('ai.ops_failed', { artifactId, error: String(error) });
      return false;
    }
  }
}
