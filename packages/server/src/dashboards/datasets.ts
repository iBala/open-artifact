/**
 * The dataset store (DASHBOARDS_PRD.md §1, F5).
 *
 * A dataset version is immutable: its rows are one gzipped JSON blob,
 * {"schema": [...], "rows": [...]}, stored by sha256 through the BlobService.
 * The structure (in the Y.Doc) points at {id, version}; dataset_versions says
 * where that version's rows are, or why there are none.
 *
 * References: each version a dashboard's artifact version uses is a blob_ref
 * of kind 'dataset' with ref_id "d:id@version", recorded
 * - when the version is written (at the artifact's current version), and
 * - whenever the artifact records a version (a durable event subscriber reads
 *   the stored live state and references what it points at).
 *
 * Retention (F5): a dataset version's blob is kept while it is
 * - what the current artifact version shows (the newest version referenced at
 *   the current artifact version),
 * - what a labelled (or pinned) artifact version shows, or
 * - one of that dataset's last 10 versions.
 * Older unlabelled versions expire, and the sweep removes their bytes. The
 * dataset_versions row stays, with its blob gone, so a restore can tell the
 * data expired.
 *
 * per_viewer datasets never store rows, not even the creator's. Switching a
 * dataset to per_viewer drops the rows of every version it ever had.
 */

import { promisify } from 'node:util';
import { gunzip as gunzipCb, gzip as gzipCb } from 'node:zlib';
import * as Y from 'yjs';
import { and, desc, eq, like, lte } from 'drizzle-orm';
import { yDocToStructure, type Column, type DashboardStructure, type DatasetWrite, type Row } from '@open-artifact/dashboard';
import type { Db } from '../db/index.js';
import { artifactVersions, artifactYdocs, blobRefs, blobs as blobsTable, datasetVersions, datasets, type DatasetVersionRow } from '../db/schema.js';
import type { BlobRefRow } from '../db/schema.js';
import type { BlobService, RetentionPolicy } from '../blobs/service.js';
import type { EventBus, EventTx } from '../events/bus.js';
import { newId } from '../ids.js';
import { nowIso } from '../time.js';

const gzip = promisify(gzipCb);
const gunzip = promisify(gunzipCb);

export const DATASET_REF_KIND = 'dataset';
/** How many versions of each dataset are kept whatever else happens. */
export const KEEP_DATASET_VERSIONS = 10;
export const DATASET_CONTENT_TYPE = 'application/json';
/** What the UI says when a restored version's data is gone. */
export const DATA_EXPIRED_MESSAGE = "This version's data has expired. Refresh to load current data.";

export function datasetRefId(datasetId: string, version: number): string {
  return `${datasetId}@${version}`;
}

function parseRefId(refId: string): { datasetId: string; version: number } | null {
  const at = refId.lastIndexOf('@');
  if (at < 0) return null;
  const version = Number(refId.slice(at + 1));
  return Number.isInteger(version) ? { datasetId: refId.slice(0, at), version } : null;
}

/** The retention policy for kind 'dataset' (F5). */
export function datasetRetention(keep = KEEP_DATASET_VERSIONS): RetentionPolicy {
  return (refs, context) => {
    const kept = new Set<string>();
    const byDataset = new Map<string, Array<{ ref: BlobRefRow; version: number }>>();
    for (const ref of refs) {
      const parsed = parseRefId(ref.refId);
      if (!parsed) {
        kept.add(ref.id); // Not ours to judge.
        continue;
      }
      const list = byDataset.get(parsed.datasetId) ?? [];
      list.push({ ref, version: parsed.version });
      byDataset.set(parsed.datasetId, list);
    }
    for (const list of byDataset.values()) {
      const recent = new Set([...new Set(list.map((entry) => entry.version))].sort((a, b) => b - a).slice(0, keep));
      // What each artifact version shows: the newest dataset version referenced at it.
      const shownAt = new Map<number, number>();
      for (const { ref, version } of list) shownAt.set(ref.version, Math.max(shownAt.get(ref.version) ?? 0, version));
      for (const { ref, version } of list) {
        const shown = shownAt.get(ref.version) === version;
        const protectedVersion =
          ref.version === 0 || ref.version >= context.currentVersion || ref.pinned === 1 || context.labelledVersions.has(ref.version);
        if (recent.has(version) || (shown && protectedVersion)) kept.add(ref.id);
      }
    }
    return kept;
  };
}

