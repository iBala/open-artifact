import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { run } from '../src/run.js';
import { EXIT_CODES } from '../src/errors.js';
import { startInstance, type TestInstance } from './helpers/instance.js';

/** `open-artifact dashboard ...`: the same requests the MCP dashboard tools make. */

let instance: TestInstance;
let workspace: string;
let output: string[];

beforeEach(async () => {
  instance = await startInstance();
  process.env.OPEN_ARTIFACT_HOME = instance.home;
  workspace = mkdtempSync(join(tmpdir(), 'open-artifact-dashboard-'));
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
const file = (name: string, value: unknown) => {
  const path = join(workspace, name);
  writeFileSync(path, JSON.stringify(value));
  return path;
};

async function signIn(): Promise<void> {
  await cli('login', '--instance', instance.baseUrl, '--email', 'agent@example.com', '--json');
  await cli('login', '--instance', instance.baseUrl, '--email', 'agent@example.com', '--code', instance.emailedCodeFor('agent@example.com'), '--json');
  output = [];
}

const rows = [
  { region: 'North', amount: 120 },
  { region: 'South', amount: 80 },
];
const kpi = {
  op: 'add_widget',
  id: 'w:total',
  type: 'kpi',
  title: 'Total sales',
  query: { dataset: 'd:sales', measures: [{ key: 'amount', agg: 'sum' }] },
  props: { value_key: 'amount' },
};

describe('open-artifact dashboard', () => {
  it('creates, reads, edits, refreshes and finds a dashboard', async () => {
    await signIn();

    expect(await cli('dashboard', 'guide', '--json')).toBe(0);
    expect(lastJson().ok).toBe(true);

    const spec = file('spec.json', { datasets: [{ dataset: 'd:sales', name: 'Sales', rows }], ops: [kpi] });
    expect(await cli('dashboard', 'create', '--title', 'Sales', '--input', spec, '--json')).toBe(0);
    const id = String(lastJson().id);
    expect(id).toMatch(/^art_/);

    expect(await cli('dashboard', 'read', id, '--json')).toBe(0);
    expect(JSON.stringify(lastJson())).toContain('200');

    const ops = file('ops.json', [{ op: 'rename', title: 'Sales by region' }]);
    expect(await cli('dashboard', 'edit', id, '--ops', ops, '--direct', '--json')).toBe(0);
    expect(lastJson().ok).toBe(true);

    const fresh = file('rows.json', { datasets: [{ dataset: 'd:sales', rows: [{ region: 'North', amount: 500 }] }] });
    expect(await cli('dashboard', 'refresh', id, '--input', fresh, '--json')).toBe(0);
    expect(await cli('dashboard', 'read', id, '--json')).toBe(0);
    expect(JSON.stringify(lastJson())).toContain('500');

    // A batch against an old revision is refused with exit 7, as SKILL.md says.
    const stale = file('stale.json', [{ op: 'rename', title: 'Stale' }]);
    expect(await cli('dashboard', 'edit', id, '--ops', stale, '--direct', '--if-revision', 'r:0', '--json')).toBe(7);

    expect(await cli('dashboard', 'find', '--query', 'region', '--json')).toBe(0);
    expect(JSON.stringify(lastJson())).toContain(id);
  });

  it('says what is missing instead of guessing', async () => {
    await signIn();
    expect(await cli('dashboard', 'create', '--json')).toBe(EXIT_CODES.usage);
    expect(await cli('dashboard', 'edit', 'art_x', '--json')).toBe(EXIT_CODES.usage);
    expect(await cli('dashboard', 'launch', '--json')).toBe(EXIT_CODES.usage);
  });
});
