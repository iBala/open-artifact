/**
 * Files used by artifacts: images, video, audio, PDFs and attachments.
 *
 * Bytes are stored once per sha256, so the same image pasted into ten docs is
 * kept once. Each upload still gets its own row tied to one artifact, and is
 * served under that artifact's access rules. Nobody can reach a file by its
 * hash, only by the row id of an asset on an artifact they can open.
 *
 * What an upload claims to be is not trusted. The content type served is the
 * one we work out from the bytes for the types we render inline; anything else
 * is served as a download.
 */

import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, writeFile, access, readdir, stat, unlink, utimes } from 'node:fs/promises';
import { join } from 'node:path';
import { and, eq, inArray } from 'drizzle-orm';
import type { Db } from '../db/index.js';
import { artifacts, assets, type AssetRow } from '../db/schema.js';
import { newId } from '../ids.js';
import { nowIso } from '../time.js';
import { ApiError, notFound } from '../errors.js';

/** Where bytes live. On disk in production, in memory for tests. */
export interface AssetStore {
  put(sha256: string, bytes: Uint8Array): Promise<void>;
  get(sha256: string): Promise<Uint8Array | null>;
  /** Every stored hash, with when it was written, for sweeping orphans. */
  list(): Promise<{ sha256: string; writtenAt: number }[]>;
  delete(sha256: string): Promise<void>;
}

const SHA256 = /^[0-9a-f]{64}$/;

export function diskAssetStore(root: string): AssetStore {
  const pathOf = (sha256: string) => join(root, sha256.slice(0, 2), sha256);
  return {
    async put(sha256, bytes) {
      const path = pathOf(sha256);
      try {
        await access(path);
        // Already stored: same hash, same bytes. Marked as just written, so a
        // sweep running now treats it as arriving and leaves it for its row.
        const now = new Date();
        await utimes(path, now, now).catch(() => undefined);
        return;
      } catch {
        // Not there yet.
      }
      await mkdir(join(root, sha256.slice(0, 2)), { recursive: true });
      // Write then rename, so a crash never leaves a half-written file under
      // the name readers trust.
      const temporary = `${path}.${process.pid}.${Date.now()}.tmp`;
      await writeFile(temporary, bytes);
      await rename(temporary, path);
    },
    async get(sha256) {
      try {
        return new Uint8Array(await readFile(pathOf(sha256)));
      } catch {
        return null;
      }
    },
    async list() {
      const found: { sha256: string; writtenAt: number }[] = [];
      let shards: string[];
      try {
        shards = await readdir(root);
      } catch {
        return found; // Nothing stored yet.
      }
      for (const shard of shards) {
        if (!/^[0-9a-f]{2}$/.test(shard)) continue;
        for (const name of await readdir(join(root, shard)).catch(() => [] as string[])) {
          if (!SHA256.test(name)) continue; // Temporary files and strangers are left alone.
          const info = await stat(join(root, shard, name)).catch(() => null);
          if (info) found.push({ sha256: name, writtenAt: info.mtimeMs });
        }
      }
      return found;
    },
    async delete(sha256) {
      if (!SHA256.test(sha256)) return;
      await unlink(pathOf(sha256)).catch(() => undefined);
    },
  };
}

export function memoryAssetStore(): AssetStore {
  const files = new Map<string, { bytes: Uint8Array; writtenAt: number }>();
  return {
    async put(sha256, bytes) {
      files.set(sha256, { bytes, writtenAt: Date.now() });
    },
    async get(sha256) {
      return files.get(sha256)?.bytes ?? null;
    },
    async list() {
      return [...files].map(([sha256, file]) => ({ sha256, writtenAt: file.writtenAt }));
    },
    async delete(sha256) {
      files.delete(sha256);
    },
  };
}

/**
 * How old a stored file must be before a sweep may take it. An upload writes
 * the bytes a moment before its row, so a file with no row yet may simply be
 * one that is arriving.
 */
export const ORPHAN_GRACE_MS = 10 * 60 * 1000;

