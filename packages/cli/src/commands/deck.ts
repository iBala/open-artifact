/**
 * `open-artifact deck guide|create|read|edit|compose`
 *
 * Decks over the same REST calls the MCP tools use. Bodies come from JSON
 * files shaped like the matching tool's input. `deck guide` prints the
 * layouts, element types and ops the server holds now.
 */

import { readFileSync } from 'node:fs';
import { CliError } from '../errors.js';
import { clientFor } from './session.js';
import type { CommandContext } from '../context.js';

export interface DeckOptions {
  action: string;
  id: string | undefined;
  input?: string | undefined;
  markdown?: string | undefined;
  template?: string | undefined;
  ops?: string | undefined;
  title?: string | undefined;
  intent?: string | undefined;
  outline?: boolean;
  apply?: boolean;
  direct?: boolean;
  dryRun?: boolean;
  ifRevision?: string | undefined;
  thread?: string | undefined;
  instance?: string | undefined;
}

export async function deck(context: CommandContext, options: DeckOptions): Promise<Record<string, unknown>> {
  const client = clientFor(context, options.instance);
  const base = '/api/v1/decks';
  const post = (path: string, body: unknown) =>
    client.request<Record<string, unknown>>(path, { method: 'POST', body: JSON.stringify(body) });

  switch (options.action) {
    case 'guide': {
      const guide = await client.request<Record<string, unknown>>(`${base}/guide`);
      if (!context.json) context.printRaw(JSON.stringify(guide, null, 2));
      return { ok: true, ...guide };
    }

    case 'create': {
      const body: Record<string, unknown> = {
        ...(options.input ? readObject(options.input) : {}),
        ...(options.markdown ? { markdown: readText(options.markdown) } : {}),
        ...(options.template ? { template: options.template } : {}),
        ...(options.title ? { title: options.title } : {}),
      };
      if (!Object.keys(body).length) {
        throw new CliError('usage', 'What goes in the deck?', {
          hint: 'Run: open-artifact deck create --markdown outline.md, or --input deck.json, or --title "Untitled"',
        });
      }
      const created = await post(base, body);
      if (!context.json) context.print(`  Created ${String(created.id)}${created.url ? `  ${String(created.url)}` : ''}`);
      return { ok: true, ...created };
    }

    case 'read': {
      const id = need(options.id, 'read');
      const read = await client.request<Record<string, unknown>>(`${base}/${encodeURIComponent(id)}${options.outline ? '?detail=outline' : ''}`);
      if (!context.json) context.printRaw(JSON.stringify(read, null, 2));
      return { ok: true, ...read };
    }

    case 'edit': {
      const id = need(options.id, 'edit');
      const file = options.ops ?? options.input;
      if (!file) throw new CliError('usage', 'Which ops?', { hint: 'Run: open-artifact deck edit art_xxx --ops ops.json' });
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

    case 'compose': {
      if (!options.intent) {
        throw new CliError('usage', 'What should the deck say?', { hint: 'Run: open-artifact deck compose [art_xxx] --intent "A 6-slide review of Q3" [--apply]' });
      }
      const path = options.id ? `${base}/${encodeURIComponent(need(options.id, 'compose'))}/compose` : `${base}/compose`;
      const result = await post(path, { intent: options.intent, ...(options.title ? { title: options.title } : {}), ...(options.apply ? { apply: true } : {}) });
      if (!context.json) context.printRaw(JSON.stringify(result, null, 2));
      return { ok: true, ...result };
    }

    default:
      throw new CliError('usage', `Unknown deck action "${options.action}".`, { hint: 'Use one of: guide, create, read, edit or compose.' });
  }
}

function need(reference: string | undefined, action: string): string {
  if (!reference) throw new CliError('usage', 'Which deck?', { hint: `Run: open-artifact deck ${action} art_xxx` });
  return /\/(art_[A-Za-z0-9]+)/.exec(reference)?.[1] ?? reference;
}

function readText(file: string): string {
  try {
    return readFileSync(file, 'utf8');
  } catch (error) {
    throw new CliError('usage', `Could not read ${file}: ${String(error)}`);
  }
}

function readJson(file: string): unknown {
  const text = readText(file);
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new CliError('usage', `Could not read ${file} as JSON: ${String(error)}`);
  }
}

function readObject(file: string): Record<string, unknown> {
  const parsed = readJson(file);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new CliError('usage', `${file} must hold a JSON object.`);
  return parsed as Record<string, unknown>;
}
