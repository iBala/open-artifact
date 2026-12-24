import { describe, it, expect } from 'vitest';
import { listMcpTools } from '../src/mcp/tools.js';

/**
 * The behaviour annotations on every MCP tool.
 *
 * A client uses these to decide whether to ask the person first. A tool that
 * says it only reads and then writes is worse than one that says nothing,
 * because the flag is what a client trusted instead of asking. Both directories
 * that list this server require them, and mislabelling is the usual reason a
 * submission is sent back — but that is not why they are tested. They are tested
 * because a wrong flag is a lie told to the software acting on somebody's behalf.
 *
 * What is asserted here is the shape and the internal logic. The specific claims
 * — that share_artifact is the only one that leaves the instance, that
 * update_artifact replaces what a reader sees — are asserted by name, so
 * changing what a tool does forces a decision about what it now says it does.
 */

const TOOLS = listMcpTools();
const byName = new Map(TOOLS.map((tool) => [tool.name, tool]));

describe('every tool is annotated', () => {
  it('carries all five flags and a title', () => {
    expect(TOOLS).toHaveLength(46);
    for (const tool of TOOLS) {
      expect(tool.title, `${tool.name} has no title`).toBeTruthy();
      expect(tool.annotations.title).toBe(tool.title);
      for (const flag of [
        'readOnlyHint',
        'destructiveHint',
        'idempotentHint',
        'openWorldHint',
      ] as const) {
        expect(typeof tool.annotations[flag], `${tool.name}.${flag}`).toBe('boolean');
      }
    }
  });

  it('never claims to read only and destroy at the same time', () => {
    for (const tool of TOOLS) {
      if (tool.annotations.readOnlyHint) {
        expect(tool.annotations.destructiveHint, `${tool.name} reads only`).toBe(false);
        // Reading the same thing twice is reading it once, always.
        expect(tool.annotations.idempotentHint, `${tool.name} reads only`).toBe(true);
      }
    }
  });

  it('gives a human title, not the tool name again', () => {
    for (const tool of TOOLS) {
      expect(tool.title).not.toBe(tool.name);
      expect(tool.title).not.toContain('_');
    }
  });
});

describe('what the flags claim, tool by tool', () => {
  it('marks the readers read-only', () => {
    for (const name of [
      'get_artifact',
      'list_artifacts',
      'list_comments',
      'doc_guide',
      'read_doc',
      'list_templates',
      'list_folders',
    ]) {
      expect(byName.get(name)?.annotations.readOnlyHint, name).toBe(true);
    }
  });

  it('marks the writers as writers', () => {
    for (const name of [
      'publish_artifact',
      'update_artifact',
      'share_artifact',
      'reply_to_comment',
      'resolve_comment_thread',
      'create_doc',
      'edit_doc',
      'create_from_template',
      'file_artifact',
      'share_folder',
    ]) {
      expect(byName.get(name)?.annotations.readOnlyHint, name).toBe(false);
    }
  });

  it('calls destructive only the tools that change what a reader sees', () => {
    // edit_doc suggests by default, but with the owner's leave it can delete blocks outright.
    // A dashboard's edits, data pushes and pulls, and restores replace what it shows; delete_dashboard
    // is listed but refused on this connection, which has no delete scope. compose_dashboard
    // previews by default, but applied it can delete widgets like edit_dashboard.
    const destructive = TOOLS.filter((tool) => tool.annotations.destructiveHint).map((t) => t.name);
    expect(destructive).toEqual([
      'update_artifact',
      'edit_doc',
      'edit_dashboard',
      'put_dataset',
      'refresh',
      'pull_dataset',
      'restore_dashboard_version',
      'delete_dashboard',
      'compose_dashboard',
      'edit_deck',
      'restore_deck_version',
      'delete_deck',
      'compose_deck',
    ]);
  });

  it('calls only the sharing tools open-world, because only they email somebody', () => {
    // reply_to_comment tells people too, but through in-app notifications that
    // never leave the instance. If replying ever starts sending mail, this fails.
    const openWorld = TOOLS.filter((tool) => tool.annotations.openWorldHint).map((t) => t.name);
    expect(openWorld).toEqual(['share_artifact', 'share_folder']);
  });

  it('marks the two that stack up as not idempotent', () => {
    // Publishing twice makes two pages; replying twice makes two replies.
    expect(byName.get('publish_artifact')?.annotations.idempotentHint).toBe(false);
    expect(byName.get('reply_to_comment')?.annotations.idempotentHint).toBe(false);
  });
});
