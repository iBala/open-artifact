/**
 * Parsing what was typed, and deciding what to print.
 *
 * The `--json` flag is what makes this usable by an agent: exactly one JSON
 * object on stdout and nothing else, whether the command worked or not. Without
 * it, output is written for a person.
 *
 * No argument parsing library. The surface is small, and hand-parsing keeps the
 * error messages ours.
 */

import { CliError } from './errors.js';
import { createCommandContext, type CommandContext } from './context.js';
import { checkForUpdate, updateNotice } from './version-check.js';
import { login } from './commands/login.js';
import { logout, whoami } from './commands/session.js';
import { publish, get, deleteArtifact, list } from './commands/publish.js';
import { share } from './commands/share.js';
import { comments } from './commands/comments.js';
import { doc } from './commands/doc.js';
import { dashboard } from './commands/dashboard.js';
import { deck } from './commands/deck.js';

export interface ParsedArguments {
  command: string;
  positional: string[];
  flags: Record<string, string | boolean>;
}

export function parseArguments(argv: string[]): ParsedArguments {
  const [command = '', ...rest] = argv;
  const positional: string[] = [];
  const flags: Record<string, string | boolean> = {};

  for (let index = 0; index < rest.length; index += 1) {
    const argument = rest[index] ?? '';

    if (!argument.startsWith('--')) {
      positional.push(argument);
      continue;
    }

    const withoutDashes = argument.slice(2);
    if (withoutDashes.includes('=')) {
      const [name = '', ...value] = withoutDashes.split('=');
      flags[name] = value.join('=');
      continue;
    }

    const next = rest[index + 1];
    if (next !== undefined && !next.startsWith('--')) {
      flags[withoutDashes] = next;
      index += 1;
    } else {
      flags[withoutDashes] = true;
    }
  }

  return { command, positional, flags };
}

function stringFlag(flags: Record<string, string | boolean>, name: string): string | undefined {
  const value = flags[name];
  return typeof value === 'string' ? value : undefined;
}

export async function run(
  argv: string[],
  overrides: Partial<CommandContext> = {},
): Promise<number> {
  const parsed = parseArguments(argv);
  const json = parsed.flags.json === true || parsed.flags.json === 'true';
  const context = createCommandContext({ json, ...overrides });

  try {
    const result = await dispatch(parsed, context);

    // Told once the command has done its job, so a slow check never delays the
    // work and a failed one never touches the outcome.
    const update = await checkForUpdate({
      current: VERSION,
      fetchImpl: context.fetchImpl,
      now: context.now,
    });

    if (context.json) {
      context.print(
        JSON.stringify(
          update
            ? {
                ...result,
                updateAvailable: true,
                latestVersion: update.latest,
                upgradeCommand: update.upgradeCommand,
              }
            : result,
        ),
      );
    } else if (update) {
      // The command already wrote whatever a person needed to stdout; the notice
      // goes to stderr so it never mixes into that.
      context.printError(updateNotice(update));
    }
    return 0;
  } catch (error) {
    const cliError =
      error instanceof CliError
        ? error
        : new CliError(
            'serverError',
            error instanceof Error ? error.message : String(error),
          );

    // A failure is when an old version matters most: a command or flag this
    // version lacks fails here, so the notice comes with the error too.
    const update = await checkForUpdate({
      current: VERSION,
      fetchImpl: context.fetchImpl,
      now: context.now,
    });

    if (context.json) {
      // The JSON object goes to stdout even on failure, because that is where an
      // agent is reading. Nothing else is written there.
      context.print(
        JSON.stringify(
          update
            ? {
                ...cliError.toJson(),
                updateAvailable: true,
                latestVersion: update.latest,
                upgradeCommand: update.upgradeCommand,
              }
            : cliError.toJson(),
        ),
      );
    } else {
      context.printError(`\n  ${cliError.message}`);
      if (cliError.hint) context.printError(`  ${cliError.hint}`);
      context.printError('');
      if (update) context.printError(updateNotice(update));
    }
    return cliError.exitCode;
  }
}

