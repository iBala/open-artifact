/**
 * The MCP tools for docs: the authoring guide, reading and editing by block,
 * templates and folders.
 *
 * These act with the person's own access, not just what this connection
 * published: a doc somebody shared with them is one they can read, and suggest
 * changes to if they may comment. What keeps that safe:
 *
 * - Every change is a suggestion by default, credited to the agent, for a person
 *   to accept or reject. Applying changes directly needs edit access *and* the
 *   doc's owner to have allowed agents to edit directly.
 * - Every batch is recorded as a version, so it can be undone.
 * - There is still no tool that deletes a doc, shares it, or makes it public.
 */

import * as Y from 'yjs';
import { and, asc, eq } from 'drizzle-orm';
import {
  docToMarkdown,
  revisionOf,
  yDocToDoc,
  type JSONContent,
} from '@open-artifact/doc';
import { canAccess } from '../artifacts/access.js';
import { requireScope, requireTypeGrant } from '../auth/caller.js';
import { isValidEmail } from '../auth/email-address.js';
import type { ArtifactDetail } from '../artifacts/service.js';
import { artifactYdocs, artifacts as artifactsTable, commentThreads } from '../db/schema.js';
import { ApiError, notFound } from '../errors.js';
import type { AppContext } from '../http/app.js';
import { instanceNameFrom } from '../http/routes/auth.js';
import { sharedFolderEmail } from '../mail/templates.js';
import { TemplateService } from '../templates/service.js';
import { findDriver } from '../types/registry.js';
import { nowIso } from '../time.js';
import { actorOf } from '../events/bus.js';
import { DEFAULT_SHARE_ROLE, describeRemaining, parseExpiry, type ExpirySpec, type ShareRole } from '@open-artifact/shared';
import { DOC_GUIDE } from './doc-guide.js';
import type { BatchResult } from '../types/kernel.js';
import type { OpsError } from '../types/driver.js';
import {
  checkLimit,
  errorResult,
  optionalArgInteger,
  optionalArgString,
  requireArgString,
  requireWithinContentCap,
  textResult,
  urlFor,
  type McpTool,
  type McpToolContext,
  callerOfTool,
  inputSchemaFor,
} from './kit.js';

/** How many blocks read_doc returns at once unless asked for more. */
export const DEFAULT_BLOCK_PAGE = 200;
const MAX_BLOCK_PAGE = 1000;

// ---------------------------------------------------------------------------
// Access
// ---------------------------------------------------------------------------

/** What this person may do to a doc through an agent. */
export type AgentDocAccess = 'read' | 'suggest' | 'edit';

function app(ctx: McpToolContext): AppContext {
  if (!ctx.app) throw new ApiError('internal_error', 'Docs are not available on this connection.');
  return ctx.app;
}

/** The artifact named by an id or a link to it. */
function resolveArtifact(ctx: McpToolContext, reference: string): ArtifactDetail {
  const fromLink = /\/a\/([A-Za-z0-9_-]+)/.exec(reference)?.[1];
  const artifact = fromLink ? ctx.artifacts.findBySlug(fromLink) : null;
  if (artifact) return artifact;
  try {
    return ctx.artifacts.get(reference);
  } catch {
    throw new ApiError('not_found', 'No doc you can open has that id or link.');
  }
}

/** Loads a doc this person can at least read, refusing anything else the same way. */
function requireDoc(ctx: McpToolContext, reference: string): { artifact: ArtifactDetail; access: AgentDocAccess } {
  const artifact = resolveArtifact(ctx, reference);
  const facts = ctx.sharing.accessFactsFor(artifact);
  if (!canAccess(callerOfTool(ctx), facts, 'view')) {
    throw new ApiError('not_found', 'No doc you can open has that id or link.');
  }
  if (artifact.type !== 'doc') {
    throw new ApiError(
      'unsupported_type',
      `That artifact is ${artifact.type}, not a doc. Use get_artifact and update_artifact for it.`,
    );
  }
  const access: AgentDocAccess = canAccess(callerOfTool(ctx), facts, 'edit')
    ? 'edit'
    : canAccess(callerOfTool(ctx), facts, 'comment')
      ? 'suggest'
      : 'read';
  return { artifact, access };
}