/** Why a version has no rows to serve. */
export type RowsUnavailable = 'per_viewer' | 'expired' | 'not_found';

export interface LoadedRows {
  schema: Column[];
  rows: Row[];
  sha256: string;
}

/** A version's stored rows, gzipped, as the rows endpoint streams them. */
export interface StoredBlob {
  sha256: string;
  gzipped: Uint8Array;
}

export interface DatasetVersionView {
  dataset: string;
  version: number;
  schema: Column[];
  row_count: number;
  bytes: number;
  as_of: string | null;
  access: 'shared' | 'per_viewer';
  state: 'stored' | 'per_viewer' | 'dropped' | 'expired';
  /** True when the rows can be read. */
  available: boolean;
  created_at: string;
}

/** A small cache of parsed rows by blob hash: blobs are immutable, so it never goes stale. */
class RowsCache {
  private readonly entries = new Map<string, { value: LoadedRows; bytes: number }>();
  private total = 0;

  constructor(private readonly maxBytes: number) {}

  get(sha256: string): LoadedRows | undefined {
    const entry = this.entries.get(sha256);
    if (!entry) return undefined;
    this.entries.delete(sha256);
    this.entries.set(sha256, entry);
    return entry.value;
  }

  set(sha256: string, value: LoadedRows, bytes: number): void {
    if (bytes > this.maxBytes) return;
    this.entries.set(sha256, { value, bytes });
    this.total += bytes;
    for (const [key, entry] of this.entries) {
      if (this.total <= this.maxBytes) break;
      this.entries.delete(key);
      this.total -= entry.bytes;
    }
  }
}

export class DatasetStore {
  private readonly cache = new RowsCache(64 * 1024 * 1024);

  constructor(
    private readonly db: Db,
    private readonly blobs: BlobService,
  ) {
    blobs.registerRetention(DATASET_REF_KIND, datasetRetention());
  }

  /**
   * Records, inside an artifact version's own transaction, which dataset
   * versions it shows: read from the live state the server just stored.
   */
  attach(events: EventBus): void {
    events.onDurable('artifact.updated', (event, tx) => {
      if (event.data.type !== 'dashboard' || !event.data.versioned) return;
      this.referenceStoredState(tx, event.data.artifactId, event.data.version);
    });
  }

  private referenceStoredState(tx: EventTx, artifactId: string, artifactVersion: number): void {
    const stored = tx.select().from(artifactYdocs).where(eq(artifactYdocs.artifactId, artifactId)).get();
    if (!stored) return;
    const document = new Y.Doc();
    try {
      Y.applyUpdate(document, new Uint8Array(stored.state));
      this.referenceStructure(tx, artifactId, artifactVersion, yDocToStructure(document));
    } finally {
      document.destroy();
    }
  }

  /** References the blobs a structure points at, as used by one artifact version. */
  referenceStructure(tx: EventTx, artifactId: string, artifactVersion: number, structure: DashboardStructure): void {
    for (const dataset of structure.datasets) {
      if (dataset.version <= 0) continue;
      const row = tx
        .select({ sha256: datasetVersions.blobSha256 })
        .from(datasetVersions)
        .where(
          and(
            eq(datasetVersions.artifactId, artifactId),
            eq(datasetVersions.datasetId, dataset.id),
            eq(datasetVersions.version, dataset.version),
          ),
        )
        .get();
      if (!row?.sha256) continue;
      tx.insert(blobRefs)
        .values({
          id: newId('bref'),
          blobSha256: row.sha256,
          artifactId,
          kind: DATASET_REF_KIND,
          refId: datasetRefId(dataset.id, dataset.version),
          version: artifactVersion,
          pinned: 0,
          createdAt: nowIso(),
        })
        .onConflictDoNothing()
        .run();
    }
  }