/**
 * Types served inline, each recognised by its leading bytes. SVG is not here on
 * purpose: it can carry script, so it is only ever a download.
 */
const INLINE_TYPES: { type: string; matches: (bytes: Uint8Array) => boolean }[] = [
  { type: 'image/png', matches: (b) => startsWith(b, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]) },
  { type: 'image/jpeg', matches: (b) => startsWith(b, [0xff, 0xd8, 0xff]) },
  { type: 'image/gif', matches: (b) => ascii(b, 0, 6) === 'GIF87a' || ascii(b, 0, 6) === 'GIF89a' },
  { type: 'image/webp', matches: (b) => ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 4) === 'WEBP' },
  { type: 'image/avif', matches: (b) => ascii(b, 4, 4) === 'ftyp' && ['avif', 'avis'].includes(ascii(b, 8, 4)) },
  { type: 'video/webm', matches: (b) => startsWith(b, [0x1a, 0x45, 0xdf, 0xa3]) },
  {
    type: 'video/mp4',
    matches: (b) => ascii(b, 4, 4) === 'ftyp' && !['avif', 'avis', 'qt  '].includes(ascii(b, 8, 4)),
  },
  { type: 'audio/mpeg', matches: (b) => ascii(b, 0, 3) === 'ID3' || startsWith(b, [0xff, 0xfb]) },
  { type: 'audio/ogg', matches: (b) => ascii(b, 0, 4) === 'OggS' },
  { type: 'audio/wav', matches: (b) => ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 4) === 'WAVE' },
  { type: 'application/pdf', matches: (b) => ascii(b, 0, 5) === '%PDF-' },
];

export const DOWNLOAD_TYPE = 'application/octet-stream';

export interface AssetView {
  id: string;
  artifactId: string;
  contentType: string;
  bytes: number;
  filename: string | null;
  /** Shown inline by the browser, rather than downloaded. */
  inline: boolean;
  url: string;
  createdAt: string;
}

export class AssetService {
  private readonly db: Db;
  private readonly store: AssetStore;
  private readonly maxAssetBytes: number;

  constructor(options: { db: Db; store: AssetStore; maxAssetBytes: number }) {
    this.db = options.db;
    this.store = options.store;
    this.maxAssetBytes = options.maxAssetBytes;
  }

  get maxBytes(): number {
    return this.maxAssetBytes;
  }

  async upload(input: {
    artifactId: string;
    uploadedByUserId: string;
    bytes: Uint8Array;
    filename: string | null;
  }): Promise<AssetView> {
    if (input.bytes.byteLength === 0) {
      throw new ApiError('validation_failed', 'The file is empty.');
    }
    const sha256 = createHash('sha256').update(input.bytes).digest('hex');
    await this.store.put(sha256, input.bytes);

    const row: AssetRow = {
      id: newId('ast'),
      artifactId: input.artifactId,
      uploadedByUserId: input.uploadedByUserId,
      contentType: sniffType(input.bytes),
      bytes: input.bytes.byteLength,
      sha256,
      filename: cleanFilename(input.filename),
      createdAt: nowIso(),
    };
    this.db.insert(assets).values(row).run();
    return toView(row);
  }

  /** The row, for an access check against its artifact before reading bytes. */
  row(assetId: string): AssetRow {
    const row = this.db.select().from(assets).where(eq(assets.id, assetId)).get();
    if (!row) throw notFound('file');
    return row;
  }

  async bytesOf(row: AssetRow): Promise<Uint8Array> {
    const bytes = await this.store.get(row.sha256);
    // The row outlived its bytes. Say so plainly rather than serve nothing.
    if (!bytes) throw new ApiError('gone', 'This file is no longer stored on this instance.');
    return bytes;
  }

  listFor(artifactId: string): AssetView[] {
    return this.db.select().from(assets).where(eq(assets.artifactId, artifactId)).all().map(toView);
  }