async function dispatch(
  parsed: ParsedArguments,
  context: CommandContext,
): Promise<Record<string, unknown>> {
  const instance = stringFlag(parsed.flags, 'instance');

  switch (parsed.command) {
    case 'login':
      return login(context, {
        instance,
        label: stringFlag(parsed.flags, 'label'),
        email: stringFlag(parsed.flags, 'email'),
        code: stringFlag(parsed.flags, 'code'),
      });

    case 'logout':
      return logout(context, { instance });

    case 'whoami':
      return whoami(context, { instance });

    case 'publish':
      return publish(context, {
        file: parsed.positional[0],
        id: stringFlag(parsed.flags, 'id'),
        title: stringFlag(parsed.flags, 'title'),
        instance,
      });

    case 'get':
      return get(context, {
        id: parsed.positional[0],
        out: stringFlag(parsed.flags, 'out'),
        instance,
      });

    case 'delete':
      return deleteArtifact(context, {
        id: parsed.positional[0],
        confirm: parsed.flags.confirm === true || parsed.flags.confirm === 'true',
        instance,
      });

    case 'list':
      return list(context, { instance });

    case 'share':
      return share(context, {
        id: parsed.positional[0],
        action: parsed.positional[1] ?? 'show',
        target: parsed.positional[2],
        instance,
      });

    case 'comments':
      return comments(context, {
        action: parsed.positional[0] ?? '',
        id: parsed.positional[1],
        since: stringFlag(parsed.flags, 'since'),
        status: stringFlag(parsed.flags, 'status'),
        body: stringFlag(parsed.flags, 'body'),
        heading: stringFlag(parsed.flags, 'heading'),
        snippet: stringFlag(parsed.flags, 'snippet'),
        occurrence: stringFlag(parsed.flags, 'occurrence'),
        instance,
      });

    case 'doc':
      return doc(context, {
        action: parsed.positional[0] ?? '',
        id: parsed.positional[1],
        out: stringFlag(parsed.flags, 'out'),
        ops: stringFlag(parsed.flags, 'ops'),
        direct: parsed.flags.direct === true || parsed.flags.direct === 'true',
        ifRevision: stringFlag(parsed.flags, 'if-revision'),
        thread: stringFlag(parsed.flags, 'thread'),
        instance,
      });

    case 'dashboard':
      return dashboard(context, {
        action: parsed.positional[0] ?? '',
        id: parsed.positional[1],
        input: stringFlag(parsed.flags, 'input'),
        ops: stringFlag(parsed.flags, 'ops'),
        title: stringFlag(parsed.flags, 'title'),
        query: stringFlag(parsed.flags, 'query'),
        filters: stringFlag(parsed.flags, 'filters'),
        maxRows: stringFlag(parsed.flags, 'max-rows'),
        direct: parsed.flags['direct'] === true || parsed.flags['direct'] === 'true',
        dryRun: parsed.flags['dry-run'] === true || parsed.flags['dry-run'] === 'true',
        ifRevision: stringFlag(parsed.flags, 'if-revision'),
        thread: stringFlag(parsed.flags, 'thread'),
        instance,
      });

    case 'deck':
      return deck(context, {
        action: parsed.positional[0] ?? '',
        id: parsed.positional[1],
        input: stringFlag(parsed.flags, 'input'),
        markdown: stringFlag(parsed.flags, 'markdown'),
        template: stringFlag(parsed.flags, 'template'),
        ops: stringFlag(parsed.flags, 'ops'),
        title: stringFlag(parsed.flags, 'title'),
        intent: stringFlag(parsed.flags, 'intent'),
        outline: parsed.flags['outline'] === true || parsed.flags['outline'] === 'true',
        apply: parsed.flags['apply'] === true || parsed.flags['apply'] === 'true',
        direct: parsed.flags['direct'] === true || parsed.flags['direct'] === 'true',
        dryRun: parsed.flags['dry-run'] === true || parsed.flags['dry-run'] === 'true',
        ifRevision: stringFlag(parsed.flags, 'if-revision'),
        thread: stringFlag(parsed.flags, 'thread'),
        instance,
      });

    case 'help':
    case '--help':
    case '-h':
    case '':
      context.print(HELP);
      return { ok: true, help: true };

    case 'version':
    case '--version':
      context.print(VERSION);
      return { ok: true, version: VERSION };

    default:
      throw new CliError('usage', `There is no "${parsed.command}" command.`, {
        hint: 'Run: open-artifact help',
      });
  }
}