  /** The version number a new write of this dataset gets: never one used before. */
  nextVersion(artifactId: string, datasetId: string, proposed: number): number {
    const row = this.db
      .select({ latest: datasets.latestVersion })
      .from(datasets)
      .where(and(eq(datasets.artifactId, artifactId), eq(datasets.datasetId, datasetId)))
      .get();
    return Math.max(proposed, (row?.latest ?? 0) + 1);
  }

  /**
   * Stores new dataset versions, before the structure is written. Rows go to
   * blobs (never for per_viewer), each version gets its row and a reference
   * at the artifact's current version. Returns the version each dataset
   * got, which may be higher than planned (numbers are never reused).
   */
  async storeWrites(
    artifactId: string,
    writes: DatasetWrite[],
    options: { userId: string | null; artifactVersion: number; names?: Map<string, string> },
  ): Promise<Map<string, number>> {
    const assigned = new Map<string, number>();
    for (const write of writes) {
      const dataset = write.dataset;
      const version = this.nextVersion(artifactId, dataset.id, dataset.version);
      const perViewer = dataset.access === 'per_viewer';
      let sha256: string | null = null;
      if (!perViewer) {
        const json = JSON.stringify({ schema: dataset.schema, rows: dataset.rows });
        sha256 = await this.blobs.put(await gzip(Buffer.from(json, 'utf8')), DATASET_CONTENT_TYPE);
      }
      const timestamp = nowIso();
      this.db.transaction((tx) => {
        tx.insert(datasetVersions)
          .values({
            id: newId('dsv'),
            artifactId,
            datasetId: dataset.id,
            version,
            schema: JSON.stringify(dataset.schema),
            rowCount: perViewer ? 0 : dataset.rows.length,
            bytes: perViewer ? 0 : write.bytes,
            asOf: dataset.asOf,
            access: dataset.access,
            source: dataset.source ? JSON.stringify(dataset.source) : null,
            key: dataset.key ?? null,
            blobSha256: sha256,
            state: perViewer ? 'per_viewer' : 'stored',
            createdByUserId: options.userId,
            createdAt: timestamp,
          })
          .run();
        tx.insert(datasets)
          .values({
            artifactId,
            datasetId: dataset.id,
            name: options.names?.get(dataset.id) ?? dataset.id,
            access: dataset.access,
            latestVersion: version,
            createdAt: timestamp,
            updatedAt: timestamp,
          })
          .onConflictDoUpdate({
            target: [datasets.artifactId, datasets.datasetId],
            set: {
              latestVersion: version,
              access: dataset.access,
              updatedAt: timestamp,
              ...(options.names?.has(dataset.id) ? { name: options.names.get(dataset.id)! } : {}),
            },
          })
          .run();
        if (sha256) {
          tx.insert(blobRefs)
            .values({
              id: newId('bref'),
              blobSha256: sha256,
              artifactId,
              kind: DATASET_REF_KIND,
              refId: datasetRefId(dataset.id, version),
              version: options.artifactVersion,
              pinned: 0,
              createdAt: timestamp,
            })
            .onConflictDoNothing()
            .run();
        }
      });
      assigned.set(dataset.id, version);
    }
    return assigned;
  }

  /**
   * Switching a dataset to per_viewer: every version it ever had loses its
   * rows now. They stop being served at once; the bytes go at the next sweep
   * unless another artifact (a duplicate) holds the same blob.
   */
  dropRows(artifactId: string, datasetId: string): number {
    return this.db.transaction((tx) => {
      const dropped = tx
        .update(datasetVersions)
        .set({ blobSha256: null, state: 'dropped' })
        .where(and(eq(datasetVersions.artifactId, artifactId), eq(datasetVersions.datasetId, datasetId), eq(datasetVersions.state, 'stored')))
        .run().changes;
      tx.delete(blobRefs)
        .where(and(eq(blobRefs.artifactId, artifactId), eq(blobRefs.kind, DATASET_REF_KIND), like(blobRefs.refId, `${datasetId}@%`)))
        .run();
      tx.update(datasets)
        .set({ access: 'per_viewer', updatedAt: nowIso() })
        .where(and(eq(datasets.artifactId, artifactId), eq(datasets.datasetId, datasetId)))
        .run();
      return dropped;
    });
  }

