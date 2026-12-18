import { describe, it, expect } from 'vitest';
import * as Y from 'yjs';
import {
  GUIDE_EXAMPLE,
  emptyDashboard,
  planOps,
  structureToYDoc,
  writeStructure,
  yDocToStructure,
  type DashboardStructure,
} from '@open-artifact/dashboard';
import { dashboardDriver } from '../src/types/dashboard-driver.js';
import { driverFor, isLive, registeredTypes } from '../src/types/registry.js';
import { dashboardSnapshot, stableStructure, structureFromSnapshot } from '../src/dashboards/content.js';
import { datasetRefId, datasetRetention } from '../src/dashboards/datasets.js';
import type { BlobRefRow } from '../src/db/schema.js';

/**
 * The dashboard driver and the pure parts around it: the text snapshot, the
 * live guard, anchors, and the dataset retention policy (F5).
 */

const AUTHOR = { id: 'usr_1', kind: 'user' as const, name: 'Ann' };

function example(): DashboardStructure {
  const result = planOps(emptyDashboard('Purchasing'), GUIDE_EXAMPLE, { mode: 'direct', author: AUTHOR });
  expect(result.ok, JSON.stringify(result.errors)).toBe(true);
  return result.structure;
}

describe('the dashboard driver', () => {
  it('is registered as a live type with ops, widget and datum anchors, and no generic exports', () => {
    expect(registeredTypes()).toContain('dashboard');
    expect(isLive('dashboard')).toBe(true);
    const driver = driverFor('dashboard');
    expect(driver.ops).toBeDefined();
    expect(driver.liveDoc?.guardsEditors).toBe(true);
    expect(driver.anchors.kinds).toEqual(['document', 'widget', 'datum']);
    expect(driver.exports).toEqual([]);
    expect(driver.pages).toBe(false);
  });

  it('round-trips the structure through its snapshot, leaving out what a refresh changes', () => {
    const structure = example();
    const snapshot = dashboardSnapshot(structure);
    expect(snapshot.startsWith('# Purchasing')).toBe(true);
    expect(snapshot).toContain('- Open PO value');
    expect(snapshot).not.toContain('"row_count"');
    const back = structureFromSnapshot(snapshot)!;
    expect(back.widgets.map((w) => w.id)).toEqual(structure.widgets.map((w) => w.id));
    expect(back.datasets[0]).toMatchObject({ id: 'd:po', version: 0, row_count: 0 });
    // A refresh (new pointer) leaves the snapshot as it was.
    const refreshed = JSON.parse(JSON.stringify(structure)) as DashboardStructure;
    refreshed.datasets[0]!.version = 7;
    refreshed.datasets[0]!.row_count = 99;
    refreshed.datasets[0]!.as_of = '2027-01-01T00:00:00.000Z';
    expect(dashboardSnapshot(refreshed)).toBe(snapshot);
    expect(stableStructure(refreshed)).toEqual(stableStructure(structure));
  });

  it('keeps a text widget that holds backticks inside the fence', () => {
    const result = planOps(
      emptyDashboard('Notes'),
      [{ op: 'add_widget', id: 'w:t', type: 'text', props: { markdown: 'Run:\n\n````\ncode\n````' } }],
      { mode: 'direct', author: AUTHOR },
    );
    expect(result.ok, JSON.stringify(result.errors)).toBe(true);
    const back = structureFromSnapshot(dashboardSnapshot(result.structure))!;
    expect((back.widgets[0]!.props as { markdown: string }).markdown).toContain('````\ncode');
  });

  it('seeds from a snapshot, or from a bare title', () => {
    const live = dashboardDriver.liveDoc!;
    const seeded = live.seed(dashboardSnapshot(example()));
    expect(yDocToStructure(seeded).widgets).toHaveLength(3);
    expect(yDocToStructure(live.seed('# Just a title')).title).toBe('Just a title');
  });

  it('settles to the snapshot and the widget ids comments can hang on', () => {
    const document = structureToYDoc(example());
    const settled = dashboardDriver.liveDoc!.settle(document);
    expect(settled.anchorTargets).toEqual(new Set(['w:open_value', 'w:by_month', 'w:orders']));
    expect(settled.dropped).toBeNull();
    expect(settled.snapshot).toBe(dashboardSnapshot(example()));
  });

  it('replacing the snapshot never repoints datasets', () => {
    const structure = example();
    const document = structureToYDoc(structure);
    const other = JSON.parse(JSON.stringify(structure)) as DashboardStructure;
    other.title = 'Renamed';
    other.datasets = [];
    dashboardDriver.liveDoc!.replace(document, dashboardSnapshot(other));
    const after = yDocToStructure(document);
    expect(after.title).toBe('Renamed');
    expect(after.datasets.map((d) => d.id)).toEqual(['d:po']);
  });

  it('lets an editor change widgets live but not datasets, and a commenter nothing', () => {
    const live = dashboardDriver.liveDoc!;
    const before = structureToYDoc(example());
    const edit = (change: (s: DashboardStructure) => void) => {
      const copy = new Y.Doc();
      Y.applyUpdate(copy, Y.encodeStateAsUpdate(before));
      const vector = Y.encodeStateVector(copy);
      const next = yDocToStructure(copy);
      change(next);
      writeStructure(copy, next);
      return Y.encodeStateAsUpdate(copy, vector);
    };
    const retitle = edit((s) => {
      s.widgets[0]!.title = 'Open value';
    });
    const repoint = edit((s) => {
      s.datasets[0]!.version = 42;
    });
    expect(live.guard(before, retitle, { id: 'u', name: 'U', role: 'editor' })).toBeNull();
    expect(live.guard(before, repoint, { id: 'u', name: 'U', role: 'editor' })).toMatch(/Datasets change only through data operations/);
    expect(live.guard(before, retitle, { id: 'u', name: 'U', role: 'commenter' })).toMatch(/cannot change/);
  });

  it('lets agents push data directly, but nothing else', () => {
    const ops = dashboardDriver.ops!;
    expect(ops.agentMayApplyDirectly!([{ op: 'put_dataset', dataset: 'd:a', rows: [] }, { op: 'append_rows' }])).toBe(true);
    expect(ops.agentMayApplyDirectly!([{ op: 'put_dataset' }, { op: 'rename', title: 'x' }])).toBe(false);
    expect(ops.agentMayApplyDirectly!([])).toBe(false);
  });

  it('checks op shapes with teaching errors', () => {
    const errors = dashboardDriver.ops!.validate([{ op: 'add_widgit', type: 'kpi' }]);
    expect(errors[0]).toMatchObject({ index: 0, rule: 'unknown_op' });
    expect(errors[0]!.message).toContain('add_widget');
  });

  it('applies a batch without rows straight to a Y.Doc', () => {
    const document = structureToYDoc(example());
    const outcome = dashboardDriver.ops!.apply(document, [{ op: 'rename', title: 'Buying' }], {
      mode: 'direct',
      author: AUTHOR,
    });
    expect(outcome.ok).toBe(true);
    expect(yDocToStructure(document).title).toBe('Buying');
  });
});

