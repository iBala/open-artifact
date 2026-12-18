/**
 * Version history for docs: list, compare, save with a name, restore.
 *
 * Versions are recorded by the live server when a doc goes quiet, and on
 * request here. Restoring never rewrites history: it applies the old text to
 * the live doc (so everybody editing sees it) and records that as a new version.
 */

import { and, desc, eq, inArray } from 'drizzle-orm';
import { diffWords } from 'diff';
import { applyMarkdownToYDoc, docToMarkdown, sanitizeDoc, yDocToDoc } from '@open-artifact/doc';
import type { Db } from '../db/index.js';
import { artifactVersions, users } from '../db/schema.js';
import type { ArtifactService } from '../artifacts/service.js';
import type { Realtime } from '../realtime/server.js';
import type { BlobService } from '../blobs/service.js';
import { ApiError, notFound } from '../errors.js';

export interface VersionSummary {
  version: number;
  title: string;
  createdAt: string;
  /** 'publish', 'idle', 'saved', 'restore', 'agent', 'ai', or null for older rows. */
  reason: string | null;
  label: string | null;
  author: { id: string; name: string } | null;
  current: boolean;
}

export interface DiffPart {
  kind: 'same' | 'added' | 'removed';
  text: string;
}

const MAX_LABEL = 120;

export class VersionService {
  constructor(
    private readonly db: Db,
    private readonly artifacts: ArtifactService,
    private readonly realtime: Realtime,
    /** Labelled versions pin the blobs they use, so retention never expires them. */
    private readonly blobs?: Pick<BlobService, 'pinVersion'>,
  ) {}

  list(artifactId: string): VersionSummary[] {
    const current = this.artifacts.get(artifactId).version;
    const rows = this.db
      .select()
      .from(artifactVersions)
      .where(eq(artifactVersions.artifactId, artifactId))
      .orderBy(desc(artifactVersions.version))
      .all();
    const authorIds = [...new Set(rows.map((row) => row.createdByUserId).filter((id): id is string => !!id))];
    const people = new Map(
      authorIds.length
        ? this.db
            .select()
            .from(users)
            .where(inArray(users.id, authorIds))
            .all()
            .map((user) => [user.id, user.displayName ?? user.email] as const)
        : [],
    );
    return rows.map((row) => ({
      version: row.version,
      title: row.title,
      createdAt: row.createdAt,
      reason: row.reason,
      label: row.label,
      author: row.createdByUserId ? { id: row.createdByUserId, name: people.get(row.createdByUserId) ?? 'Someone' } : null,
      current: row.version === current,
    }));
  }

  content(artifactId: string, version: number): { version: number; title: string; content: string } {
    const row = this.db
      .select()
      .from(artifactVersions)
      .where(and(eq(artifactVersions.artifactId, artifactId), eq(artifactVersions.version, version)))
      .get();
    if (!row) throw notFound('version');
    return { version: row.version, title: row.title, content: row.content };
  }

  /** What changed from one version to another, word by word. */
  diff(artifactId: string, from: number, to: number): { from: number; to: number; parts: DiffPart[] } {
    const before = this.content(artifactId, from).content;
    const after = this.content(artifactId, to).content;
    const parts = diffWords(before, after).map((change) => ({
      kind: change.added ? ('added' as const) : change.removed ? ('removed' as const) : ('same' as const),
      text: change.value,
    }));
    return { from, to, parts };
  }

  /** "Save version": records the doc as it stands, with a name. */
  save(artifactId: string, userId: string, rawLabel: unknown): VersionSummary {
    const label = typeof rawLabel === 'string' ? rawLabel.trim().slice(0, MAX_LABEL) : '';
    const markdown = docToMarkdown(this.realtime.readDoc(artifactId));
    const saved = this.artifacts.writeSnapshot(artifactId, markdown, {
      version: true,
      reason: 'saved',
      createdByUserId: userId,
    });
    // Unchanged since the last version: name that one rather than duplicate it.
    if (label) {
      this.db
        .update(artifactVersions)
        .set({ label })
        .where(and(eq(artifactVersions.artifactId, artifactId), eq(artifactVersions.version, saved.version)))
        .run();
      this.blobs?.pinVersion(artifactId, saved.version);
    }
    const summary = this.list(artifactId).find((entry) => entry.version === saved.version);
    if (!summary) throw new ApiError('internal_error', 'The version was not recorded.');
    return summary;
  }

  /** Puts an old version back, for everybody, as a new version. */
  async restore(artifactId: string, version: number, userId: string): Promise<VersionSummary> {
    const old = this.content(artifactId, version);
    const before = this.artifacts.get(artifactId).version;
    // Applied and read back in one transaction on the live doc, so the version
    // recorded is exactly what everybody now sees, even with edits arriving.
    const markdown = await this.realtime.transact(artifactId, (document) => {
      applyMarkdownToYDoc(document, old.content, 'server:replace');
      return docToMarkdown(sanitizeDoc(yDocToDoc(document)).doc);
    });
    const restored = this.artifacts.writeSnapshot(artifactId, markdown, {
      version: true,
      reason: 'restore',
      createdByUserId: userId,
    });
    // Only a new version is named. Restoring what the doc already says records
    // nothing, and must not rename the version that is there.
    if (restored.version !== before) {
      this.db
        .update(artifactVersions)
        .set({ label: `Restored version ${version}` })
        .where(and(eq(artifactVersions.artifactId, artifactId), eq(artifactVersions.version, restored.version)))
        .run();
    }
    const summary = this.list(artifactId).find((entry) => entry.version === restored.version);
    if (!summary) throw new ApiError('internal_error', 'The restore was not recorded.');
    return summary;
  }
}
