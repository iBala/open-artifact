/**
 * Operator commands, run on the server box against its own database.
 *
 *   node dist/ops/cli.js convert-markdown-to-docs [--dry-run] [--limit N] [--id ID]... [--report FILE]
 *
 * Reads DATABASE_PATH like the server does. Run the dry run first, on a copy of
 * the database; see plans/docs-m6-runbook.md.
 */

import { writeFileSync } from 'node:fs';
import { openDatabase } from '../db/index.js';
import { convertMarkdownToDocs, summarise } from './convert-markdown.js';

export interface ParsedArgs {
  command: string | undefined;
  dryRun: boolean;
  limit?: number;
  ids: string[];
  report?: string;
}

export function parseArgs(argv: string[]): ParsedArgs {
  const parsed: ParsedArgs = { command: argv[0], dryRun: false, ids: [] };
  for (let i = 1; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--dry-run') parsed.dryRun = true;
    else if (arg === '--limit') parsed.limit = Number(argv[(i += 1)]);
    else if (arg === '--id') parsed.ids.push(String(argv[(i += 1)]));
    else if (arg === '--report') parsed.report = argv[(i += 1)];
    else throw new Error(`Unknown option ${arg}.`);
  }
  if (parsed.limit !== undefined && (!Number.isInteger(parsed.limit) || parsed.limit < 1)) {
    throw new Error('--limit takes a whole number above zero.');
  }
  return parsed;
}

export function run(argv: string[], env: Record<string, string | undefined>, out: (line: string) => void): number {
  let args: ParsedArgs;
  try {
    args = parseArgs(argv);
  } catch (error) {
    out(String((error as Error).message));
    return 2;
  }
  if (args.command !== 'convert-markdown-to-docs') {
    out('Usage: ops convert-markdown-to-docs [--dry-run] [--limit N] [--id ID]... [--report FILE]');
    return 2;
  }

  const path = env.DATABASE_PATH ?? './data/open-artifact.db';
  const database = openDatabase({ path });
  try {
    const report = convertMarkdownToDocs(database.db, { dryRun: args.dryRun, limit: args.limit, ids: args.ids });
    out(summarise(report));
    if (args.report) {
      writeFileSync(args.report, JSON.stringify(report, null, 2));
      out(`\nFull report: ${args.report}`);
    }
    return 0;
  } finally {
    database.close();
  }
}

if (process.argv[1]?.endsWith('ops/cli.js') || process.argv[1]?.endsWith('ops/cli.ts')) {
  process.exitCode = run(process.argv.slice(2), process.env, (line) => process.stdout.write(`${line}\n`));
}
