/**
 * Blobs with references (DASHBOARDS_PRD.md F5).
 *
 * Bytes are stored once, by sha256, in the asset store. Who uses them is
 * recorded in blob_refs: one artifact, one purpose (kind), one item (refId),
 * as of one artifact version. The orphan sweep deletes a blob only when no
 * retained reference points at it, so it never has to read content to find
 * out what is in use.
 *
 * What is retained is decided per kind by a RetentionPolicy:
 * - 'asset' and 'import' (uploads, imported files): every reference, for as
 *   long as its artifact exists. That is today's behaviour.
 * - other kinds register their own (a dataset lane uses keepRecentVersions:
 *   the current revision, labelled versions, and the last N versions of each
 *   dataset). A reference that is no longer retained is expired: its row is
 *   removed by the sweep, and the blob goes once nothing else holds it.
 *
 * Labelled versions pin their references (pinVersion), so they never expire.
 */

import { createHash } from 'node:crypto';
import { and, eq, inArray } from 'drizzle-orm';
import type { Db } from '../db/index.js';
import { artifacts, artifactVersions, assets, blobRefs, blobs, type BlobRefRow } from '../db/schema.js';
import { newId } from '../ids.js';
import { nowIso } from '../time.js';

/** Where bytes live. On disk in production, in memory for tests. */
export interface BlobStore {
  put(sha256: string, bytes: Uint8Array): Promise<void>;
  get(sha256: string): Promise<Uint8Array | null>;
  /** Every stored hash, with when it was written, for sweeping orphans. */
  list(): Promise<{ sha256: string; writtenAt: number }[]>;
  delete(sha256: string): Promise<void>;
}

/** The facts a retention policy decides with, per artifact. */
export interface RetentionContext {
  /** The artifact's current version. */
  currentVersion: number;
  /** Versions somebody gave a name to. Their references never expire. */
  labelledVersions: ReadonlySet<number>;
}

/**
 * Which of one artifact's references of one kind are still retained. Given
 * every reference of that kind on that artifact; returns the ids to keep.
 */
export type RetentionPolicy = (refs: readonly BlobRefRow[], context: RetentionContext) => Set<string>;

/** Keeps every reference while its artifact exists. */
export const keepAll: RetentionPolicy = (refs) => new Set(refs.map((ref) => ref.id));

/**
 * Keeps, for each item (refId): references at the current version or not tied
 * to a version (0), references pinned by a label or at a labelled version, and
 * the references of the last `count` versions that used that item.
 */
export function keepRecentVersions(count: number): RetentionPolicy {
  return (refs, context) => {
    const kept = new Set<string>();
    const byItem = new Map<string, BlobRefRow[]>();
    for (const ref of refs) {
      const list = byItem.get(ref.refId) ?? [];
      list.push(ref);
      byItem.set(ref.refId, list);
    }
    for (const list of byItem.values()) {
      const versions = [...new Set(list.map((ref) => ref.version))].sort((a, b) => b - a).slice(0, count);
      const recent = new Set(versions);
      for (const ref of list) {
        if (
          ref.version === 0 ||
          ref.version >= context.currentVersion ||
          ref.pinned === 1 ||
          context.labelledVersions.has(ref.version) ||
          recent.has(ref.version)
        ) {
          kept.add(ref.id);
        }
      }
    }
    return kept;
  };
}

/**
 * How old a stored file must be before a sweep may take it. An upload writes
 * the bytes a moment before its rows, so a file with no row yet may simply be
 * one that is arriving.
 */
export const BLOB_GRACE_MS = 10 * 60 * 1000;

export interface BlobReference {
  artifactId: string;
  kind: string;
  refId: string;
  /** The artifact version that uses it; 0 (the default) for "not tied to a version". */
  version?: number;
}

export class BlobService {
  private readonly policies = new Map<string, RetentionPolicy>([
    ['asset', keepAll],
    ['import', keepAll],
  ]);

  constructor(
    private readonly db: Db,
    private readonly store: BlobStore,
  ) {}

  /** Sets how references of one kind are retained. Kinds without one keep everything. */
  registerRetention(kind: string, policy: RetentionPolicy): void {
    this.policies.set(kind, policy);
  }

  /** Stores bytes (once per hash) and returns their sha256. */
  async put(bytes: Uint8Array, contentType: string): Promise<string> {
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    await this.store.put(sha256, bytes);
    this.db
      .insert(blobs)
      .values({ sha256, bytes: bytes.byteLength, contentType, createdAt: nowIso() })
      .onConflictDoNothing()
      .run();
    return sha256;
  }

  async get(sha256: string): Promise<Uint8Array | null> {
    return this.store.get(sha256);
  }

  /** Records that an artifact uses a blob. Idempotent. */
  reference(sha256: string, ref: BlobReference, options: { id?: string } = {}): void {
    this.db
      .insert(blobRefs)
      .values({
        id: options.id ?? newId('bref'),
        blobSha256: sha256,
        artifactId: ref.artifactId,
        kind: ref.kind,
        refId: ref.refId,
        version: ref.version ?? 0,
        pinned: 0,
        createdAt: nowIso(),
      })
      .onConflictDoNothing()
      .run();
  }

  /** Drops one item's references (an asset deleted, a dataset removed). */
  release(artifactId: string, kind: string, refId: string): void {
    this.db
      .delete(blobRefs)
      .where(and(eq(blobRefs.artifactId, artifactId), eq(blobRefs.kind, kind), eq(blobRefs.refId, refId)))
      .run();
  }

