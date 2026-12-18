import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { eq } from 'drizzle-orm';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as Y from 'yjs';
import { yDocToDoc, docToMarkdown } from '@open-artifact/doc';
import { convertMarkdownToDocs, checkConversion, summarise } from '../src/ops/convert-markdown.js';
import { run, parseArgs } from '../src/ops/cli.js';
import { openDatabase } from '../src/db/index.js';
import { artifacts, artifactVersions, artifactYdocs, commentThreads } from '../src/db/schema.js';
import {
  createTestServer,
  signIn,
  jsonBody,
  type TestServer,
  type SignedInUser,
  type PublishedArtifact,
} from './helpers/server.js';

const CLEAN = '# Launch plan\n\nWe ship the editor in four weeks.\n\n- Write the spec\n- Build the editor\n\n| Risk | Owner |\n| --- | --- |\n| Scope | Bala |\n';
/** Raw HTML: the editor has no block for it, so its words would vanish. */
const LOSSY = '# Notes\n\n<details><summary>Hidden reasoning</summary>Kept inside a widget</details>\n';

let server: TestServer;
let owner: SignedInUser;
let clean: PublishedArtifact;
let lossy: PublishedArtifact;

beforeEach(async () => {
  server = createTestServer({ SIGNUP_MODE: 'open' });
  owner = await signIn(server, 'owner@example.com');
  clean = await owner.publish({ type: 'markdown', content: CLEAN });
  lossy = await owner.publish({ type: 'markdown', content: LOSSY });
  await owner.publish({ type: 'html', content: '<h1>Page</h1>' });
  // A comment on a passage, which should move onto the block holding it.
  const thread = await owner.as(
    `/api/artifacts/${clean.id}/comments`,
    jsonBody({ body: 'Is four weeks real?', position: { kind: 'text', headingId: 'launch-plan', snippet: 'four weeks' } }),
  );
  expect(thread.status).toBe(201);
  await owner.as(`/api/artifacts/${clean.id}/comments`, jsonBody({ body: 'Overall looks good.' }));
});

afterEach(() => server.close());

const db = () => server.database.db;
const row = (id: string) => db().select().from(artifacts).where(eq(artifacts.id, id)).get()!;

describe('a dry run', () => {
  it('reports what it would do and changes nothing', () => {
    const before = db().select().from(artifacts).all();
    const report = convertMarkdownToDocs(db(), { dryRun: true });

    expect(report.converted.map((c) => c.id)).toEqual([clean.id]);
    expect(report.skipped.map((s) => s.id)).toEqual([lossy.id]);
    expect(report.skipped[0]!.reason).toMatch(/raw HTML \(<details>\)/);
    expect(db().select().from(artifacts).all()).toEqual(before);
    expect(db().select().from(artifactYdocs).all()).toEqual([]);
    expect(summarise(report)).toContain('Dry run: nothing was changed.');
  });
});

describe('the real run', () => {
  it('converts what converts cleanly and leaves the rest as Markdown', () => {
    const report = convertMarkdownToDocs(db(), { dryRun: false });
    expect(report.converted).toHaveLength(1);

    const converted = row(clean.id);
    expect(converted.type).toBe('doc');
    expect(converted.slug).toBe(clean.slug);
    expect(converted.currentVersion).toBe(2);
    expect(row(lossy.id).type).toBe('markdown');

    // The live document holds the same text as the snapshot.
    const stored = db().select().from(artifactYdocs).where(eq(artifactYdocs.artifactId, clean.id)).get()!;
    const ydoc = new Y.Doc();
    Y.applyUpdate(ydoc, new Uint8Array(stored.state));
    expect(docToMarkdown(yDocToDoc(ydoc))).toBe(converted.content);
    expect(converted.content).toContain('four weeks');
  });

  it('keeps the history and records the conversion as a version', () => {
    convertMarkdownToDocs(db(), { dryRun: false });
    const versions = db().select().from(artifactVersions).where(eq(artifactVersions.artifactId, clean.id)).all();
    expect(versions.map((v) => [v.version, v.type, v.reason])).toEqual([
      [1, 'markdown', null],
      [2, 'doc', 'convert'],
    ]);
  });

  it('moves a comment on a passage onto its block, and keeps the others', () => {
    convertMarkdownToDocs(db(), { dryRun: false });
    const threads = db().select().from(commentThreads).where(eq(commentThreads.artifactId, clean.id)).all();
    expect(threads).toHaveLength(2);
    const onPassage = threads.find((t) => JSON.parse(t.anchorData).snippet === 'four weeks')!;
    expect(onPassage.anchorKind).toBe('block');
    expect(onPassage.anchorTarget).toBeTruthy();
    const range = JSON.parse(onPassage.anchorData) as { from: number; to: number };
    expect(range.to - range.from).toBe('four weeks'.length);
    expect(threads.find((t) => t.anchorKind === 'document')).toBeTruthy();
  });

  it('is safe to run twice', () => {
    convertMarkdownToDocs(db(), { dryRun: false });
    const again = convertMarkdownToDocs(db(), { dryRun: false });
    expect(again.converted).toEqual([]);
    expect(row(clean.id).currentVersion).toBe(2);
  });

  it('can be limited to chosen artifacts', () => {
    const report = convertMarkdownToDocs(db(), { dryRun: false, ids: [lossy.id] });
    expect(report.checked).toBe(1);
    expect(row(clean.id).type).toBe('markdown');
  });
});