describe('dataset retention (F5)', () => {
  let n = 0;
  const ref = (datasetVersion: number, artifactVersion: number, pinned = 0): BlobRefRow => ({
    id: `r${(n += 1)}`,
    blobSha256: `sha${datasetVersion}`,
    artifactId: 'art',
    kind: 'dataset',
    refId: datasetRefId('d:po', datasetVersion),
    version: artifactVersion,
    pinned,
    createdAt: '2026-01-01T00:00:00.000Z',
  });

  it('keeps the last 10 versions, what the current version shows, and labelled versions', () => {
    const policy = datasetRetention(10);
    const refs = [
      ref(1, 1), // shown by version 1, which is labelled
      ref(2, 2), // shown by version 2: expires
      ...Array.from({ length: 10 }, (_, i) => ref(3 + i, 3)), // 3..12 at version 3
      ref(12, 4), // shown by the current version
    ];
    const kept = policy(refs, { currentVersion: 4, labelledVersions: new Set([1]) });
    const keptVersions = refs.filter((r) => kept.has(r.id)).map((r) => `${r.refId}@av${r.version}`);
    expect(keptVersions).toContain('d:po@1@av1');
    expect(keptVersions).not.toContain('d:po@2@av2');
    expect(keptVersions.filter((v) => v.endsWith('@av3'))).toHaveLength(10);
    expect(keptVersions).toContain('d:po@12@av4');
  });

  it('does not keep every refresh made while one version was current', () => {
    const policy = datasetRetention(3);
    const refs = Array.from({ length: 8 }, (_, i) => ref(i + 1, 5));
    const kept = policy(refs, { currentVersion: 5, labelledVersions: new Set() });
    expect(refs.filter((r) => kept.has(r.id)).map((r) => r.refId)).toEqual(['d:po@6', 'd:po@7', 'd:po@8']);
  });

  it('a pinned version keeps what it showed, not every refresh made under it', () => {
    const policy = datasetRetention(1);
    const refs = [ref(1, 1, 1), ref(2, 1, 1), ref(3, 2)];
    const kept = policy(refs, { currentVersion: 2, labelledVersions: new Set() });
    expect(refs.filter((r) => kept.has(r.id)).map((r) => r.refId)).toEqual(['d:po@2', 'd:po@3']);
  });
});
