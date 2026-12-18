import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { eq } from 'drizzle-orm';
import { openDatabase, type DatabaseHandle } from '../src/db/index.js';
import { artifacts, artifactVersions, blobRefs, users } from '../src/db/schema.js';
import { memoryAssetStore } from '../src/assets/service.js';
import { BlobService, keepRecentVersions, type BlobStore } from '../src/blobs/service.js';

/**
 * F5: blobs with references recorded per version. The sweep deletes a blob only
 * when no retained reference points at it; retention is decided per kind, and a
 * later kind (datasets) plugs in its own rule.
 */

const NOW = '2026-01-01T00:00:00.000Z';
const LATER = Date.now() + 60 * 60 * 1000;

let handle: DatabaseHandle;
let store: BlobStore;
let blobs: BlobService;

function bytes(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

function setVersion(version: number): void {
  handle.db.update(artifacts).set({ currentVersion: version }).where(eq(artifacts.id, 'art_1')).run();
}

function addVersion(version: number, label: string | null = null): void {
  handle.db
    .insert(artifactVersions)
    .values({ id: `ver_${version}`, artifactId: 'art_1', version, type: 'doc', title: 'T', content: '', createdAt: NOW, label })
    .run();
}

beforeEach(() => {
  handle = openDatabase({ path: ':memory:' });
  handle.db.insert(users).values({ id: 'usr_1', email: 'a@example.com', emailVerified: 1, createdAt: NOW, updatedAt: NOW }).run();
  handle.db
    .insert(artifacts)
    .values({
      id: 'art_1',
      slug: 'slug_art_1_000000000000000',
      ownerId: 'usr_1',
      type: 'doc',
      title: 'T',
      titleIsExplicit: 0,
      content: '',
      currentVersion: 1,
      isPublic: 0,
      createdAt: NOW,
      updatedAt: NOW,
    })
    .run();
  store = memoryAssetStore();
  blobs = new BlobService(handle.db, store);
});

afterEach(() => handle.close());

describe('storing and referencing', () => {
  it('stores bytes once per hash however many references there are', async () => {
    const a = await blobs.put(bytes('same'), 'text/plain');
    const b = await blobs.put(bytes('same'), 'text/plain');
    expect(a).toBe(b);
    blobs.reference(a, { artifactId: 'art_1', kind: 'asset', refId: 'ast_1' });
    blobs.reference(a, { artifactId: 'art_1', kind: 'asset', refId: 'ast_1' });
    expect(handle.db.select().from(blobRefs).all()).toHaveLength(1);
    expect(await blobs.get(a)).toEqual(bytes('same'));
  });

  it('keeps a referenced blob and sweeps one nothing refers to', async () => {
    const kept = await blobs.put(bytes('kept'), 'text/plain');
    const orphan = await blobs.put(bytes('orphan'), 'text/plain');
    blobs.reference(kept, { artifactId: 'art_1', kind: 'asset', refId: 'ast_1' });
    expect(await blobs.sweep({ now: LATER })).toEqual({ removed: 1, expired: 0 });
    expect(await store.get(kept)).not.toBeNull();
    expect(await store.get(orphan)).toBeNull();
  });

  it('leaves a blob that is younger than the grace period', async () => {
    await blobs.put(bytes('arriving'), 'text/plain');
    expect((await blobs.sweep()).removed).toBe(0);
  });

  it('lets a blob go once its last reference is released or its artifact is deleted', async () => {
    const sha = await blobs.put(bytes('x'), 'text/plain');
    blobs.reference(sha, { artifactId: 'art_1', kind: 'asset', refId: 'ast_1' });
    blobs.release('art_1', 'asset', 'ast_1');
    expect((await blobs.sweep({ now: LATER })).removed).toBe(1);

    const again = await blobs.put(bytes('y'), 'text/plain');
    blobs.reference(again, { artifactId: 'art_1', kind: 'asset', refId: 'ast_2' });
    handle.db.delete(artifacts).where(eq(artifacts.id, 'art_1')).run();
    expect((await blobs.sweep({ now: LATER })).removed).toBe(1);
  });

  it('copies a version\'s references to a new version', async () => {
    const sha = await blobs.put(bytes('d1'), 'application/json');
    blobs.reference(sha, { artifactId: 'art_1', kind: 'dataset', refId: 'd:po', version: 3 });
    blobs.carryForward('art_1', 3, 4);
    expect(blobs.refsAt('art_1', 4).map((ref) => ref.blobSha256)).toEqual([sha]);
  });
});

describe('retention for versioned kinds', () => {
  beforeEach(() => blobs.registerRetention('dataset', keepRecentVersions(2)));

  async function datasetAt(version: number, text: string): Promise<string> {
    const sha = await blobs.put(bytes(text), 'application/json');
    blobs.reference(sha, { artifactId: 'art_1', kind: 'dataset', refId: 'd:po', version });
    addVersion(version);
    return sha;
  }

  it('keeps the current version and the last N, and expires older ones', async () => {
    const v1 = await datasetAt(1, 'one');
    const v2 = await datasetAt(2, 'two');
    const v3 = await datasetAt(3, 'three');
    setVersion(3);
    expect(blobs.isRetained('art_1', 'dataset', 'd:po', 1)).toBe(false);
    expect(blobs.isRetained('art_1', 'dataset', 'd:po', 2)).toBe(true);
    const result = await blobs.sweep({ now: LATER });
    expect(result).toEqual({ removed: 1, expired: 1 });
    expect(await store.get(v1)).toBeNull();
    expect(await store.get(v2)).not.toBeNull();
    expect(await store.get(v3)).not.toBeNull();
  });

  it('never expires a pinned or labelled version', async () => {
    const v1 = await datasetAt(1, 'one');
    await datasetAt(2, 'two');
    const v3sha = await blobs.put(bytes('three'), 'application/json');
    blobs.reference(v3sha, { artifactId: 'art_1', kind: 'dataset', refId: 'd:po', version: 3 });
    addVersion(3, 'Board review');
    const v4 = await datasetAt(4, 'four');
    const v5 = await datasetAt(5, 'five');
    setVersion(5);
    blobs.pinVersion('art_1', 1);
    await blobs.sweep({ now: LATER });
    expect(await store.get(v1)).not.toBeNull(); // pinned
    expect(await store.get(v3sha)).not.toBeNull(); // labelled
    expect(await store.get(v4)).not.toBeNull();
    expect(await store.get(v5)).not.toBeNull();
    expect(blobs.isRetained('art_1', 'dataset', 'd:po', 2)).toBe(false);

    blobs.unpinVersion('art_1', 1);
    await blobs.sweep({ now: LATER });
    expect(await store.get(v1)).toBeNull();
  });

  it('keeps a blob another retained reference still uses', async () => {
    const shared = await datasetAt(1, 'same rows');
    await datasetAt(2, 'two');
    await datasetAt(3, 'three');
    blobs.reference(shared, { artifactId: 'art_1', kind: 'asset', refId: 'ast_9' });
    setVersion(3);
    await blobs.sweep({ now: LATER });
    expect(await store.get(shared)).not.toBeNull();
  });
});