  /** Bytes of every asset on artifacts this person owns, for their quota. */
  bytesOwnedBy(ownerId: string): number {
    const owned = this.db
      .select({ id: artifacts.id })
      .from(artifacts)
      .where(eq(artifacts.ownerId, ownerId))
      .all()
      .map((row) => row.id);
    if (owned.length === 0) return 0;
    return this.db
      .select()
      .from(assets)
      .where(inArray(assets.artifactId, owned))
      .all()
      .reduce((total, row) => total + row.bytes, 0);
  }

  /**
   * Deletes stored bytes that no asset row points at any more. Rows go with
   * their artifact (and an account takes its artifacts with it); the bytes are
   * shared by hash, so they can only go once nothing uses them. Returns how many
   * files were removed.
   */
  async sweepOrphans(options: { graceMs?: number; now?: number } = {}): Promise<number> {
    const cutoff = (options.now ?? Date.now()) - (options.graceMs ?? ORPHAN_GRACE_MS);
    const used = new Set(
      this.db
        .selectDistinct({ sha256: assets.sha256 })
        .from(assets)
        .all()
        .map((row) => row.sha256),
    );
    let removed = 0;
    for (const file of await this.store.list()) {
      if (used.has(file.sha256) || file.writtenAt > cutoff) continue;
      // Checked again just before deleting: an upload of the same bytes may
      // have landed its row while the list was being read.
      const stillUsed = this.db.select({ id: assets.id }).from(assets).where(eq(assets.sha256, file.sha256)).get();
      if (stillUsed) continue;
      await this.store.delete(file.sha256);
      removed += 1;
    }
    return removed;
  }

  /** True if this asset belongs to this artifact, for embedding checks. */
  belongsTo(assetId: string, artifactId: string): boolean {
    return (
      this.db
        .select()
        .from(assets)
        .where(and(eq(assets.id, assetId), eq(assets.artifactId, artifactId)))
        .get() !== undefined
    );
  }
}

export function sniffType(bytes: Uint8Array): string {
  return INLINE_TYPES.find((candidate) => candidate.matches(bytes))?.type ?? DOWNLOAD_TYPE;
}

export function assetUrl(assetId: string): string {
  return `/api/assets/${assetId}`;
}

function toView(row: AssetRow): AssetView {
  return {
    id: row.id,
    artifactId: row.artifactId,
    contentType: row.contentType,
    bytes: row.bytes,
    filename: row.filename,
    inline: row.contentType !== DOWNLOAD_TYPE,
    url: assetUrl(row.id),
    createdAt: row.createdAt,
  };
}

/**
 * The Content-Disposition header for a download. Header values must be plain
 * ASCII, so the quoted name is an ASCII stand-in and the real one, in any
 * script, goes in filename* (RFC 6266 / RFC 5987), which every browser prefers.
 */
export function contentDisposition(kind: 'inline' | 'attachment', filename: string | null): string {
  if (!filename) return kind;
  const ascii = [...filename]
    .map((char) => (char.charCodeAt(0) >= 0x20 && char.charCodeAt(0) < 0x7f && char !== '"' && char !== '\\' ? char : '_'))
    .join('');
  const encoded = encodeURIComponent(filename).replace(/['()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
  return `${kind}; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

/**
 * A filename kept only for the download's suggested name. Paths, control
 * characters and quotes are stripped, so it can never steer anything.
 */
function cleanFilename(name: string | null): string | null {
  if (!name) return null;
  const base = name.split(/[\\/]/).pop() ?? '';
  const cleaned = [...base]
    .filter((char) => char.charCodeAt(0) > 0x1f && char.charCodeAt(0) !== 0x7f && char !== '"')
    .join('')
    .trim()
    .slice(0, 200);
  return cleaned || null;
}

function startsWith(bytes: Uint8Array, prefix: number[]): boolean {
  return prefix.every((value, index) => bytes[index] === value);
}

function ascii(bytes: Uint8Array, start: number, length: number): string {
  return String.fromCharCode(...bytes.subarray(start, start + length));
}
