/**
 * Every MCP tool's input, defined once in Zod (DASHBOARDS_PRD.md F3). The
 * inputSchema each tool lists is generated from these (see kit.ts), and a
 * REST twin validates with the same schema.
 */

import { z } from 'zod';
import { docOpSchema } from '@open-artifact/doc';

const format = z.enum(['markdown', 'html']);
const artifactId = z.string();
const folderId = z.string().describe('One of your folders, from list_folders.');
const fields = z.record(z.string(), z.string());

export const MCP_INPUTS = {
  publish_artifact: z.object({
    content: z.string().describe('The document text. Markdown or HTML, never base64.'),
    format: format.describe('Stated, never inferred.'),
    title: z.string().optional().describe('Optional. Derived from the content when left out.'),
  }),
  update_artifact: z.object({
    artifact_id: artifactId,
    content: z.string(),
    base_version: z.number().int().describe('The version you based this edit on.'),
    format: format.optional(),
    title: z.string().optional(),
  }),
  get_artifact: z.object({
    artifact_id: artifactId,
    include_content: z.boolean().optional().describe('Defaults to true.'),
  }),
  list_artifacts: z.object({
    limit: z.number().int().optional().describe('How many to return. Defaults to 50, at most 200.'),
  }),
  share_artifact: z.object({
    artifact_id: artifactId,
    email: z.string().describe('One person, one address. Not a domain.'),
    expires_in: z
      .string()
      .optional()
      .describe(
        'Optional. How long the link should last, in hours or days: "12h", "30d". Can only bring the deadline in, never push it out, and cannot be "forever".',
      ),
  }),
  list_comments: z.object({
    artifact_id: z.string().optional().describe('Leave out to list the threads that asked for your agent, on any doc.'),
    status: z.enum(['open', 'resolved']).optional(),
    since: z
      .string()
      .optional()
      .describe(
        'Only threads with activity after this UTC timestamp, for example 2026-07-22T09:41:07.000Z. A reply on an old thread still counts as activity.',
      ),
    limit: z.number().int().optional().describe('How many threads to return, newest first. Defaults to 50, at most 200.'),
  }),
  reply_to_comment: z.object({ thread_id: z.string(), body: z.string() }),
  resolve_comment_thread: z.object({ thread_id: z.string() }),
  doc_guide: z.object({}),
  create_doc: z.object({
    markdown: z.string().optional().describe('The doc, in extended Markdown. Start with a # title.'),
    template_id: z.string().optional().describe('Start from this template instead of markdown.'),
    fields: fields.optional().describe("Values for the template's fields, by key."),
    folder_id: folderId.optional(),
  }),
  read_doc: z.object({
    doc: z.string().describe('The doc id, or its link.'),
    format: z.enum(['markdown', 'json']).optional().describe('Defaults to markdown.'),
    section: z.string().optional().describe("A heading's text: only that heading and what sits under it."),
    offset: z.number().int().optional().describe('The first block to return, counted from 0.'),
    limit: z.number().int().optional().describe('How many blocks. Defaults to 200.'),
    suggestions: z
      .enum(['hide', 'show_accepted'])
      .optional()
      .describe('Pending suggestions: hide them (default) or read as if all were accepted.'),
  }),
  edit_doc: z.object({
    doc: z.string().describe('The doc id, or its link.'),
    ops: z.array(docOpSchema).describe('The ops, in order.'),
    mode: z.enum(['suggest', 'direct']).optional().describe('Defaults to suggest.'),
    if_revision: z.string().optional().describe('Refuse the batch if the doc changed since this revision.'),
    thread_id: z.string().optional().describe('The comment thread these changes answer.'),
    idempotency_key: z
      .string()
      .optional()
      .describe('Optional. Send the same key again and the batch is not applied twice; you get the first answer.'),
    dry_run: z.boolean().optional().describe('Optional. Check the batch and report what it would do, changing nothing.'),
  }),
  list_templates: z.object({
    category: z.string().optional(),
    query: z.string().optional().describe('Words to look for in the title or description.'),
  }),
  create_from_template: z.object({
    template_id: z.string(),
    fields: fields.optional(),
    folder_id: folderId.optional(),
  }),
  list_folders: z.object({}),
  file_artifact: z.object({
    artifact_id: z.string().describe('The artifact id, or its link.'),
    folder_id: z.string().nullable().optional().describe('A folder from list_folders, or null to unfile.'),
    teamspace_id: z
      .string()
      .nullable()
      .optional()
      .describe('Optional Teamspace id from list_folders to place the artifact in a shared Teamspace (or null to move out).'),
  }),
  create_teamspace_folder: z.object({
    teamspace_id: z.string().describe('A Teamspace id from list_folders.'),
    name: z.string().min(1).max(100).describe('Name of the subfolder to create (e.g. "Specs" or "Designs").'),
    parent_id: z
      .string()
      .nullable()
      .optional()
      .describe('Optional parent subfolder id inside the same Teamspace, or null for the Teamspace root.'),
  }),
  create_teamspace: z.object({
    name: z.string().min(1).max(100).describe('Name of the new Teamspace (e.g. a project or team name).'),
    description: z.string().max(500).optional().describe('Optional short description of the Teamspace.'),
    auto_join_domain: z
      .string()
      .nullable()
      .optional()
      .describe('Optional verified organization email domain (e.g. "appliedai.club") whose users auto-join.'),
    default_role: z
      .enum(['viewer', 'commenter', 'editor'])
      .optional()
      .describe('Default role for auto-join domain members. Defaults to "editor".'),
    allow_public: z
      .boolean()
      .optional()
      .describe('Whether artifacts in this Teamspace may have public links. Defaults to true.'),
  }),
  share_folder: z.object({
    folder_id: folderId,
    email: z.string().describe('One person, one address. Not a domain.'),
    role: z
      .enum(['viewer', 'commenter', 'editor'])
      .optional()
      .describe('What they can do on artifacts in the folder. Defaults to commenter.'),
    expires_in: z
      .string()
      .optional()
      .describe(
        'Optional. How long the folder share should last, in hours or days: "12h", "30d". Can only bring the deadline in, never push it out, and cannot be "forever".',
      ),
  }),
} as const;

export type McpToolName = keyof typeof MCP_INPUTS;