describe('the check', () => {
  it('accepts ordinary Markdown and refuses Markdown that would lose words', () => {
    expect(checkConversion(CLEAN).ok).toBe(true);
    expect(checkConversion(LOSSY).ok).toBe(false);
  });
});

describe('the ops command', () => {
  it('parses its options and refuses unknown ones', () => {
    expect(parseArgs(['convert-markdown-to-docs', '--dry-run', '--limit', '5', '--id', 'art_1'])).toMatchObject({
      dryRun: true,
      limit: 5,
      ids: ['art_1'],
    });
    expect(() => parseArgs(['convert-markdown-to-docs', '--force'])).toThrow(/Unknown option/);
    expect(() => parseArgs(['convert-markdown-to-docs', '--limit', '0'])).toThrow(/whole number/);
  });

  it('runs against a database file and writes a report', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'oa-ops-'));
    try {
      const path = join(directory, 'copy.db');
      const copy = openDatabase({ path });
      copy.db.run(`ATTACH DATABASE ':memory:' AS scratch`);
      copy.close();
      // An empty copy: nothing to convert, still a clean run and a report.
      const lines: string[] = [];
      const code = run(
        ['convert-markdown-to-docs', '--dry-run', '--report', join(directory, 'report.json')],
        { DATABASE_PATH: path },
        (line) => lines.push(line),
      );
      expect(code).toBe(0);
      expect(lines.join('\n')).toContain('Checked 0');
      expect(JSON.parse(readFileSync(join(directory, 'report.json'), 'utf8'))).toMatchObject({ dryRun: true });
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});

describe('Markdown publishes once docs are the norm', () => {
  it('stay Markdown by default', async () => {
    const published = await owner.publish({ type: 'markdown', content: '# Still Markdown' });
    expect(published.type).toBe('markdown');
  });

  it('become docs when MARKDOWN_PUBLISHES_AS_DOC is on', async () => {
    const after = createTestServer({ SIGNUP_MODE: 'open', MARKDOWN_PUBLISHES_AS_DOC: 'true' });
    try {
      const writer = await signIn(after, 'w@example.com');
      const published = await writer.publish({ type: 'markdown', content: '# Now a doc\n\nBody.' });
      expect(published.type).toBe('doc');
      expect(published.title).toBe('Now a doc');
      // HTML is untouched.
      expect((await writer.publish({ type: 'html', content: '<h1>Page</h1>' })).type).toBe('html');
    } finally {
      after.close();
    }
  });

  it('refuses a setting that is not true or false', () => {
    expect(() => createTestServer({ MARKDOWN_PUBLISHES_AS_DOC: 'maybe' })).toThrow(/true or false/);
  });
});

describe('what the check lets through', () => {
  it('allows HTML-looking text inside code, and notes a dropped unsafe link', () => {
    expect(checkConversion('Use `<div>` here.\n\n```html\n<p>Hi</p>\n```\n').ok).toBe(true);
    const unsafe = checkConversion('Text with [x](javascript:alert(1)) link\n');
    expect(unsafe.ok && unsafe.notes[0]).toMatch(/unsafe link/);
  });
});