function aiEditModeOf(ctx: McpToolContext, artifactId: string): 'suggest' | 'direct' {
  const row = app(ctx)
    .database.db.select({ mode: artifactsTable.aiEditMode })
    .from(artifactsTable)
    .where(eq(artifactsTable.id, artifactId))
    .get();
  return row?.mode === 'direct' ? 'direct' : 'suggest';
}

/**
 * The doc's live state, with its block ids pinned: a doc nobody has opened yet
 * is loaded (and so given ids) and stored, so the ids read here are the ones
 * an edit will find.
 */
async function liveDoc(ctx: McpToolContext, artifactId: string): Promise<JSONContent> {
  const context = app(ctx);
  const { json, state } = await context.realtime.transact(artifactId, (document) => ({
    json: docJson(document),
    state: Buffer.from(Y.encodeStateAsUpdate(document)),
  }));
  const db = context.database.db;
  // Two first reads can race here; whichever stores first wins, and its ids
  // are the ones the live server loads.
  db.insert(artifactYdocs).values({ artifactId, state, updatedAt: nowIso() }).onConflictDoNothing().run();
  return json;
}

const docJson = (document: Y.Doc): JSONContent => yDocToDoc(document);

function requireOwnFolder(ctx: McpToolContext, folderId: string): void {
  if (!app(ctx).folders.list(ctx.user.id, callerOfTool(ctx).workspace?.id).folders.some((folder) => folder.id === folderId)) {
    throw notFound('folder');
  }
}

function describeAccess(access: AgentDocAccess, mode: 'suggest' | 'direct'): string {
  if (access === 'read') return 'read only (you cannot change this doc)';
  if (access === 'suggest') return 'suggest (your changes arrive as suggestions)';
  return mode === 'direct'
    ? 'edit (suggestions by default; mode "direct" applies changes outright)'
    : 'edit (changes arrive as suggestions; the owner has not allowed direct edits)';
}

// ---------------------------------------------------------------------------
// The tools
// ---------------------------------------------------------------------------

const docGuide: McpTool = {
  name: 'doc_guide',
  annotations: {
    title: 'Read the guide to writing docs',
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  },
  description:
    'Read the authoring guide for Open Artifact docs: every block and its extended Markdown, ' +
    'which structure suits which kind of doc, and how to edit by block id. Call it once per ' +
    'session before you create or edit a doc.',
  inputSchema: inputSchemaFor('doc_guide'),
  run() {
    return textResult(DOC_GUIDE);
  },
};

const createDoc: McpTool = {
  name: 'create_doc',
  annotations: {
    title: 'Create a doc',
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: false,
  },
  description:
    'Create a new doc, private to you until you share it, from extended Markdown or from a ' +
    'template (see list_templates), and optionally file it in one of your folders. Read doc_guide ' +
    'first so the doc uses the right blocks. Returns its link and id.',
  inputSchema: inputSchemaFor('create_doc'),
  run(args, ctx) {
    const markdown = optionalArgString(args, 'markdown');
    const templateId = optionalArgString(args, 'template_id');
    const folderId = optionalArgString(args, 'folder_id');
    if ((markdown === undefined) === (templateId === undefined)) {
      throw new ApiError('validation_failed', 'Give either markdown or template_id, not both and not neither.');
    }
    // Checked before anything is made, so a wrong folder id leaves no stray doc behind.
    if (folderId !== undefined) requireOwnFolder(ctx, folderId);
    const limited = checkLimit(ctx, 'publish', ctx.config.limits.publishesPerHour);
    if (limited) return limited;

    let created: ArtifactDetail;
    if (templateId !== undefined) {
      created = templatesOf(ctx).use(ctx.user.id, templateId, readFields(args), {
        connectionId: ctx.connection.id,
        workspaceId: callerOfTool(ctx).workspace?.id ?? null,
        actor: actorOf(callerOfTool(ctx)),
      });
    } else {
      requireWithinContentCap(markdown!);
      created = ctx.artifacts.create({
        ownerId: ctx.user.id,
        connectionId: ctx.connection.id,
        type: 'doc',
        content: markdown!,
        workspaceId: callerOfTool(ctx).workspace?.id ?? null,
        actor: actorOf(callerOfTool(ctx)),
      });
    }
    if (folderId !== undefined) app(ctx).folders.file(ctx.user.id, created.id, folderId);

    return textResult(
      `Created the doc "${created.title}".\n` +
        `Link: ${urlFor(ctx, created.slug)}\n` +
        `doc_id: ${created.id}\n` +
        (folderId ? `Filed in folder ${folderId}.\n` : '') +
        'Call read_doc for its block ids before editing it.',
    );
  },
};

