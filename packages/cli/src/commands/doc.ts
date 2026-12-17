/**
 * `open-artifact doc read|edit <id>`
 *
 * Reading and changing a doc block by block, so an agent edits the part it
 * means to and leaves other people's work (and the comments on it) alone.
 * `read` prints Markdown with each block's id as <!-- b:id --> and the doc's
 * revision; `edit` sends a batch of ops from a JSON file. Changes arrive as
 * suggestions unless --direct is passed and the doc's owner allows it.
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { CliError } from '../errors.js';
import { clientFor } from './session.js';
import type { CommandContext } from '../context.js';

export interface DocOptions {
  action: string;
  id: string | undefined;
  out?: string | undefined;
  ops?: string | undefined;
  direct?: boolean;
  ifRevision?: string | undefined;
  thread?: string | undefined;
  instance?: string | undefined;
}

export async function doc(context: CommandContext, options: DocOptions): Promise<Record<string, unknown>> {
  if (!options.id) {
    throw new CliError('usage', 'Which doc?', { hint: 'Run: open-artifact doc read art_xxx' });
  }
  const client = clientFor(context, options.instance);
  const id = idFrom(options.id);

  if (options.action === 'read') {
    const read = await client.request<{ id: string; revision: string; markdown: string }>(
      `/api/artifacts/${encodeURIComponent(id)}/doc`,
    );
    if (options.out) {
      writeFileSync(options.out, read.markdown);
      return { ok: true, id: read.id, revision: read.revision, file: options.out };
    }
    if (!context.json) context.printRaw(read.markdown);
    return { ok: true, id: read.id, revision: read.revision, markdown: read.markdown };
  }

  if (options.action === 'edit') {
    if (!options.ops) {
      throw new CliError('usage', 'Which ops?', { hint: 'Run: open-artifact doc edit art_xxx --ops ops.json' });
    }
    let ops: unknown;
    try {
      ops = JSON.parse(readFileSync(options.ops, 'utf8'));
    } catch (error) {
      throw new CliError('usage', `Could not read ${options.ops} as JSON: ${String(error)}`);
    }
    const result = await client.request<Record<string, unknown>>(`/api/artifacts/${encodeURIComponent(id)}/ops`, {
      method: 'POST',
      body: JSON.stringify({
        ops: Array.isArray(ops) ? ops : (ops as { ops?: unknown }).ops,
        mode: options.direct ? 'direct' : 'suggest',
        ...(options.ifRevision ? { ifRevision: options.ifRevision } : {}),
        ...(options.thread ? { threadId: options.thread } : {}),
      }),
    });
    if (!context.json) {
      context.print(
        options.direct
          ? `  Applied ${String(result.applied)} change(s). Revision ${String(result.revision)}.`
          : `  Proposed ${String(result.applied)} change(s) as suggestions. Revision ${String(result.revision)}.`,
      );
    }
    return { ...result, ok: true };
  }

  throw new CliError('usage', `Unknown doc action "${options.action}".`, {
    hint: 'Run: open-artifact doc read ID, or open-artifact doc edit ID --ops FILE',
  });
}

/** Accepts the id or a link that ends in one. */
function idFrom(reference: string): string {
  return /\/(art_[A-Za-z0-9]+)/.exec(reference)?.[1] ?? reference;
}