const VERSION = '0.5.0';

const HELP = `
  open-artifact — publish and share HTML and Markdown artifacts

  Signing in
    login --instance URL --email YOU        email yourself a sign-in code
    login --email YOU --code CODE           finish signing in with that code
    logout [--instance URL]                 sign out and revoke the token
    whoami [--instance URL]                 show who this machine is signed in as

  Artifacts
    publish FILE [--id ID] [--title TITLE]  publish a .md or .html file, or
                                           update an existing artifact
    get ID|URL [--out FILE]                 read one back, content and all
    list                                    everything you have published
    delete ID --confirm                     delete an artifact, permanently

  Sharing
    share ID show                           who can see it
    share ID add colleague@example.com      share with a person
    share ID add example.com                share with everybody at a domain
    share ID remove colleague@example.com   stop sharing with them
    share ID public                         anybody with the link can read it
    share ID private                        only the people you shared with
    share ID expiry 30d                     when the link stops working:
                                            hours, days, or forever

  Sharing an artifact for the first time gives the link 90 days; making one
  public gives it 7. Both are defaults — "share ID expiry forever" overrides
  either. Expiry never affects you, only everybody else.

  Comments
    comments list ID [--since TS] [--status open|resolved]
                                             everything said about it
    comments add ID --body TEXT [--snippet TEXT] [--heading ID]
                                             say something about it
    comments reply THREAD_ID --body TEXT    reply on a thread
    comments resolve THREAD_ID              mark a thread settled
    comments reopen THREAD_ID               reopen a resolved thread

  Docs, block by block
    doc read ID [--out FILE]                Markdown with each block's id and the
                                            doc's revision
    doc edit ID --ops FILE [--if-revision R] [--thread THREAD_ID] [--direct]
                                            apply a JSON list of ops; they arrive
                                            as suggestions unless --direct and the
                                            owner allows it

  Dashboards
    dashboard guide                         widget catalogue and op reference
    dashboard find [--query TEXT]           dashboards you can open that match
    dashboard create --title T [--input FILE]
                                            a new dashboard; FILE may add
                                            datasets and ops
    dashboard read ID [--filters JSON] [--max-rows N]
                                            widgets with their computed values
    dashboard edit ID --ops FILE [--if-revision R] [--thread THREAD_ID]
                     [--direct] [--dry-run] apply a JSON list of ops; they arrive
                                            as suggestions unless --direct
    dashboard data ID --input FILE          add a dataset or a new version of one
    dashboard refresh ID --input FILE       new rows for existing datasets

  Decks
    deck guide                              layouts, element types and op reference
    deck create [--title T] [--markdown FILE | --input FILE | --template ID]
                                            a new deck; in Markdown each "##"
                                            starts a slide
    deck read ID [--outline]                slides with ids, notes and revision
    deck edit ID --ops FILE [--if-revision R] [--thread THREAD_ID]
                [--direct] [--dry-run]      apply a JSON list of ops; they arrive
                                            as suggestions unless --direct
    deck compose [ID] --intent TEXT [--apply]
                                            have the server's AI draft or change
                                            slides; a preview unless --apply

  Everywhere
    --json            print one JSON object and nothing else
    --instance URL    which server to talk to
`;