const readDoc: McpTool = {
  name: 'read_doc',
  annotations: {
    title: 'Read a doc',
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  },
  description:
    'Read a doc you can open, by id or link, as extended Markdown with each block\'s id shown as ' +
    '<!-- b:id --> (or as JSON). Read before you edit: edit_doc addresses blocks by these ids. ' +
    'Long docs come in pages of blocks; pass section to read just one heading\'s part.',
  inputSchema: inputSchemaFor('read_doc'),
  async run(args, ctx) {
    const { artifact, access } = requireDoc(ctx, requireArgString(args, 'doc'));
    const format = optionalArgString(args, 'format') ?? 'markdown';
    if (format !== 'markdown' && format !== 'json') {
      throw new ApiError('validation_failed', 'format must be "markdown" or "json".');
    }
    const json = await liveDoc(ctx, artifact.id);
    const revision = revisionOf(json);
    const all = json.content ?? [];

    let blocks = all;
    let from = 0;
    const section = optionalArgString(args, 'section');
    if (section !== undefined) {
      const range = sectionRange(all, section);
      if (!range) {
        const headings = all.filter((block) => block.type === 'heading').map(textOf).filter(Boolean);
        throw new ApiError(
          'not_found',
          `No heading "${section}" in this doc.${headings.length ? ` Its headings: ${headings.slice(0, 30).join(' | ')}` : ' It has no headings.'}`,
        );
      }
      from = range[0];
      blocks = all.slice(range[0], range[1]);
    }
    const offset = Math.max(0, optionalArgInteger(args, 'offset') ?? 0);
    const limit = Math.max(1, Math.min(MAX_BLOCK_PAGE, optionalArgInteger(args, 'limit') ?? DEFAULT_BLOCK_PAGE));
    const page = blocks.slice(offset, offset + limit);
    const first = from + offset;
    const last = first + page.length - 1;

    const head = [
      `title: ${artifact.title}`,
      `doc_id: ${artifact.id}`,
      `link: ${urlFor(ctx, artifact.slug)}`,
      `revision: ${revision} (pass as if_revision to edit_doc)`,
      `your access: ${describeAccess(access, aiEditModeOf(ctx, artifact.id))}`,
      page.length === all.length
        ? `blocks: all ${all.length}`
        : `blocks: ${page.length === 0 ? 'none' : `${first}–${last}`} of ${all.length}` +
          (offset + limit < blocks.length ? ` (more: offset ${offset + limit})` : ''),
    ];
    const waiting = app(ctx).comments.waitingForAgent(artifact.id, ctx.user.id).length;
    if (waiting > 0) head.push(`waiting for you: ${waiting} comment thread(s) asked for your agent; call list_comments`);

    const body =
      format === 'json'
        ? JSON.stringify({ type: 'doc', content: page })
        : docToMarkdown(
            { type: 'doc', content: page },
            { withIds: true, suggestions: optionalArgString(args, 'suggestions') === 'show_accepted' ? 'accept' : 'reject' },
          );
    return textResult(`${head.join('\n')}\n\n${body}`);
  },
};

