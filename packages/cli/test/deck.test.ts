import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { run } from '../src/run.js';
import { EXIT_CODES } from '../src/errors.js';
import { startInstance, type TestInstance } from './helpers/instance.js';

/** `open-artifact deck ...`: the same requests the MCP deck tools make. */

let instance: TestInstance;
let workspace: string;
let output: string[];

beforeEach(async () => {
  instance = await startInstance();
  process.env.OPEN_ARTIFACT_HOME = instance.home;
  workspace = mkdtempSync(join(tmpdir(), 'open-artifact-deck-'));
  output = [];
  await cli('login', '--instance', instance.baseUrl, '--email', 'agent@example.com', '--json');
  await cli('login', '--instance', instance.baseUrl, '--email', 'agent@example.com', '--code', instance.emailedCodeFor('agent@example.com'), '--json');
});

afterEach(async () => {
  delete process.env.OPEN_ARTIFACT_HOME;
  rmSync(workspace, { recursive: true, force: true });
  await instance.stop();
});

const cli = (...argv: string[]) => run(argv, { print: (line) => output.push(line), printError: () => {}, sleep: async () => {} });
const lastJson = () => JSON.parse(output.at(-1) ?? '{}') as Record<string, unknown>;
const file = (name: string, value: unknown) => {
  const path = join(workspace, name);
  writeFileSync(path, typeof value === 'string' ? value : JSON.stringify(value));
  return path;
};

describe('open-artifact deck', () => {
  it('drafts from an outline, reads, edits, and refuses a stale edit', async () => {
    expect(await cli('deck', 'guide', '--json')).toBe(0);
    expect(lastJson().ok).toBe(true);

    const outline = file('outline.md', '# Q3 review\n\n## Revenue grew 18%\n\n- North led\n- South recovered\n\n## Next quarter\n\n- Two launches\n');
    expect(await cli('deck', 'create', '--markdown', outline, '--json')).toBe(0);
    const id = String(lastJson().id);
    expect(id).toMatch(/^art_/);

    expect(await cli('deck', 'read', id, '--json')).toBe(0);
    const read = lastJson();
    expect(JSON.stringify(read)).toContain('Revenue grew 18%');

    const ops = file('ops.json', [{ op: 'rename', title: 'Q3 in review' }]);
    expect(await cli('deck', 'edit', id, '--ops', ops, '--direct', '--if-revision', String(read.revision), '--json')).toBe(0);
    expect(await cli('deck', 'read', id, '--outline', '--json')).toBe(0);
    expect(lastJson().title).toBe('Q3 in review');

    expect(await cli('deck', 'edit', id, '--ops', ops, '--direct', '--if-revision', String(read.revision), '--json')).toBe(7);
  });

  it('says what is missing instead of guessing', async () => {
    expect(await cli('deck', 'create', '--json')).toBe(EXIT_CODES.usage);
    expect(await cli('deck', 'edit', 'art_x', '--json')).toBe(EXIT_CODES.usage);
    expect(await cli('deck', 'compose', '--json')).toBe(EXIT_CODES.usage);
    expect(await cli('deck', 'launch', '--json')).toBe(EXIT_CODES.usage);
  });
});
