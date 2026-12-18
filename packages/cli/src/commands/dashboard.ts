/**
 * `open-artifact dashboard guide|find|create|read|edit|data|refresh`
 *
 * Dashboards over the same REST calls the MCP tools use. Bodies come from JSON
 * files, shaped exactly like the matching tool's input, so an agent can move
 * between the CLI and MCP without relearning anything. `dashboard guide`
 * prints the widget catalogue and the op reference the server holds now.
 */

import { readFileSync } from 'node:fs';
import { CliError } from '../errors.js';
import { clientFor } from './session.js';
import type { CommandContext } from '../context.js';

export interface DashboardOptions {
  action: string;
  id: string | undefined;
  input?: string | undefined;
  ops?: string | undefined;
  title?: string | undefined;
  query?: string | undefined;
  filters?: string | undefined;
  maxRows?: string | undefined;
  direct?: boolean;
  dryRun?: boolean;
  ifRevision?: string | undefined;
  thread?: string | undefined;
  instance?: string | undefined;
}

const ACTIONS = 'guide, find, create, read, edit, data or refresh';

export async function dashboard(context: CommandContext, options: DashboardOptions): Promise<Record<string, unknown>> {
  const client = clientFor(context, options.instance);
  const base = '/api/v1/dashboards';
  const post = (path: string, body: unknown) =>
    client.request<Record<string, unknown>>(path, { method: 'POST', body: JSON.stringify(body) });

  switch (options.action) {
    case 'guide': {
      const guide = await client.request<Record<string, unknown>>(`${base}/guide`);
      if (!context.json) context.printRaw(JSON.stringify(guide, null, 2));
      return { ok: true, ...guide };
    }

    case 'find': {
      const body = { ...readInput(options.input), ...(options.query ? { query: options.query } : {}) };
      const found = await post(`${base}/find`, body);
      if (!context.json) {
        const matches = (found.matches as { id: string; title: string; url?: string }[] | undefined) ?? [];
        if (!matches.length) context.print('  No dashboards match.');
        for (const match of matches) context.print(`  ${match.id}  ${match.title}${match.url ? `  ${match.url}` : ''}`);
      }
      return { ok: true, ...found };
    }

    case 'create': {
      const body = { ...readInput(options.input), ...(options.title ? { title: options.title } : {}) };
      if (!('title' in body)) {
        throw new CliError('usage', 'A dashboard needs a title.', {
          hint: 'Run: open-artifact dashboard create --title "Open POs", or put "title" in the --input file',
        });
      }
      const created = await post(base, body);
      if (!context.json) context.print(`  Created ${String(created.id)}${created.url ? `  ${String(created.url)}` : ''}`);
      return { ok: true, ...created };
    }

    case 'read': {
      const id = need(options.id, 'read');
      const query = new URLSearchParams();
      if (options.filters) query.set('filters', options.filters);
      if (options.maxRows) query.set('max_rows', options.maxRows);
      const suffix = query.size ? `?${query.toString()}` : '';
      const read = await client.request<Record<string, unknown>>(`${base}/${encodeURIComponent(id)}${suffix}`);
      if (!context.json) context.printRaw(JSON.stringify(read, null, 2));
      return { ok: true, ...read };
    }

    case 'edit': {
      const id = need(options.id, 'edit');
      const file = options.ops ?? options.input;
      if (!file) {
        throw new CliError('usage', 'Which ops?', { hint: 'Run: open-artifact dashboard edit art_xxx --ops ops.json' });
      }
      const parsed = readJson(file);
      const body: Record<string, unknown> = Array.isArray(parsed) ? { ops: parsed } : { ...(parsed as object) };
      if (options.direct) body.mode = 'direct';
      if (options.dryRun) body.dry_run = true;
      if (options.ifRevision) body.base_revision = options.ifRevision;
      if (options.thread) body.thread_id = options.thread;
      const result = await post(`${base}/${encodeURIComponent(id)}/ops`, body);
      if (!context.json) {
        const verb = options.dryRun ? 'Checked' : body.mode === 'direct' ? 'Applied' : 'Proposed';
        context.print(`  ${verb} the change(s). Revision ${String(result.revision ?? '')}.`);
      }
      return { ok: true, ...result };
    }

    case 'data': {
      const id = need(options.id, 'data');
      const body = readInput(options.input, 'Run: open-artifact dashboard data art_xxx --input dataset.json');
      if (options.dryRun) body.dry_run = true;
      if (options.ifRevision) body.base_revision = options.ifRevision;
      const result = await post(`${base}/${encodeURIComponent(id)}/datasets`, body);
      if (!context.json) context.print(`  Saved dataset ${String(result.dataset ?? '')}. Revision ${String(result.revision ?? '')}.`);
      return { ok: true, ...result };
    }

    case 'refresh': {
      const id = need(options.id, 'refresh');
      const body = readInput(options.input, 'Run: open-artifact dashboard refresh art_xxx --input rows.json');
      if (options.dryRun) body.dry_run = true;
      if (options.ifRevision) body.base_revision = options.ifRevision;
      const result = await post(`${base}/${encodeURIComponent(id)}/refresh`, body);
      if (!context.json) context.print(`  Refreshed. Revision ${String(result.revision ?? '')}.`);
      return { ok: true, ...result };
    }

    default:
      throw new CliError('usage', `Unknown dashboard action "${options.action}".`, { hint: `Use one of: ${ACTIONS}.` });
  }
}

function need(reference: string | undefined, action: string): string {
  if (!reference) {
    throw new CliError('usage', 'Which dashboard?', { hint: `Run: open-artifact dashboard ${action} art_xxx` });
  }
  return /\/(art_[A-Za-z0-9]+)/.exec(reference)?.[1] ?? reference;
}

function readJson(file: string): unknown {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    throw new CliError('usage', `Could not read ${file} as JSON: ${String(error)}`);
  }
}

/** The body from --input, which must be a JSON object; with no hint, the file is optional. */
function readInput(file: string | undefined, hint?: string): Record<string, unknown> {
  if (!file) {
    if (hint) throw new CliError('usage', 'Which file holds the request?', { hint });
    return {};
  }
  const parsed = readJson(file);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new CliError('usage', `${file} must hold a JSON object.`);
  }
  return parsed as Record<string, unknown>;
}
