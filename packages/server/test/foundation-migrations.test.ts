import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, mkdirSync, copyFileSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { eq } from 'drizzle-orm';
import { openDatabase } from '../src/db/index.js';
import { blobRefs, blobs, commentThreads } from '../src/db/schema.js';
import { CommentService } from '../src/comments/service.js';

/**
 * Upgrading through the foundation migrations (0016 blobs, 0017 generic
 * comment anchors) with real rows in the old shape: uploads become blobs with
 * references, and every kind of anchor moves into {kind, target, data} and
 * reads back through the API exactly as before.
 */

describe('upgrading through the foundation migrations', () => {
  let directory: string;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'open-artifact-foundation-'));
  });

  afterEach(() => {
    rmSync(directory, { recursive: true, force: true });
  });

  it('turns uploads into blobs and old anchor columns into generic anchors', () => {
    const path = join(directory, 'existing.db');
    const now = '2026-01-01T00:00:00.000Z';
    const before = openDatabase({ path, migrationsFolder: migrationsUpTo(directory, 16) });
    const run = (sql: string, ...args: unknown[]) => before.raw.prepare(sql).run(...args);
    run('insert into users (id, email, email_verified, created_at, updated_at) values (?, ?, 1, ?, ?)', 'usr_a', 'a@example.com', now, now);
    for (const [id, type] of [['art_md', 'markdown'], ['art_html', 'html'], ['art_doc', 'doc']]) {
      run(
        `insert into artifacts (id, slug, owner_id, type, title, title_is_explicit, content, current_version, is_public, created_at, updated_at)
         values (?, ?, 'usr_a', ?, 'T', 0, '# T', 1, 0, ?, ?)`,
        id,
        `slug_${id}_0000000000000000`,
        type,
        now,
        now,
      );
    }
    const sha = 'a'.repeat(64);
    run(
      `insert into assets (id, artifact_id, uploaded_by_user_id, content_type, bytes, sha256, filename, created_at) values (?, 'art_doc', 'usr_a', 'image/png', 10, ?, 'x.png', ?)`,
      'ast_1',
      sha,
      now,
    );
    run(
      `insert into assets (id, artifact_id, uploaded_by_user_id, content_type, bytes, sha256, filename, created_at) values (?, 'art_md', 'usr_a', 'image/png', 10, ?, 'x.png', ?)`,
      'ast_2',
      sha,
      now,
    );
    const thread = (id: string, artifact: string, columns: Record<string, unknown>) => {
      const keys = Object.keys(columns);
      run(
        `insert into comment_threads (id, artifact_id, status, created_at, ${keys.join(', ')}) values (?, ?, 'open', ?, ${keys.map(() => '?').join(', ')})`,
        id,
        artifact,
        now,
        ...Object.values(columns),
      );
    };
    thread('thr_text', 'art_md', { anchor_kind: 'text', anchor_heading_id: 'goals', anchor_snippet: 'ship in four weeks', anchor_occurrence: 1 });
    thread('thr_top', 'art_md', { anchor_kind: 'text', anchor_heading_id: null, anchor_snippet: 'before any heading', anchor_occurrence: 0 });
    thread('thr_el', 'art_html', {
      anchor_kind: 'element',
      anchor_element_id: 'pricing',
      anchor_element_path: '0/1/2',
      anchor_element_tag: 'section',
      anchor_element_text: 'Pricing words',
      anchor_snippet: 'Pricing',
      anchor_drifted: 1,
    });
    thread('thr_block', 'art_doc', { anchor_kind: 'block', anchor_block_id: 'k3f9x2ab', anchor_from: 2, anchor_to: 7, anchor_snippet: 'hello', anchor_lost: 1 });
    thread('thr_doc', 'art_doc', { anchor_kind: 'document' });
    run(`insert into comments (id, thread_id, author_id, body, created_at) select 'c_' || id, id, 'usr_a', 'hi', ? from comment_threads`, now);
    before.close();

    const after = openDatabase({ path });
    try {
      expect(after.db.select().from(blobs).all()).toEqual([
        { sha256: sha, bytes: 10, contentType: 'image/png', createdAt: now },
      ]);
      const refs = after.db.select().from(blobRefs).all();
      expect(refs.map((ref) => [ref.artifactId, ref.kind, ref.refId, ref.version]).sort()).toEqual([
        ['art_doc', 'asset', 'ast_1', 0],
        ['art_md', 'asset', 'ast_2', 0],
      ]);

      const row = (id: string) => after.db.select().from(commentThreads).where(eq(commentThreads.id, id)).get()!;
      expect(row('thr_text')).toMatchObject({ anchorKind: 'heading', anchorTarget: 'goals' });
      expect(row('thr_block')).toMatchObject({ anchorKind: 'block', anchorTarget: 'k3f9x2ab', anchorLost: 1 });

      const service = new CommentService(after.db);
      expect(service.threadView('thr_text').anchor).toEqual({
        kind: 'text',
        headingId: 'goals',
        snippet: 'ship in four weeks',
        occurrence: 1,
      });
      expect(service.threadView('thr_top').anchor).toEqual({
        kind: 'text',
        headingId: null,
        snippet: 'before any heading',
        occurrence: 0,
      });
      expect(service.threadView('thr_el')).toMatchObject({
        anchor: {
          kind: 'element',
          elementId: 'pricing',
          path: '0/1/2',
          tag: 'section',
          text: 'Pricing words',
          snippet: 'Pricing',
        },
        anchorDrifted: true,
      });
      expect(service.threadView('thr_block')).toMatchObject({
        anchor: { kind: 'block', blockId: 'k3f9x2ab', from: 2, to: 7, snippet: 'hello' },
        anchorLost: true,
      });
      expect(service.threadView('thr_doc').anchor).toEqual({ kind: 'document' });
    } finally {
      after.close();
    }
  });
});

/** Builds a migrations folder holding only the first `count` migrations. */
function migrationsUpTo(directory: string, count: number): string {
  const source = fileURLToPath(new URL('../migrations', import.meta.url));
  const target = join(directory, `migrations-up-to-${count}`);
  mkdirSync(join(target, 'meta'), { recursive: true });
  const journal = JSON.parse(readFileSync(join(source, 'meta', '_journal.json'), 'utf8')) as { entries: { tag: string }[] };
  const kept = journal.entries.slice(0, count);
  for (const entry of kept) copyFileSync(join(source, `${entry.tag}.sql`), join(target, `${entry.tag}.sql`));
  writeFileSync(join(target, 'meta', '_journal.json'), JSON.stringify({ ...journal, entries: kept }));
  return target;
}
