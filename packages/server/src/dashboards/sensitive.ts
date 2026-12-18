/**
 * Whether a dashboard is marked sensitive (set_meta, DASHBOARDS_PRD.md §4):
 * such a dashboard is never made public, and webhooks leave its quoted text
 * out. Read synchronously from the stored live state, falling back to the
 * stored snapshot for a dashboard whose live state was never stored.
 */

import * as Y from 'yjs';
import { eq } from 'drizzle-orm';
import { yDocToStructure } from '@open-artifact/dashboard';
import type { Db } from '../db/index.js';
import { artifactYdocs, artifacts } from '../db/schema.js';
import { structureFromSnapshot } from './content.js';

export function dashboardIsSensitive(db: Db, artifactId: string): boolean {
  const artifact = db.select({ type: artifacts.type, content: artifacts.content }).from(artifacts).where(eq(artifacts.id, artifactId)).get();
  if (!artifact || artifact.type !== 'dashboard') return false;
  const stored = db.select({ state: artifactYdocs.state }).from(artifactYdocs).where(eq(artifactYdocs.artifactId, artifactId)).get();
  if (stored) {
    const document = new Y.Doc();
    try {
      Y.applyUpdate(document, new Uint8Array(stored.state));
      return yDocToStructure(document).meta.sensitive === true;
    } catch {
      // Fall through to the snapshot.
    } finally {
      document.destroy();
    }
  }
  return structureFromSnapshot(artifact.content)?.meta.sensitive === true;
}