const editDoc: McpTool = {
  name: 'edit_doc',
  annotations: {
    title: 'Edit a doc by block',
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: false,
    openWorldHint: false,
  },
  description:
    'Change a doc with a batch of ops by block id (insert, replace, setText, update, move, delete; ' +
    'see doc_guide). The batch lands whole or not at all. Changes arrive as suggestions a person ' +
    'accepts or rejects, unless you pass mode "direct" and the owner allows it. Pass the thread_id ' +
    'of the comment you are acting on, and if_revision from read_doc.',
  inputSchema: inputSchemaFor('edit_doc'),
  async run(args, ctx) {
    const { artifact, access } = requireDoc(ctx, requireArgString(args, 'doc'));
    if (access === 'read') {
      throw new ApiError('forbidden', 'You can read this doc but not change it. Ask its owner for comment or edit access.');
    }
    const mode = optionalArgString(args, 'mode') ?? 'suggest';
    if (mode !== 'suggest' && mode !== 'direct') throw new ApiError('validation_failed', 'mode must be "suggest" or "direct".');
    if (!Array.isArray(args.ops)) throw new ApiError('validation_failed', 'ops must be a list of ops (see doc_guide).');
    const threadId = optionalArgString(args, 'thread_id');

    const limited = checkLimit(ctx, 'publish', ctx.config.limits.publishesPerHour);
    if (limited) return limited;

    let result: BatchResult;
    try {
      // One pipeline for every type's ops: access, lock, mode, shape,
      // idempotency, revision, apply, version and events (types/kernel.ts).
      result = await app(ctx).kernel.applyBatch(artifact.id, callerOfTool(ctx), args.ops, {
        mode,
        ...(threadId !== undefined ? { thread_id: threadId } : {}),
        ...(typeof args.if_revision === 'string' ? { base_revision: args.if_revision } : {}),
        ...(typeof args.idempotency_key === 'string' ? { idempotency_key: args.idempotency_key } : {}),
        ...(args.dry_run === true ? { dry_run: true } : {}),
      });
    } catch (error) {
      const errors = error instanceof ApiError ? (error.details?.errors as OpsError[] | undefined) : undefined;
      if (errors) return errorResult(describeErrors(errors));
      throw error;
    }

    if (!result.dryRun && mode === 'suggest' && result.suggestionIds.length > 0) {
      ctx.notifications.notifyOwnerActivity({
        artifact,
        author: ctx.user,
        threadId: threadId ?? null,
        commentId: null,
        kind: 'suggestion',
      });
    }

    const what = result.dryRun
      ? `Dry run: the batch is valid and would make ${result.applied} change(s). Nothing was changed.`
      : mode === 'suggest'
        ? `Proposed ${result.applied} change(s) as suggestions for a person to accept (${result.suggestionIds.length} suggestion(s)).`
        : `Applied ${result.applied} change(s) directly.`;
    return textResult(
      `${what}\nrevision: ${result.revision}\nLink: ${urlFor(ctx, artifact.slug)}` +
        (threadId && !result.dryRun ? '\nNow reply_to_comment on the thread to say what you changed.' : ''),
    );
  },
};

const listTemplates: McpTool = {
  name: 'list_templates',
  annotations: {
    title: 'Browse doc templates',
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  },
  description:
    'List the doc templates (built-in and your own) with their fields, optionally by category or ' +
    'search. Start letters, invoices, PRDs and similar from a template rather than from scratch.',
  inputSchema: inputSchemaFor('list_templates'),
  run(args, ctx) {
    const category = optionalArgString(args, 'category');
    const query = optionalArgString(args, 'query')?.toLowerCase();
    const list = templatesOf(ctx)
      .list(ctx.user.id, callerOfTool(ctx).workspace?.id)
      .filter((template) => !category || template.category === category)
      .filter((template) => !query || `${template.title} ${template.description}`.toLowerCase().includes(query));
    if (list.length === 0) return textResult('No templates match. Leave out category and query to see them all.');
    return textResult(
      list
        .map(
          (template) =>
            `${template.id} — ${template.title} (${template.category}${template.source === 'personal' ? ', yours' : ''})\n` +
            `  ${template.description}` +
            (template.fields.length ? `\n  fields: ${template.fields.map((field) => field.key).join(', ')}` : ''),
        )
        .join('\n'),
    );
  },
};

const createFromTemplate: McpTool = {
  name: 'create_from_template',
  annotations: {
    title: 'Create a doc from a template',
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: false,
  },
  description:
    "Create a new doc from a template, filling its fields (see list_templates for each template's " +
    'fields). Fields you leave out stay as marked gaps for a person to fill. Returns its link and id.',
  inputSchema: inputSchemaFor('create_from_template'),
  run(args, ctx) {
    return createDoc.run({ template_id: args.template_id, fields: args.fields, folder_id: args.folder_id }, ctx);
  },
};

