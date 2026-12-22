/**
 * The deck composer: compose_deck, "Ask AI" in the editor, and "@AI" in
 * comment threads on a deck. Both run on the server's AI (its key, limits and
 * ai_usage) and both end in the same thing every other way in sends: a batch
 * of ops, checked by planOps. A batch it refuses goes back to the model once,
 * with the exact errors.
 */

import { emptyDeck, planOps, readDeck, type ApplyResult, type Deck, type OpError, type Problem } from '@open-artifact/deck';
import type { AppContext } from '../http/app.js';
import { isAgentCaller, requireScope, sessionCaller, type Caller } from '../auth/caller.js';
import { ApiError } from '../errors.js';
import type { ThreadView } from '../comments/service.js';
import { AI_AUTHOR } from '../ai/comment-responder.js';
import type { AiFeature } from '../ai/service.js';
import { parseProposal, retryPrompt, type ProposedOps } from '../ai/dashboard-prompts.js';
import { DECK_AI_FORBIDDEN_OPS, DECK_COMPOSE_TOOL, deckCommentPrompt, deckCommentSystem, deckComposePrompt, deckComposeSystem } from '../ai/deck-prompts.js';
import { DECK_FALLBACK_TITLE, deckOpsError } from '../types/deck-driver.js';
import type { DeckInput } from './inputs.js';
import type { DeckAccess, DeckService } from './service.js';

const COMPOSE_MAX_TOKENS = 16_000;
const COMMENT_MAX_TOKENS = 4_000;
const COMPOSE_TIMEOUT_MS = 180_000;

interface Ask {
  userId: string;
  artifactId: string | null;
  feature: AiFeature;
  system: string;
  prompt: string;
}
interface Composed {
  ops: unknown[];
  plan: ApplyResult;
  proposal: ProposedOps;
  attempts: number;
}

export class DeckComposer {
  constructor(
    private readonly context: AppContext,
    private readonly decks: DeckService,
  ) {}

  async compose(caller: Caller, input: DeckInput<'compose_deck'>) {
    if (!caller.user) throw new ApiError('unauthenticated', 'You need to be signed in to do this.');
    return input.deck === undefined ? this.composeNew(caller, input) : this.composeExisting(caller, input, input.deck);
  }

  private async composeNew(caller: Caller, input: DeckInput<'compose_deck'>) {
    requireScope(caller, 'artifacts:write');
    if (input.slides) throw new ApiError('validation_failed', 'slides names slides of an existing deck; pass deck too.');
    const start = emptyDeck(input.title ?? DECK_FALLBACK_TITLE);
    const composed = await this.run(
      { userId: caller.user!.id, artifactId: null, feature: 'compose', system: deckComposeSystem(), prompt: deckComposePrompt({ intent: input.intent, deck: null, ...(input.title ? { title: input.title } : {}) }) },
      start,
    );
    const title = input.title ?? composed.proposal.title ?? (composed.plan.deck.title || DECK_FALLBACK_TITLE);
    const deck: Deck = { ...composed.plan.deck, title };
    if (!input.apply) return { dry_run: true as const, deck: null, title, mode: 'direct' as const, ...previewOf(composed), preview: deck };
    const artifact = this.decks.store(caller, deck, input.folder_id);
    return { dry_run: false as const, deck: artifact.id, url: this.decks.url(artifact), title: artifact.title, mode: 'direct' as const, ...previewOf(composed) };
  }

  private async composeExisting(caller: Caller, input: DeckInput<'compose_deck'>, reference: string) {
    const { artifact, access } = this.decks.resolve(caller, reference);
    requireScope(caller, 'artifacts:write');
    if (access === 'view') throw new ApiError('forbidden', 'You can view this deck but not change it. Ask its owner for comment or edit access.');
    if (input.folder_id !== undefined) throw new ApiError('validation_failed', 'folder_id is for a new deck; this one already exists.');
    const deck = await this.decks.live(artifact.id);
    for (const id of input.slides ?? []) if (!deck.slides.some((slide) => slide.id === id)) throw new ApiError('validation_failed', `No slide ${id} in this deck.`);
    const mode = this.modeFor(caller, artifact.id, access, deck);
    const composed = await this.run(
      { userId: caller.user!.id, artifactId: artifact.id, feature: 'compose', system: deckComposeSystem(), prompt: deckComposePrompt({ intent: input.intent, deck: outlineFor(deck, input.slides), ...(input.slides ? { only: input.slides } : {}) }) },
      deck,
      input.slides,
    );
    if (!input.apply) return { dry_run: true as const, deck: artifact.id, url: this.decks.url(artifact), title: composed.plan.deck.title, mode, ...previewOf(composed) };
    const applied = await this.decks.edit(caller, { deck: artifact.id, ops: composed.ops, mode }, { author: AI_AUTHOR });
    return { ...previewOf(composed), ...applied, deck: artifact.id, title: composed.plan.deck.title };
  }

  /** Straight in only on an empty deck, or where the owner lets AI edit directly; otherwise a suggestion. */
  private modeFor(caller: Caller, artifactId: string, access: DeckAccess, deck: Deck): 'direct' | 'suggest' {
    if (access !== 'edit' && access !== 'owner') return 'suggest';
    if (this.context.kernel.agentsMayEditDirectly(artifactId)) return 'direct';
    return deck.slides.length === 0 && !isAgentCaller(caller) ? 'direct' : 'suggest';
  }

