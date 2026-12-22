/**
 * The MCP tools for decks. Each one is the twin of a REST endpoint under
 * /api/v1/decks: the same input (one Zod schema, decks/inputs.ts), the same
 * service call, the same errors.
 */

import type { ZodType } from 'zod';
import { ApiError } from '../errors.js';
import type { AppContext } from '../http/app.js';
import { parseInput, jsonSchemaOf } from '../schema/zod.js';
import { DECK_INPUTS, DECK_INPUTS_DOCUMENTED, type DeckToolName } from '../decks/inputs.js';
import { deckComposerOf, decksOf } from '../decks/index.js';
import type { DeckService } from '../decks/service.js';
import type { Caller } from '../auth/caller.js';
import type { OpsError } from '../types/driver.js';
import { callerOfTool, checkLimit, errorResult, textResult, type McpTool, type McpToolAnnotations } from './kit.js';

interface ToolSpec<K extends DeckToolName> {
  name: K;
  annotations: McpToolAnnotations;
  description: string;
  /** Counts against the person's publish budget, like any other write. */
  limited?: boolean;
  run(decks: DeckService, caller: Caller, input: ReturnType<(typeof DECK_INPUTS)[K]['parse']>, app: AppContext): unknown;
}

function tool<K extends DeckToolName>(spec: ToolSpec<K>): McpTool {
  return {
    name: spec.name,
    annotations: spec.annotations,
    description: spec.description,
    inputSchema: jsonSchemaOf(DECK_INPUTS_DOCUMENTED[spec.name]),
    async run(args, ctx) {
      const input = parseInput(DECK_INPUTS[spec.name] as ZodType, args, 'The input') as ReturnType<(typeof DECK_INPUTS)[K]['parse']>;
      if (spec.limited) {
        const limited = checkLimit(ctx, 'publish', ctx.config.limits.publishesPerHour);
        if (limited) return limited;
      }
      if (!ctx.app) throw new ApiError('internal_error', 'Decks are not available on this connection.');
      try {
        const result = await spec.run(decksOf(ctx.app), callerOfTool(ctx), input, ctx.app);
        return textResult(typeof result === 'string' ? result : JSON.stringify(result));
      } catch (error) {
        const errors = error instanceof ApiError ? (error.details?.errors as OpsError[] | undefined) : undefined;
        // A refused batch: every op's problem, so the agent can fix them all at once.
        if (errors) return errorResult(JSON.stringify({ error: { code: (error as ApiError).code, message: 'Nothing was changed: the batch lands whole or not at all.', errors } }));
        throw error;
      }
    },
  };
}

const READ = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const ADD = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false };
const CHANGE = { ...ADD, destructiveHint: true };

export const DECK_TOOLS: readonly McpTool[] = [
  tool({
    name: 'deck_guide',
    annotations: { title: 'Read the guide to making decks', ...READ },
    description: 'Read how to make Open Artifact decks (slides): the layouts and their slots, elements, themes, operations and what makes a slide work. Call it once per session before creating or editing a deck.',
    run: (decks) => decks.guide().text,
  }),
  tool({
    name: 'create_deck',
    annotations: { title: 'Create a deck', ...ADD },
    description:
      'Create a slide deck, private to the user until they share it, from slides (a layout and what fills its slots; see deck_guide), a Markdown outline or a template. ' +
      'Returns its link, the slide ids and warnings about text that does not fit or is hard to read.',
    limited: true,
    run: (decks, caller, input) => decks.create(caller, input),
  }),
  tool({
    name: 'read_deck',
    annotations: { title: 'Read a deck', ...READ },
    description: 'Read a deck you can open: every slide and element with its id, the theme, speaker notes, waiting suggestions, layout problems, and the revision to pass as base_revision.',
    run: (decks, caller, input) => decks.read(caller, input),
  }),
  tool({
    name: 'edit_deck',
    annotations: { title: 'Edit a deck', ...CHANGE },
    description:
      'Change a deck with a batch of operations (slides, text, elements, charts, theme, notes; see deck_guide). The batch lands whole or not at all. ' +
      'mode "suggest" (default) holds it for a person to accept; "direct" applies it where you may. Returns warnings to fix.',
    limited: true,
    run: (decks, caller, input) => decks.edit(caller, input),
  }),
  tool({
    name: 'add_deck_image',
    annotations: { title: 'Add a picture to a deck', ...ADD },
    description:
      'Upload a small picture (base64) to a deck. Returns the src to use in an image element with edit_deck. For a larger file, POST its raw bytes to /api/v1/decks/{id}/images.',
    limited: true,
    run: (decks, caller, input) => {
      const text = input.data.replace(/^data:[\w/+.-]+;base64,/, '').replace(/\s+/g, '');
      if (!/^[A-Za-z0-9+/]+={0,2}$/.test(text)) throw new ApiError('validation_failed', 'data must be the picture as base64.');
      return decks.addImage(caller, input.deck, new Uint8Array(Buffer.from(text, 'base64')), input.filename ?? null);
    },
  }),
  tool({
    name: 'list_deck_templates',
    annotations: { title: 'List deck templates', ...READ },
    description: 'The decks you can start from with create_deck: the gallery, then the user’s own.',
    run: (decks, caller) => ({ templates: decks.listTemplates(caller).templates.map(({ preview: _preview, ...template }) => template) }),
  }),
  tool({
    name: 'list_deck_versions',
    annotations: { title: "List a deck's versions", ...READ },
    description: "A deck's version history, newest first, with labels and who made each.",
    run: (decks, caller, input) => decks.listVersions(caller, input),
  }),
  tool({
    name: 'restore_deck_version',
    annotations: { title: 'Restore a deck version', ...CHANGE },
    description: 'Put an earlier version back, for everybody, as a new version.',
    limited: true,
    run: (decks, caller, input) => decks.restore(caller, input),
  }),
  tool({
    name: 'label_deck_version',
    annotations: { title: 'Name a deck version', ...ADD, idempotentHint: true },
    description: 'Give a version a name (the current state if version is left out).',
    run: (decks, caller, input) => decks.label(caller, input),
  }),
  tool({
    name: 'duplicate_deck',
    annotations: { title: 'Duplicate a deck', ...ADD },
    description: 'Copy a deck, pictures included, into a new one of the user’s own (private until they share it).',
    limited: true,
    run: (decks, caller, input) => decks.duplicate(caller, input),
  }),
  tool({
    name: 'delete_deck',
    annotations: { title: 'Delete a deck', ...CHANGE, idempotentHint: true },
    description: 'Delete a deck the user owns, permanently. Needs a credential with the delete scope; this connection may not have it, in which case it can be deleted in the browser.',
    run: (decks, caller, input) => decks.delete(caller, input),
  }),
  tool({
    name: 'compose_deck',
    annotations: { title: 'Write a deck with the AI', ...CHANGE },
    description:
      "Optional: let the server's AI write the slides or the change from an intent in plain words. A preview unless apply is true; applied to an existing deck it usually arrives as a suggestion. " +
      "Uses the instance's AI quota. You can always write the slides yourself with create_deck or edit_deck instead.",
    limited: true,
    run: (_decks, caller, input, app) => deckComposerOf(app).compose(caller, input),
  }),
];