const listFolders: McpTool = {
  name: 'list_folders',
  annotations: {
    title: 'List your folders',
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  },
  description:
    'List your Teamspaces (shared org spaces) and personal folders, nested, with their ids and item counts.',
  inputSchema: inputSchemaFor('list_folders'),
  run(_args, ctx) {
    const server = app(ctx);
    const workspaceId = callerOfTool(ctx).workspace?.id;
    const { folders, items } = server.folders.list(ctx.user.id, workspaceId);
    const tsListing = server.teamspaces.listForUser(ctx.user, workspaceId);
    if (folders.length === 0 && tsListing.teamspaces.length === 0) {
      return textResult('You have no Teamspaces or personal folders yet. Create them in the sidebar.');
    }

    const lines: string[] = [];
    if (tsListing.teamspaces.length > 0) {
      lines.push('Teamspaces (shared with team):');
      for (const ts of tsListing.teamspaces) {
        const rootCount = tsListing.artifacts.filter((a) => a.teamspaceId === ts.id && a.teamspaceFolderId === null).length;
        lines.push(`  ${ts.name} — teamspace_id: ${ts.id} (role: ${ts.role}, ${rootCount} root items)`);
        const tsFolders = tsListing.folders.filter((f) => f.teamspaceId === ts.id);
        const walkTs = (parentId: string | null, depth: number) => {
          for (const folder of tsFolders.filter((f) => f.parentId === parentId).sort((a, b) => a.position - b.position)) {
            const count = tsListing.artifacts.filter((a) => a.teamspaceFolderId === folder.id).length;
            lines.push(`${'  '.repeat(depth)}${folder.name} — teamspace_id: ${ts.id}, folder_id: ${folder.id} (${count} items)`);
            walkTs(folder.id, depth + 1);
          }
        };
        walkTs(null, 2);
      }
    }

    if (folders.length > 0) {
      if (lines.length > 0) lines.push('');
      lines.push('My Folders (personal):');
      const counts = new Map<string, number>();
      for (const item of items) counts.set(item.folderId, (counts.get(item.folderId) ?? 0) + 1);
      const walk = (parentId: string | null, depth: number) => {
        for (const folder of folders.filter((f) => f.parentId === parentId).sort((a, b) => a.position - b.position)) {
          const tag = folder.shared ? ' [shared]' : '';
          lines.push(`${'  '.repeat(depth)}${folder.name} — folder_id: ${folder.id} (${counts.get(folder.id) ?? 0} items)${tag}`);
          walk(folder.id, depth + 1);
        }
      };
      walk(null, 1);
    }

    return textResult(lines.join('\n'));
  },
};

const fileArtifact: McpTool = {
  name: 'file_artifact',
  annotations: {
    title: 'File an artifact in a folder',
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  },
  description:
    'Put an artifact you can open into one of your folders or a shared Teamspace (pass teamspace_id from list_folders), ' +
    'or take it out with null. Placing an artifact into a Teamspace shares it with that Teamspace.',
  inputSchema: inputSchemaFor('file_artifact'),
  run(args, ctx) {
    const caller = callerOfTool(ctx);
    const artifact = resolveArtifact(ctx, requireArgString(args, 'artifact_id'));
    if (!canAccess(caller, ctx.sharing.accessFactsFor(artifact), 'view')) {
      throw new ApiError('not_found', 'No artifact you can open has that id or link.');
    }
    const server = app(ctx);
    if ('teamspace_id' in args && args.teamspace_id !== undefined) {
      requireScope(caller, 'artifacts:write');
      requireTypeGrant(caller, artifact.type, 'write');
      const teamspaceId = args.teamspace_id;
      if (teamspaceId !== null && typeof teamspaceId !== 'string') {
        throw new ApiError('validation_failed', 'teamspace_id must be a Teamspace id from list_folders, or null.');
      }
      if (teamspaceId !== null) {
        const ts = server.teamspaces.get(teamspaceId);
        if (caller.workspace && ts.workspaceId !== caller.workspace.id) {
          throw new ApiError('not_found', 'No such teamspace.');
        }
        if (ts.autoJoinDomain) {
          requireScope(caller, 'share:domain');
        }
      }
      const folderId = args.folder_id === undefined ? null : args.folder_id;
      if (folderId !== null && typeof folderId !== 'string') {
        throw new ApiError('validation_failed', 'folder_id must be a Teamspace folder id from list_folders, or null.');
      }
      const moved = server.teamspaces.moveArtifact(artifact.id, ctx.user, { teamspaceId, folderId });
      server.realtime.revalidate();
      return textResult(
        moved.teamspaceId
          ? `Moved "${artifact.title}" into Teamspace ${moved.teamspaceId}${moved.teamspaceFolderId ? ` (folder ${moved.teamspaceFolderId})` : ''}.`
          : `Moved "${artifact.title}" out of its Teamspace.`,
      );
    }
    const folderId = args.folder_id;
    if (folderId !== null && typeof folderId !== 'string') {
      throw new ApiError('validation_failed', 'folder_id must be a folder id from list_folders, or null.');
    }
    const before = server.folders.folderOf(ctx.user.id, artifact.id);
    const affectsAccess =
      artifact.ownerId === ctx.user.id &&
      before !== folderId &&
      (server.folderSharing.affectsAccess(before) || server.folderSharing.affectsAccess(folderId));
    if (affectsAccess) {
      const committed = server.events.atomically((record) => {
        server.folders.file(ctx.user.id, artifact.id, folderId);
        record('share.changed', { artifactId: artifact.id, change: 'other' }, actorOf(callerOfTool(ctx)));
      });
      committed.dispatch();
    } else {
      server.folders.file(ctx.user.id, artifact.id, folderId);
    }
    return textResult(folderId === null ? `Took "${artifact.title}" out of its folder.` : `Filed "${artifact.title}".`);
  },
};

