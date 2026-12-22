/**
 * Every deck tool's input, defined once in Zod. The MCP tool's inputSchema,
 * the REST twin's validation and the OpenAPI request body all come from these.
 *
 * Slides and ops are checked one by one by the deck package, whose errors say
 * what to fix, so requests are validated loosely here and documented in full.
 */

import { z } from 'zod';
import { OPS_DOCUMENTED, SLIDE_INPUT, Theme } from '@open-artifact/deck';

const deck = z.string().min(1).describe('The deck id, or its link.');
const folderId = z.string().describe('One of your folders, from list_folders.');
const title = z.string().trim().min(1).max(300);
const ops = z.array(z.unknown()).describe('Operations, in order (see deck_guide). The batch lands whole or not at all.');
const slides = z.array(z.record(z.string(), z.unknown())).max(300).describe('The slides, in order: a layout and what fills its slots (see deck_guide).');

export const DECK_INPUTS = {
  deck_guide: z.object({}),
  create_deck: z.object({
    title: title.optional().describe('Left out: taken from the Markdown or the template.'),
    slides: slides.optional(),
    markdown: z.string().max(1_000_000).optional().describe('Instead of slides: an outline. "#" titles the deck, each "##" starts a slide.'),
    template: z.string().optional().describe('Instead of slides: a template id from list_deck_templates.'),
    theme: z.record(z.string(), z.unknown()).optional().describe('Such as {"preset": "harbor"}.'),
    folder_id: folderId.optional(),
  }),
  read_deck: z.object({
    deck,
    detail: z.enum(['outline', 'full']).optional().describe('"outline" lists slide titles and ids. Default "full".'),
    slides: z.array(z.string()).max(300).optional().describe('Only these slides, by id.'),
  }),
  edit_deck: z.object({
    deck,
    ops,
    mode: z.enum(['suggest', 'direct']).optional().describe('"suggest" (default) holds the batch for a person to accept; "direct" applies it where you may.'),
    base_revision: z.string().optional().describe('Refuse the batch if the deck changed since this revision (from read_deck or the last change).'),
    idempotency_key: z.string().min(1).max(200).optional().describe('Send the same key again and the batch is not applied twice.'),
    dry_run: z.boolean().optional().describe('Check the batch and return its warnings, changing nothing.'),
    thread_id: z.string().optional().describe('The comment thread these changes answer.'),
  }),
  add_deck_image: z.object({
    deck,
    data: z.string().min(1).describe('The image as base64 (PNG, JPEG, GIF or WebP).'),
    filename: z.string().max(200).optional(),
  }),
  list_deck_templates: z.object({}),
  list_deck_versions: z.object({ deck }),
  restore_deck_version: z.object({ deck, version: z.number().int().min(1) }),
  label_deck_version: z.object({
    deck,
    version: z.number().int().min(1).optional().describe('Default: the deck as it stands now.'),
    label: z.string().trim().min(1).max(120),
  }),
  duplicate_deck: z.object({ deck, title: title.optional(), folder_id: folderId.optional() }),
  delete_deck: z.object({ deck, confirm: z.literal(true).describe('Deleting is permanent: pass true to go ahead.') }),
  compose_deck: z.object({
    deck: deck.optional().describe('An existing deck to change. Left out: a new deck.'),
    intent: z.string().trim().min(1).max(8000).describe('What the deck should say, or what to change, in plain words. Include the facts and figures to use.'),
    title: title.optional().describe('For a new deck. Left out: the AI proposes one.'),
    slides: z.array(z.string()).max(50).optional().describe('Only change these slides of an existing deck, by id.'),
    apply: z.boolean().optional().describe('Default false: a preview. true: create the deck, or place the change on it (as a suggestion unless its AI setting is direct).'),
    folder_id: folderId.optional(),
  }),
} as const;

export type DeckToolName = keyof typeof DECK_INPUTS;
export type DeckInput<K extends DeckToolName> = z.output<(typeof DECK_INPUTS)[K]>;

/** The same inputs as documented: with slides and ops spelled out. */
export const DECK_INPUTS_DOCUMENTED: Record<DeckToolName, z.ZodType> = {
  ...DECK_INPUTS,
  create_deck: DECK_INPUTS.create_deck.extend({
    slides: z.array(SLIDE_INPUT).max(300).optional().describe(slides.description!),
    theme: Theme.partial().optional().describe('Such as {"preset": "harbor"}.'),
  }),
  edit_deck: DECK_INPUTS.edit_deck.extend({ ops: z.array(OPS_DOCUMENTED).describe(ops.description!) }),
};