  /**
   * Copies the references that version `from` holds to version `to`, for a
   * new version that keeps using the same blobs (a refresh that changed only
   * the structure, a restore).
   */
  carryForward(artifactId: string, from: number, to: number, kinds?: string[]): void {
    const rows = this.db
      .select()
      .from(blobRefs)
      .where(and(eq(blobRefs.artifactId, artifactId), eq(blobRefs.version, from)))
      .all()
      .filter((row) => !kinds || kinds.includes(row.kind));
    for (const row of rows) {
      this.reference(row.blobSha256, { artifactId, kind: row.kind, refId: row.refId, version: to });
    }
  }

  /** Pins every reference of one version, as when it is given a label. */
  pinVersion(artifactId: string, version: number): void {
    this.setPinned(artifactId, version, 1);
  }

  unpinVersion(artifactId: string, version: number): void {
    this.setPinned(artifactId, version, 0);
  }

  private setPinned(artifactId: string, version: number, pinned: 0 | 1): void {
    this.db
      .update(blobRefs)
      .set({ pinned })
      .where(and(eq(blobRefs.artifactId, artifactId), eq(blobRefs.version, version)))
      .run();
  }

  /** The references one version of an artifact holds. */
  refsAt(artifactId: string, version: number): BlobRefRow[] {
    return this.db
      .select()
      .from(blobRefs)
      .where(and(eq(blobRefs.artifactId, artifactId), eq(blobRefs.version, version)))
      .all();
  }

  /**
   * Whether an item's blob at a version is still retained. A restore of a
   * version whose data has expired uses this to restore the structure and say
   * the data has to be refreshed.
   */
  isRetained(artifactId: string, kind: string, refId: string, version: number): boolean {
    const refs = this.db
      .select()
      .from(blobRefs)
      .where(and(eq(blobRefs.artifactId, artifactId), eq(blobRefs.kind, kind)))
      .all();
    const kept = this.retainedRefIds(artifactId, kind, refs);
    return refs.some((ref) => ref.refId === refId && ref.version === version && kept.has(ref.id));
  }

  /** One artifact's references of one kind that its retention policy keeps right now. */
  retained(artifactId: string, kind: string): BlobRefRow[] {
    const refs = this.db
      .select()
      .from(blobRefs)
      .where(and(eq(blobRefs.artifactId, artifactId), eq(blobRefs.kind, kind)))
      .all();
    const kept = this.retainedRefIds(artifactId, kind, refs);
    return refs.filter((ref) => kept.has(ref.id));
  }

  private retainedRefIds(artifactId: string, kind: string, refs: readonly BlobRefRow[]): Set<string> {
    const policy = this.policies.get(kind) ?? keepAll;
    if (policy === keepAll) return keepAll(refs, { currentVersion: 0, labelledVersions: new Set() });
    const artifact = this.db
      .select({ currentVersion: artifacts.currentVersion })
      .from(artifacts)
      .where(eq(artifacts.id, artifactId))
      .get();
    if (!artifact) return new Set();
    const labelled = new Set(
      this.db
        .select({ version: artifactVersions.version, label: artifactVersions.label })
        .from(artifactVersions)
        .where(eq(artifactVersions.artifactId, artifactId))
        .all()
        .filter((row) => row.label !== null && row.label !== '')
        .map((row) => row.version),
    );
    return policy(refs, { currentVersion: artifact.currentVersion, labelledVersions: labelled });
  }

  /**
   * Expires references their kind no longer retains, then deletes stored bytes
   * that nothing retained points at. Bytes younger than the grace period are
   * left: they may be an upload whose rows are about to land. Returns how many
   * files were removed.
   */
  async sweep(options: { graceMs?: number; now?: number } = {}): Promise<{ removed: number; expired: number }> {
    const cutoff = (options.now ?? Date.now()) - (options.graceMs ?? BLOB_GRACE_MS);

    // Expire what retention no longer keeps, per artifact and kind.
    let expired = 0;
    const groups = new Map<string, BlobRefRow[]>();
    for (const ref of this.db.select().from(blobRefs).all()) {
      const key = `${ref.artifactId}\u0000${ref.kind}`;
      const list = groups.get(key) ?? [];
      list.push(ref);
      groups.set(key, list);
    }
    for (const [key, refs] of groups) {
      const [artifactId, kind] = key.split('\u0000') as [string, string];
      const kept = this.retainedRefIds(artifactId, kind, refs);
      const gone = refs.filter((ref) => !kept.has(ref.id)).map((ref) => ref.id);
      if (gone.length) {
        this.db.delete(blobRefs).where(inArray(blobRefs.id, gone)).run();
        expired += gone.length;
      }
    }

    const used = this.usedHashes();
    let removed = 0;
    for (const file of await this.store.list()) {
      if (used.has(file.sha256) || file.writtenAt > cutoff) continue;
      // Checked again just before deleting: an upload of the same bytes may
      // have landed its rows while the list was being read.
      if (this.usedHashes([file.sha256]).has(file.sha256)) continue;
      await this.store.delete(file.sha256);
      this.db.delete(blobs).where(eq(blobs.sha256, file.sha256)).run();
      removed += 1;
    }
    return { removed, expired };
  }

  /**
   * Hashes something still uses: a retained reference, or (belt and braces for
   * rows written before references existed) an asset row.
   */
  private usedHashes(only?: string[]): Set<string> {
    const refs = this.db
      .selectDistinct({ sha256: blobRefs.blobSha256 })
      .from(blobRefs)
      .where(only ? inArray(blobRefs.blobSha256, only) : undefined)
      .all();
    const rows = this.db
      .selectDistinct({ sha256: assets.sha256 })
      .from(assets)
      .where(only ? inArray(assets.sha256, only) : undefined)
      .all();
    return new Set([...refs, ...rows].map((row) => row.sha256));
  }
}