const createTeamspaceFolder: McpTool = {
  name: 'create_teamspace_folder',
  annotations: {
    title: 'Create a folder in a Teamspace',
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: false,
  },
  description:
    'Create a subfolder inside a shared Teamspace (you must be an editor or admin of that Teamspace). ' +
    'Returns { id, teamspace_id, name, parent_id } so you can immediately pass folder_id to file_artifact.',
  inputSchema: inputSchemaFor('create_teamspace_folder'),
  run(args, ctx) {
    const server = app(ctx);
    const caller = callerOfTool(ctx);
    requireScope(caller, 'artifacts:write');
    const teamspaceId = requireArgString(args, 'teamspace_id');
    const name = requireArgString(args, 'name');
    const parentId =
      args.parent_id === undefined || args.parent_id === null
        ? null
        : typeof args.parent_id === 'string'
          ? args.parent_id
          : (() => {
              throw new ApiError('validation_failed', 'parent_id must be a folder id or null.');
            })();
    const workspaceId = caller.workspace?.id;
    const ts = server.teamspaces.get(teamspaceId);
    if (workspaceId && ts.workspaceId !== workspaceId) {
      throw new ApiError('not_found', 'No such teamspace.');
    }
    const created = server.teamspaces.createFolder(teamspaceId, ctx.user, { name, parentId });
    return textResult(
      JSON.stringify({
        id: created.id,
        teamspace_id: created.teamspaceId,
        name: created.name,
        parent_id: created.parentId,
      }),
    );
  },
};

const createTeamspace: McpTool = {
  name: 'create_teamspace',
  annotations: {
    title: 'Create a shared Teamspace',
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: false,
  },
  description:
    'Create a new shared Teamspace in the sidebar (caller becomes admin). ' +
    'Optionally enables org email-domain auto-join (auto_join_domain) and default_role.',
  inputSchema: inputSchemaFor('create_teamspace'),
  run(args, ctx) {
    const server = app(ctx);
    const caller = callerOfTool(ctx);
    requireScope(caller, 'artifacts:write');
    if (caller.via === 'host' || ctx.user.hostId) {
      throw new ApiError('forbidden', 'Host-managed accounts cannot create Teamspaces.');
    }
    if (args.auto_join_domain !== undefined && args.auto_join_domain !== null && args.auto_join_domain !== '') {
      requireScope(caller, 'share:domain');
    }
    const name = requireArgString(args, 'name');
    // Never elevate MCP tool callers to instance-admin bypass for auto-join domains.
    const created = server.teamspaces.create(
      ctx.user,
      {
        name,
        description: args.description,
        autoJoinDomain: args.auto_join_domain,
        defaultRole: args.default_role,
        allowPublic: args.allow_public,
      },
      caller.workspace?.id,
      false,
    );
    return textResult(
      JSON.stringify({
        id: created.id,
        name: created.name,
        auto_join_domain: created.autoJoinDomain,
        default_role: created.defaultRole,
        allow_public: created.allowPublic,
        role: created.role,
      }),
    );
  },
};