  versionRow(artifactId: string, datasetId: string, version: number): DatasetVersionRow | undefined {
    return this.db
      .select()
      .from(datasetVersions)
      .where(and(eq(datasetVersions.artifactId, artifactId), eq(datasetVersions.datasetId, datasetId), eq(datasetVersions.version, version)))
      .get();
  }

  /** Every stored version of one dataset, newest first. */
  versionsOf(artifactId: string, datasetId: string): DatasetVersionView[] {
    return this.db
      .select()
      .from(datasetVersions)
      .where(and(eq(datasetVersions.artifactId, artifactId), eq(datasetVersions.datasetId, datasetId)))
      .orderBy(desc(datasetVersions.version))
      .all()
      .map(viewOf);
  }

  /** Why a version cannot be read, or null when its rows are there. */
  unavailable(row: DatasetVersionRow | undefined): RowsUnavailable | null {
    if (!row) return 'not_found';
    if (row.state === 'per_viewer' || row.state === 'dropped' || row.access === 'per_viewer') return 'per_viewer';
    if (row.state === 'expired' || !row.blobSha256) return 'expired';
    return null;
  }

  /** The gzipped rows of a version, for streaming. */
  async blobOf(row: DatasetVersionRow): Promise<StoredBlob | null> {
    if (this.unavailable(row) || !row.blobSha256) return null;
    const bytes = await this.blobs.get(row.blobSha256);
    return bytes ? { sha256: row.blobSha256, gzipped: bytes } : null;
  }

  /** The parsed rows of a version, cached by blob. Null when they cannot be read. */
  async rowsOf(row: DatasetVersionRow | undefined): Promise<LoadedRows | null> {
    if (!row || this.unavailable(row) || !row.blobSha256) return null;
    const cached = this.cache.get(row.blobSha256);
    if (cached) return cached;
    const bytes = await this.blobs.get(row.blobSha256);
    if (!bytes) return null;
    const parsed = JSON.parse((await gunzip(bytes)).toString('utf8')) as { schema: Column[]; rows: Row[] };
    const loaded = { schema: parsed.schema, rows: parsed.rows, sha256: row.blobSha256 };
    this.cache.set(row.blobSha256, loaded, row.bytes);
    return loaded;
  }

  /**
   * What one artifact version showed of each dataset: the newest dataset
   * version referenced at it whose bytes are still kept. Missing: expired, or
   * never had rows.
   */
  shownAt(artifactId: string, artifactVersion: number): Map<string, number> {
    const refs = this.blobs.retained(artifactId, DATASET_REF_KIND).filter((ref) => ref.version === artifactVersion);
    const shown = new Map<string, number>();
    for (const ref of refs) {
      const parsed = parseRefId(ref.refId);
      if (!parsed) continue;
      const blob = this.db.select({ sha: blobsTable.sha256 }).from(blobsTable).where(eq(blobsTable.sha256, ref.blobSha256)).get();
      if (!blob) continue;
      shown.set(parsed.datasetId, Math.max(shown.get(parsed.datasetId) ?? 0, parsed.version));
    }
    return shown;
  }

  /** Whether a dataset had any stored version by a point in time (to tell "expired" from "never had data"). */
  hadDataBy(artifactId: string, datasetId: string, at: string): boolean {
    return !!this.db
      .select({ id: datasetVersions.id })
      .from(datasetVersions)
      .where(and(eq(datasetVersions.artifactId, artifactId), eq(datasetVersions.datasetId, datasetId), lte(datasetVersions.createdAt, at)))
      .get();
  }

