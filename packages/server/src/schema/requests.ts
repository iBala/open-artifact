/**
 * REST request bodies defined in Zod, for routes on the foundation. Each route
 * validates with its schema and the OpenAPI document describes it from the
 * same schema (openapi.ts).
 */

import { z } from 'zod';
import { docOpsSchema } from '@open-artifact/doc';

/**
 * The body of POST /api/artifacts/:id/ops, as the route reads it. The ops are
 * checked op by op by the kernel against the doc's op schema, so an agent is
 * told what is wrong with each one rather than that the body failed. Both the
 * camelCase names the route always took and the snake_case names of the MCP
 * tools are accepted.
 */
export const DOC_OPS_REQUEST = z.object({
  ops: z.array(z.unknown()).describe('The ops, in order. The batch lands whole or not at all.'),
  mode: z.enum(['suggest', 'direct']).optional().describe('Defaults to suggest.'),
  ifRevision: z.string().optional().describe('Refuse the batch if the doc changed since this revision.'),
  base_revision: z.string().optional().describe('The same as ifRevision.'),
  threadId: z.string().optional().describe('The comment thread these changes answer.'),
  thread_id: z.string().optional().describe('The same as threadId.'),
  idempotency_key: z
    .string()
    .min(1)
    .max(200)
    .optional()
    .describe('Send the same key again and the batch is not applied twice; the first answer comes back.'),
  dry_run: z.boolean().optional().describe('Check the batch and report what it would do, changing nothing.'),
});

/** The same body as documented: with each op's shape spelled out. */
export const DOC_OPS_REQUEST_DOCUMENTED = DOC_OPS_REQUEST.extend({ ops: docOpsSchema });