const shareFolder: McpTool = {
  name: 'share_folder',
  // Reaches past this instance like share_artifact: emails a person who may
  // not have an account yet and hands them access to every artifact the user
  // owns in the folder and its subfolders.
  annotations: {
    title: 'Share a folder with someone',
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: true,
  },
  description:
    'Share one of your folders with one person, by email address. They get access to every ' +
    'artifact you own in the folder and its subfolders (including ones you file later), with ' +
    'the role you pick. Artifacts other people own are never shared. The share expires in 90 ' +
    'days unless expires_in says sooner. To share with a domain, with your workspace, to make ' +
    'the folder public, or to set no expiry, use the browser.',
  inputSchema: inputSchemaFor('share_folder'),
  async run(args, ctx) {
    const caller = callerOfTool(ctx);
    requireScope(caller, 'share:named');
    const server = app(ctx);
    const folder = server.folderSharing.requireOwn(ctx.user.id, requireArgString(args, 'folder_id'));
    const email = requireArgString(args, 'email').trim();

    if (!email.includes('@') || email.startsWith('@')) {
      return errorResult(
        'Sharing with a whole domain is not available over this connection. Open the folder in the browser to share with a domain.',
      );
    }
    if (!isValidEmail(email)) {
      return errorResult(`"${email}" is not an email address. Share with one person's address.`);
    }

    const roleArg = optionalArgString(args, 'role');
    const role: ShareRole = (roleArg as ShareRole | undefined) ?? DEFAULT_SHARE_ROLE;

    const requested = optionalArgString(args, 'expires_in');
    let expiry: ExpirySpec | null = null;
    if (requested !== undefined) {
      const parsed = parseExpiry(requested);
      if (!parsed) {
        return errorResult(`"${requested}" is not a duration. Give one like "12h" or "30d".`);
      }
      if (parsed.hours === null) {
        return errorResult(
          'Giving a folder share no expiry is not available over this connection. Open the folder in the browser to set it to forever.',
        );
      }
      expiry = parsed;
    }

    const limited = checkLimit(ctx, 'share', ctx.config.limits.sharesPerHour);
    if (limited) return limited;

    const covered = server.folderSharing.coveredArtifactIds(folder.id);
    const committed = server.events.atomically((record) => {
      const made = server.folderSharing.shareWithEmail(folder.id, email, ctx.user.id, role);
      for (const artifactId of covered) {
        record('share.changed', { artifactId, change: 'person' }, actorOf(caller));
      }
      return made;
    });
    const { share, isNew } = committed.result;

    const deadline = expiry
      ? server.folderSharing.shortenTo(folder.id, expiry)
      : server.folderSharing.state(folder.id).expiresAt;

    if (isNew && share.notifiedAt === null) {
      const content = sharedFolderEmail({
        sharedBy: ctx.user.displayName ?? ctx.user.email,
        folderName: folder.name,
        url: `${ctx.config.baseUrl}/`,
        instanceName: instanceNameFrom(ctx.config.baseUrl),
        recipientHasAccount: share.userId !== null,
      });
      await ctx.mailer.send({
        to: share.email,
        subject: content.subject,
        text: content.text,
        html: content.html,
      });
      server.folderSharing.markNotified(share.id);
    }

    committed.dispatch();
    if (isNew) {
      for (const artifactId of covered) {
        ctx.notifications.releaseHeldFor(share.email, artifactId);
      }
    }

    const until =
      deadline === null
        ? ' The share does not expire.'
        : ` The share expires ${describeRemaining(deadline, nowIso())}, on ${deadline}.`;
    const covers = ` It currently covers ${covered.length === 1 ? '1 artifact' : `${covered.length} artifacts`}.`;

    return textResult(
      (isNew
        ? `Shared folder "${folder.name}" with ${share.email} as ${share.role}.`
        : `Folder "${folder.name}" was already shared with ${share.email} (role: ${share.role}).`) +
        covers +
        until,
    );
  },
};

export const DOC_TOOLS: readonly McpTool[] = [
  docGuide,
  createDoc,
  readDoc,
  editDoc,
  listTemplates,
  createFromTemplate,
  listFolders,
  fileArtifact,
  createTeamspaceFolder,
  createTeamspace,
  shareFolder,
];

// ---------------------------------------------------------------------------
// Comments on docs, for the comment tools
// ---------------------------------------------------------------------------

/**
 * For the comment tools: a thread on a doc this person can reach, by their own
 * access rather than by connection. Null when the thread is not on a doc, so
 * the caller falls back to the connection rule for HTML and Markdown.
 */
