/**
 * The doc ops, defined once in Zod.
 *
 * The MCP tool's inputSchema, the REST route's validation and the OpenAPI
 * document are all generated from these, so the ways in cannot drift apart.
 * The DocOp type in ops.ts is what these schemas accept.
 */

import { z } from 'zod';

const blockId = z.string().describe('A block id from read_doc, such as "k3f9x2ab".');
const markdown = z.string().describe('One or more whole blocks, in extended Markdown (see doc_guide).');

export const insertOpSchema = z
  .object({
    op: z.literal('insert'),
    after: blockId.nullable().optional().describe('Insert after this block; null for the top.'),
    before: blockId.optional().describe('Insert before this block instead.'),
    markdown,
  })
  .describe('New blocks, after a block (null: at the top) or before one.');

export const replaceOpSchema = z
  .object({ op: z.literal('replace'), id: blockId, markdown })
  .describe('Replace one block with blocks written in extended Markdown.');

export const updateOpSchema = z
  .object({
    op: z.literal('update'),
    id: blockId,
    attrs: z.record(z.string(), z.unknown()).describe('Attributes to set, such as { "level": 2 }.'),
  })
  .describe("Change a block's attributes, such as a heading level or a callout colour.");

export const setTextOpSchema = z
  .object({
    op: z.literal('setText'),
    id: blockId,
    find: z.string().optional().describe('Exact text to replace (first match). Leave out to replace all of it.'),
    text: z.string(),
  })
  .describe('Replace text inside a block.');

export const moveOpSchema = z
  .object({ op: z.literal('move'), id: blockId, after: blockId.nullable().describe('null moves it to the top.') })
  .describe('Move a block after another.');

export const deleteOpSchema = z.object({ op: z.literal('delete'), id: blockId }).describe('Delete a block.');

/** One doc op. */
export const docOpSchema = z.discriminatedUnion('op', [
  insertOpSchema,
  replaceOpSchema,
  updateOpSchema,
  setTextOpSchema,
  moveOpSchema,
  deleteOpSchema,
]);

export type DocOpInput = z.infer<typeof docOpSchema>;

/** A batch, as edit_doc and POST /api/artifacts/:id/ops take it. */
export const docOpsSchema = z.array(docOpSchema).describe('The ops, in order. The batch lands whole or not at all.');