  /** Answers a thread: the reply to post, after placing any change it asked for as a suggestion on the thread. */
  async answerThread(thread: ThreadView, askedBy: string): Promise<string> {
    const asker = this.context.auth.findUserById(askedBy);
    if (!asker) throw new ApiError('not_found', 'The person who asked is gone.');
    const caller = sessionCaller(asker);
    const deck = await this.decks.live(thread.artifactId);
    const anchor = thread.anchorLost ? null : thread.anchor.kind === 'slide' ? thread.anchor : null;
    // An object may have moved since the comment was made.
    const slide = anchor && deck.slides.find((s) => (anchor.elementId ? s.elements.some((el) => el.id === anchor.elementId) : s.id === anchor.slideId));
    const ask: Ask = {
      userId: askedBy,
      artifactId: thread.artifactId,
      feature: 'comment',
      system: deckCommentSystem(),
      prompt: deckCommentPrompt({
        deck: outlineFor(deck, slide ? [slide.id] : undefined),
        about: slide ? `${anchor!.elementId ? `${anchor!.elementId} on ` : ''}slide ${slide.id}` : 'the deck as a whole',
        thread: thread.comments
          .filter((comment) => !comment.deleted)
          .map((comment) => ({ name: comment.authorKind === 'ai' ? 'AI' : (comment.author?.displayName ?? comment.author?.email ?? 'Someone'), body: comment.body })),
      }),
    };
    const first = await this.ask(ask);
    const reply = first.reply || 'I have nothing to add.';
    if (!first.ops?.length) return reply;
    try {
      const composed = await this.settle(ask, deck, first);
      await this.context.kernel.applyBatch(thread.artifactId, caller, composed.ops, { mode: 'suggest', thread_id: thread.id, author: AI_AUTHOR });
      return `${composed.proposal.reply || reply}\n\nI suggested the change on the deck. Accept or reject it there.`;
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
      this.context.logger.info('ai.deck_ops_refused', { artifactId: thread.artifactId, code: error.code, errors: error.details?.errors });
      return `${reply}\n\nI could not place the change on the deck, so nothing was changed.`;
    }
  }

  // --- the model, the check and the one retry ---------------------------------

  private async run(ask: Ask, deck: Deck, only?: string[]): Promise<Composed> {
    return this.settle(ask, deck, await this.ask(ask), only);
  }

  private async settle(ask: Ask, deck: Deck, first: ProposedOps, only?: string[]): Promise<Composed> {
    let proposal = first;
    for (let attempts = 1; ; attempts += 1) {
      const { errors, plan } = check(deck, proposal, only);
      if (plan) return { ops: proposal.ops!, plan, proposal, attempts };
      if (attempts === 2) {
        throw new ApiError('validation_failed', `The AI's change did not fit the deck twice, so nothing was changed. ${errors.map((e) => e.message).join(' ')}`, { errors: errors.map(deckOpsError), ops: proposal.ops ?? [] });
      }
      proposal = await this.ask({ ...ask, prompt: retryPrompt(ask.prompt, proposal.ops ?? [], errors.map((e) => e.message)) });
    }
  }

  private async ask(ask: Ask): Promise<ProposedOps> {
    const compose = ask.feature === 'compose';
    return parseProposal(
      await this.context.ai.complete({
        ...ask,
        maxTokens: compose ? COMPOSE_MAX_TOKENS : COMMENT_MAX_TOKENS,
        tool: DECK_COMPOSE_TOOL,
        cacheSystem: true,
        ...(compose ? { timeoutMs: COMPOSE_TIMEOUT_MS } : {}),
      }),
    );
  }
}

function check(deck: Deck, proposal: ProposedOps, only?: string[]): { errors: OpError[]; plan: ApplyResult | null } {
  const refuse = (errors: OpError[]) => ({ errors, plan: null });
  if (!proposal.ops?.length) return refuse([{ index: -1, rule: 'no_ops', message: 'The answer held no operations. Call propose_deck_ops with {"ops": [...]}.' }]);
  const forbidden = proposal.ops.flatMap((op, index): OpError[] => {
    const name = (op as { op?: unknown } | null)?.op;
    return typeof name === 'string' && DECK_AI_FORBIDDEN_OPS.has(name) ? [{ index, op: name, rule: 'not_allowed_for_ai', message: `ops[${index}] (${name}): deciding on suggestions is for people.` }] : [];
  });
  if (forbidden.length) return refuse(forbidden);
  const plan = planOps(deck, proposal.ops, { mode: 'direct', author: AI_AUTHOR, dry_run: true });
  if (!plan.ok) return refuse(plan.errors);
  if (only) {
    const outside = deck.slides.filter((slide) => {
      if (only.includes(slide.id)) return false;
      const after = plan.deck.slides.find((s) => s.id === slide.id);
      return JSON.stringify(after) !== JSON.stringify(slide);
    });
    if (outside.length) return refuse([{ index: -1, rule: 'outside_selection', message: `Change only ${only.join(', ')}; this batch also changed ${outside.map((s) => s.id).join(', ')}.` }]);
  }
  return { errors: [], plan };
}

function previewOf(composed: Composed) {
  return {
    ops: composed.ops,
    summary: composed.plan.summary,
    ...(composed.proposal.summary ? { explanation: composed.proposal.summary } : {}),
    warnings: composed.plan.warnings.map((w: Problem) => w.message),
    attempts: composed.attempts,
  };
}

/** The deck as the model reads it: in full, or with only some slides in full when it is long or the ask is narrow. */
function outlineFor(deck: Deck, focus?: string[]) {
  const full = readDeck(deck);
  if (!focus && deck.slides.length <= 40) return { ...full, suggestions: undefined };
  const outline = readDeck(deck, { detail: 'outline' });
  return { ...outline, suggestions: undefined, problems: undefined, slides: outline.slides.map((slide, i) => (focus?.includes(slide.id) ? full.slides[i] : slide)) };
}