export function docForThread(
  ctx: McpToolContext,
  threadId: string,
  action: 'view' | 'comment',
): ArtifactDetail | null {
  const artifactId = ctx.comments.artifactIdFor(threadId);
  const artifact = ctx.artifacts.get(artifactId);
  if (!opsTyped(artifact.type)) return null;
  if (!canAccess(callerOfTool(ctx), ctx.sharing.accessFactsFor(artifact), action)) {
    throw new ApiError('not_found', 'No comment thread you can reach has that id.');
  }
  return artifact;
}

/** Same, by artifact reference, for list_comments. Null when it is not a doc. */
export function docForComments(ctx: McpToolContext, reference: string): ArtifactDetail | null {
  const artifact = resolveArtifact(ctx, reference);
  if (!opsTyped(artifact.type)) return null;
  if (!canAccess(callerOfTool(ctx), ctx.sharing.accessFactsFor(artifact), 'view')) {
    throw new ApiError('not_found', 'No doc you can open has that id or link.');
  }
  return artifact;
}

/**
 * Docs and dashboards: types reached with the person's own access (and edited
 * by ops), rather than only through the connection that published them.
 */
function opsTyped(type: string): boolean {
  return !!findDriver(type)?.ops;
}

/** Threads anywhere that people asked this person's agent to handle, oldest first. */
export function threadsWaitingForAgent(ctx: McpToolContext): { artifact: ArtifactDetail; threadIds: string[] }[] {
  const rows = app(ctx)
    .database.db.select({ id: commentThreads.id, artifactId: commentThreads.artifactId })
    .from(commentThreads)
    .where(and(eq(commentThreads.aiState, 'waiting_agent'), eq(commentThreads.aiForUserId, ctx.user.id)))
    .orderBy(asc(commentThreads.createdAt))
    .all();
  const byArtifact = new Map<string, string[]>();
  for (const row of rows) byArtifact.set(row.artifactId, [...(byArtifact.get(row.artifactId) ?? []), row.id]);
  const out: { artifact: ArtifactDetail; threadIds: string[] }[] = [];
  for (const [artifactId, threadIds] of byArtifact) {
    const artifact = ctx.artifacts.get(artifactId);
    // Access can have been taken away since the request was made.
    if (canAccess(callerOfTool(ctx), ctx.sharing.accessFactsFor(artifact), 'view')) out.push({ artifact, threadIds });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Built-in templates need no AI; one service per app when the context does not carry one. */
const fallbackTemplates = new WeakMap<AppContext, TemplateService>();

function templatesOf(ctx: McpToolContext): TemplateService {
  const context = app(ctx);
  const own = (context as AppContext & { templates?: TemplateService }).templates;
  if (own) return own;
  let service = fallbackTemplates.get(context);
  if (!service) {
    service = new TemplateService({ db: context.database.db, artifacts: context.artifacts });
    fallbackTemplates.set(context, service);
  }
  return service;
}

function readFields(args: Record<string, unknown>): Record<string, string> {
  const raw = args.fields;
  if (raw === undefined || raw === null) return {};
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new ApiError('validation_failed', 'fields must be an object of text values, by field key.');
  }
  const fields: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value !== 'string') throw new ApiError('validation_failed', `Field "${key}" must be text.`);
    fields[key] = value;
  }
  return fields;
}

function describeErrors(errors: OpsError[]): string {
  return (
    'Nothing was changed: the batch lands whole or not at all.\n' +
    errors
      .map((error) => {
        const where = error.index >= 0 ? `op ${error.index}` : 'batch';
        return `- ${where}${error.blockId ? ` (block ${error.blockId})` : ''}: ${error.rule}: ${error.message}`;
      })
      .join('\n')
  );
}

function textOf(node: JSONContent): string {
  if (node.type === 'text') return node.text ?? '';
  return (node.content ?? []).map(textOf).join('');
}

/** [start, end) of a heading's section: the heading and everything until a heading at its level or above. */
function sectionRange(blocks: JSONContent[], heading: string): [number, number] | null {
  const wanted = heading.trim().toLowerCase().replace(/^#+\s*/, '');
  const start = blocks.findIndex((block) => block.type === 'heading' && textOf(block).trim().toLowerCase() === wanted);
  if (start < 0) return null;
  const level = Number(blocks[start]!.attrs?.level ?? 1);
  let end = start + 1;
  while (end < blocks.length) {
    const block = blocks[end]!;
    if (block.type === 'heading' && Number(block.attrs?.level ?? 1) <= level) break;
    end += 1;
  }
  return [start, end];
}