  /**
   * A restore pointed a dataset at data that is gone: a new version, with no
   * rows, that says so. The UI shows DATA_EXPIRED_MESSAGE until a refresh.
   */
  markExpired(
    artifactId: string,
    dataset: { id: string; name: string; schema: Column[]; key?: string | undefined },
    userId: string | null,
  ): number {
    const version = this.nextVersion(artifactId, dataset.id, 1);
    const timestamp = nowIso();
    this.db.transaction((tx) => {
      tx.insert(datasetVersions)
        .values({
          id: newId('dsv'),
          artifactId,
          datasetId: dataset.id,
          version,
          schema: JSON.stringify(dataset.schema),
          rowCount: 0,
          bytes: 0,
          asOf: null,
          access: 'shared',
          source: null,
          key: dataset.key ?? null,
          blobSha256: null,
          state: 'expired',
          createdByUserId: userId,
          createdAt: timestamp,
        })
        .run();
      tx.insert(datasets)
        .values({ artifactId, datasetId: dataset.id, name: dataset.name, access: 'shared', latestVersion: version, createdAt: timestamp, updatedAt: timestamp })
        .onConflictDoUpdate({ target: [datasets.artifactId, datasets.datasetId], set: { latestVersion: version, updatedAt: timestamp } })
        .run();
    });
    return version;
  }

  /**
   * A duplicate: the copy starts with the same current version of each
   * dataset, sharing the blob (it is content-addressed), referenced at the
   * copy's first version.
   */
  copyCurrent(fromArtifactId: string, toArtifactId: string, structure: DashboardStructure, userId: string | null): void {
    const timestamp = nowIso();
    this.db.transaction((tx) => {
      for (const dataset of structure.datasets) {
        const source =
          dataset.version > 0
            ? tx
                .select()
                .from(datasetVersions)
                .where(
                  and(
                    eq(datasetVersions.artifactId, fromArtifactId),
                    eq(datasetVersions.datasetId, dataset.id),
                    eq(datasetVersions.version, dataset.version),
                  ),
                )
                .get()
            : undefined;
        tx.insert(datasets)
          .values({
            artifactId: toArtifactId,
            datasetId: dataset.id,
            name: dataset.name,
            access: dataset.access,
            latestVersion: Math.max(dataset.version, 0),
            createdAt: timestamp,
            updatedAt: timestamp,
          })
          .run();
        if (!source) continue;
        tx.insert(datasetVersions)
          .values({ ...source, id: newId('dsv'), artifactId: toArtifactId, createdByUserId: userId, createdAt: timestamp })
          .run();
        if (source.blobSha256) {
          tx.insert(blobRefs)
            .values({
              id: newId('bref'),
              blobSha256: source.blobSha256,
              artifactId: toArtifactId,
              kind: DATASET_REF_KIND,
              refId: datasetRefId(dataset.id, dataset.version),
              version: 1,
              pinned: 0,
              createdAt: timestamp,
            })
            .onConflictDoNothing()
            .run();
        }
      }
    });
  }

  /** When an artifact version was recorded, for hadDataBy. */
  versionCreatedAt(artifactId: string, version: number): string | null {
    return (
      this.db
        .select({ createdAt: artifactVersions.createdAt })
        .from(artifactVersions)
        .where(and(eq(artifactVersions.artifactId, artifactId), eq(artifactVersions.version, version)))
        .get()?.createdAt ?? null
    );
  }
}

export function viewOf(row: DatasetVersionRow): DatasetVersionView {
  const access = row.access === 'per_viewer' ? 'per_viewer' : 'shared';
  const state = (['stored', 'per_viewer', 'dropped', 'expired'] as const).find((s) => s === row.state) ?? 'stored';
  return {
    dataset: row.datasetId,
    version: row.version,
    schema: JSON.parse(row.schema) as Column[],
    row_count: row.rowCount,
    bytes: row.bytes,
    as_of: row.asOf,
    access,
    state,
    available: state === 'stored' && !!row.blobSha256,
    created_at: row.createdAt,
  };
}
