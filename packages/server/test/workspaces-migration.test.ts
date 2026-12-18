import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, mkdirSync, copyFileSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDatabase } from '../src/db/index.js';

/**
 * Upgrading an install from before workspaces (through 0019): one default
 * workspace appears, every existing person is a member of it, and every
 * artifact, folder and template already in the database lands in it.
 */

const source = fileURLToPath(new URL('../migrations', import.meta.url));
const journal = JSON.parse(readFileSync(join(source, 'meta', '_journal.json'), 'utf8')) as { entries: { tag: string }[] };

/** A migrations folder holding everything before `tag`. */
function migrationsBefore(directory: string, tag: string): string {
  const count = journal.entries.findIndex((entry) => entry.tag === tag);
  expect(count).toBeGreaterThan(0);
  const target = join(directory, `migrations-before-${tag}`);
  mkdirSync(join(target, 'meta'), { recursive: true });
  const kept = journal.entries.slice(0, count);
  for (const entry of kept) copyFileSync(join(source, `${entry.tag}.sql`), join(target, `${entry.tag}.sql`));
  writeFileSync(join(target, 'meta', '_journal.json'), JSON.stringify({ ...journal, entries: kept }));
  return target;
}

describe('upgrading to workspaces', () => {
  let directory: string;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'open-artifact-workspaces-'));
  });

  afterEach(() => {
    rmSync(directory, { recursive: true, force: true });
  });

  it('puts every person, artifact, folder and template into one default workspace', () => {
    const path = join(directory, 'existing.db');
    const now = '2026-01-01T00:00:00.000Z';
    const before = openDatabase({ path, migrationsFolder: migrationsBefore(directory, '0020_workspaces') });
    const run = (sql: string, ...args: unknown[]) => before.raw.prepare(sql).run(...args);
    run('insert into users (id, email, email_verified, created_at, updated_at) values (?, ?, 1, ?, ?)', 'usr_a', 'a@example.com', now, now);
    run('insert into users (id, email, email_verified, created_at, updated_at) values (?, ?, 1, ?, ?)', 'usr_b', 'b@example.com', now, now);
    run('insert into users (id, email, email_verified, created_at, updated_at, deleted_at) values (?, ?, 1, ?, ?, ?)', 'usr_gone', 'gone@example.com', now, now, now);
    for (const id of ['art_1', 'art_2']) {
      run(
        `insert into artifacts (id, slug, owner_id, type, title, title_is_explicit, content, current_version, is_public, created_at, updated_at)
         values (?, ?, 'usr_a', 'markdown', 'T', 0, '# T', 1, 0, ?, ?)`,
        id,
        `slug_${id}_0000000000000000`,
        now,
        now,
      );
    }
    run(`insert into folders (id, user_id, name, created_at, updated_at) values ('fld_1', 'usr_a', 'F', ?, ?)`, now, now);
    run(`insert into templates (id, owner_id, category, title, body, created_at, updated_at) values ('tpl_1', 'usr_b', 'business', 'T', 'x', ?, ?)`, now, now);
    before.close();

    const after = openDatabase({ path });
    const all = (sql: string) => after.raw.prepare(sql).all();
    expect(all('select id, is_default, open_membership, allow_public from workspaces')).toEqual([
      { id: 'wsp_default', is_default: 1, open_membership: 1, allow_public: 1 },
    ]);
    expect(all('select user_id, role from workspace_members order by user_id')).toEqual([
      { user_id: 'usr_a', role: 'member' },
      { user_id: 'usr_b', role: 'member' },
    ]);
    expect(all('select id, workspace_id, workspace_role from artifacts order by id')).toEqual([
      { id: 'art_1', workspace_id: 'wsp_default', workspace_role: null },
      { id: 'art_2', workspace_id: 'wsp_default', workspace_role: null },
    ]);
    expect(all('select workspace_id from folders')).toEqual([{ workspace_id: 'wsp_default' }]);
    expect(all('select workspace_id from templates')).toEqual([{ workspace_id: 'wsp_default' }]);
    // The host and webhook tables exist and start empty.
    for (const table of ['host_apps', 'host_identities', 'host_jtis', 'host_access_tokens', 'webhook_endpoints']) {
      expect(all(`select count(*) as n from ${table}`)).toEqual([{ n: 0 }]);
    }
    after.close();
  });
});
