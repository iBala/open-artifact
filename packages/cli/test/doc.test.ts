import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { run } from '../src/run.js';
import { startInstance, type TestInstance } from './helpers/instance.js';

/** `open-artifact doc read|edit`: block-level reading and suggesting, as SKILL.md describes. */

let instance: TestInstance;
let workspace: string;
let output: string[];

beforeEach(async () => {
  instance = await startInstance();
  process.env.OPEN_ARTIFACT_HOME = instance.home;
  workspace = mkdtempSync(join(tmpdir(), 'open-artifact-doc-'));
  output = [];
});

afterEach(async () => {
  delete process.env.OPEN_ARTIFACT_HOME;
  rmSync(workspace, { recursive: true, force: true });
  await instance.stop();
});

const cli = (...argv: string[]) =>
  run(argv, { print: (line) => output.push(line), printError: () => {}, sleep: async () => {} });
const lastJson = () => JSON.parse(output.at(-1) ?? '{}') as Record<string, unknown>;

async function docAsSignedInAgent(): Promise<string> {
  await cli('login', '--instance', instance.baseUrl, '--email', 'agent@example.com', '--json');
  await cli('login', '--instance', instance.baseUrl, '--email', 'agent@example.com', '--code', instance.emailedCodeFor('agent@example.com'), '--json');
  const cookie = await instance.signIn('agent@example.com');
  const response = await fetch(`${instance.baseUrl}/api/artifacts`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({ type: 'doc', content: '# Plan\n\nThe goal is to ship.' }),
  });
  output = [];
  return ((await response.json()) as { id: string }).id;
}

describe('open-artifact doc', () => {
  it('reads block ids and a revision, and sends ops that arrive as suggestions', async () => {
    const id = await docAsSignedInAgent();

    expect(await cli('doc', 'read', id, '--json')).toBe(0);
    const read = lastJson();
    const markdown = String(read.markdown);
    const blockId = /<!-- b:(\w+) -->\nThe goal/.exec(markdown)?.[1];
    expect(blockId).toBeTruthy();

    const opsFile = join(workspace, 'ops.json');
    writeFileSync(opsFile, JSON.stringify([{ op: 'setText', id: blockId, find: 'ship', text: 'ship on Friday' }]));
    expect(await cli('doc', 'edit', id, '--ops', opsFile, '--if-revision', String(read.revision), '--json')).toBe(0);
    expect(lastJson()).toMatchObject({ ok: true, applied: 1 });
    expect((lastJson().suggestionIds as string[]).length).toBeGreaterThan(0);
  });

  it('writes the Markdown to a file with --out', async () => {
    const id = await docAsSignedInAgent();
    const file = join(workspace, 'plan.md');
    await cli('doc', 'read', id, '--out', file, '--json');
    expect(lastJson()).toMatchObject({ ok: true, file });
    expect(readFileSync(file, 'utf8')).toContain('The goal is to ship.');
  });

  it('refuses --direct until the owner allows agents to edit directly', async () => {
    const id = await docAsSignedInAgent();
    await cli('doc', 'read', id, '--json');
    const blockId = /<!-- b:(\w+) -->\nThe goal/.exec(String(lastJson().markdown))![1]!;
    const opsFile = join(workspace, 'ops.json');
    writeFileSync(opsFile, JSON.stringify([{ op: 'delete', id: blockId }]));
    expect(await cli('doc', 'edit', id, '--ops', opsFile, '--direct', '--json')).not.toBe(0);
    expect(String(lastJson().message ?? JSON.stringify(lastJson()))).toContain('suggest');
  });
});
