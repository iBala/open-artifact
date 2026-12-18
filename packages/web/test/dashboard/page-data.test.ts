/**
 * The dashboard page's data wiring: the rows loader (version-pinned,
 * immutable, cached by URL; per_viewer and expired data named, not failed),
 * the light Y.Doc reader the viewer uses instead of the package's Zod reader,
 * and sending ops with base_revision (retrying after somebody else's change).
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { planOps, structureToYDoc, writeStructure, yDocToStructure, emptyDashboard, type DashboardStructure, type DatasetRef } from '@open-artifact/dashboard';
import { ApiError } from '../../src/api';
import { purchaseOrderDashboard } from '../../src/dashboard/dev/fixture';
import { clearRowsCache, createRowsLoader, setViewerRowsLoader, type DatasetLoadError } from '../../src/dashboard/page/rows';
import { readStructure, hasStructure } from '../../src/dashboard/page/read-structure';
import { OpsRejected, postOps, toRejected } from '../../src/dashboard/page/post-ops';
import { textSources } from '../../src/dashboard/page/useServerMarkdown';

const author = { id: 'u:t', kind: 'user' as const, name: 'T' };

function ref(partial: Partial<DatasetRef> = {}): DatasetRef {
  return { id: 'd:po', name: 'POs', version: 3, schema: [{ key: 'n', type: 'number' }], access: 'shared', row_count: 2, ...partial } as DatasetRef;
}

function json(body: unknown, init: ResponseInit = {}) {
  return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json', ETag: '"abc"' }, ...init });
}

describe('rows loader', () => {
  const fetchMock = vi.fn<typeof fetch>();
  beforeEach(() => {
    clearRowsCache();
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    setViewerRowsLoader(null);
  });

  it('fetches a dataset by version from the rows endpoint, once per version', async () => {
    fetchMock.mockResolvedValue(json({ schema: [], rows: [{ n: 1 }, { n: 2 }] }));
    const load = createRowsLoader('art1');
    const signal = new AbortController().signal;
    expect(await load(ref(), signal)).toEqual([{ n: 1 }, { n: 2 }]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0]![0])).toBe('/api/v1/dashboards/art1/datasets/d%3Apo?version=3');
    // The same version again (a retry, another loader, an embed): immutable, so no request.
    expect(await createRowsLoader('art1')(ref(), signal)).toEqual([{ n: 1 }, { n: 2 }]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    // A new version is a new URL.
    fetchMock.mockResolvedValue(json({ schema: [], rows: [{ n: 9 }] }));
    expect(await load(ref({ version: 4 }), signal)).toEqual([{ n: 9 }]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('has nothing to fetch for version 0', async () => {
    expect(await createRowsLoader('art1')(ref({ version: 0 }), new AbortController().signal)).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('fetches a per_viewer dataset from the viewer endpoint every time, never from the shared cache', async () => {
    fetchMock.mockImplementation(async () => json({ dataset: 'd:po', access: 'per_viewer', schema: [], rows: [{ n: 5 }], row_count: 1, as_of: '2026-12-18T08:00:00Z', fetched_at: '', cached: false }));
    const load = createRowsLoader('art1');
    const pv = ref({ access: 'per_viewer', version: 0 });
    expect(await load(pv, new AbortController().signal)).toEqual({ rows: [{ n: 5 }], asOf: '2026-12-18T08:00:00Z' });
    await load(pv, new AbortController().signal);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(String(fetchMock.mock.calls[0]![0])).toBe('/api/v1/dashboards/art1/datasets/d%3Apo/viewer');
    expect(fetchMock.mock.calls[0]![1]).toMatchObject({ cache: 'no-store' });
  });

  it('sends the filter values with a per_viewer fetch, and never with a shared one', async () => {
    fetchMock.mockImplementation(async () => json({ rows: [{ n: 5 }] }));
    const load = createRowsLoader('art1');
    await load(ref({ access: 'per_viewer', version: 0 }), new AbortController().signal, { filters: { 'f:region': 'North' } });
    expect(String(fetchMock.mock.calls[0]![0])).toBe(
      `/api/v1/dashboards/art1/datasets/d%3Apo/viewer?filters=${encodeURIComponent(JSON.stringify({ 'f:region': 'North' }))}`,
    );
    await load(ref({ version: 7 }), new AbortController().signal, { filters: { 'f:region': 'North' } });
    expect(String(fetchMock.mock.calls[1]![0])).toBe('/api/v1/dashboards/art1/datasets/d%3Apo?version=7');
  });

  it('keeps stale per-viewer rows and says the refresh failed', async () => {
    fetchMock.mockResolvedValueOnce(json({ rows: [{ n: 1 }], as_of: 'x', stale: true, refresh_error: { code: 'refresh_failed', message: "Couldn't refresh: ERP did not answer in 15 s." } }));
    const loaded = await createRowsLoader('art1')(ref({ access: 'per_viewer', version: 0 }), new AbortController().signal);
    expect(loaded).toMatchObject({ rows: [{ n: 1 }], note: "Couldn't refresh: ERP did not answer in 15 s." });
  });

  it('names a viewer the host does not know (403), and one who must sign in (401)', async () => {
    const pv = ref({ access: 'per_viewer', version: 0 });
    fetchMock.mockResolvedValueOnce(json({ error: { code: 'forbidden', message: 'ERP does not know you: open this dashboard from ERP.', details: { reason: 'viewer_not_from_host' } } }, { status: 403 }));
    const denied = await createRowsLoader('a')(pv, new AbortController().signal).catch((e: unknown) => e);
    expect(denied).toMatchObject({ kind: 'denied', message: 'ERP does not know you: open this dashboard from ERP.' });
    fetchMock.mockResolvedValueOnce(json({ error: { code: 'unauthenticated', message: 'Sign in' } }, { status: 401 }));
    const signin = await createRowsLoader('a')(pv, new AbortController().signal).catch((e: unknown) => e);
    expect((signin as DatasetLoadError).kind).toBe('signin');
  });

  it('lets the per-viewer fetch be replaced', async () => {
    const hook = vi.fn(async () => [{ n: 7 }]);
    setViewerRowsLoader(hook);
    expect(await createRowsLoader('art1')(ref({ access: 'per_viewer', version: 0 }), new AbortController().signal)).toEqual([{ n: 7 }]);
    expect(hook).toHaveBeenCalledWith(expect.objectContaining({ artifactId: 'art1', dataset: expect.objectContaining({ id: 'd:po' }) }));
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('turns 409 per_viewer_dataset and 410 dataset_expired into named problems', async () => {
    fetchMock.mockResolvedValueOnce(json({ error: { code: 'per_viewer_dataset', message: 'x' } }, { status: 409 }));
    const a = await createRowsLoader('a')(ref(), new AbortController().signal).catch((e: unknown) => e);
    expect((a as DatasetLoadError).kind).toBe('per_viewer');

    const message = "d:po version 3: This version's data has expired. Refresh to load current data.";
    fetchMock.mockResolvedValueOnce(json({ error: { code: 'dataset_expired', message } }, { status: 410 }));
    const b = await createRowsLoader('b')(ref(), new AbortController().signal).catch((e: unknown) => e);
    expect((b as DatasetLoadError).kind).toBe('expired');
    expect((b as DatasetLoadError).message).toBe(message);

    fetchMock.mockResolvedValueOnce(json({ error: { code: 'not_found', message: 'gone' } }, { status: 404 }));
    const c = await createRowsLoader('c')(ref(), new AbortController().signal).catch((e: unknown) => e);
    expect((c as DatasetLoadError).kind).toBe('failed');
    // A failure is not cached: the next try asks again.
    fetchMock.mockResolvedValueOnce(json({ rows: [{ n: 1 }] }));
    expect(await createRowsLoader('c')(ref(), new AbortController().signal)).toEqual([{ n: 1 }]);
  });
});

describe('the light Y.Doc reader', () => {
  const cases: Array<[string, DashboardStructure]> = [
    ['the fixture', purchaseOrderDashboard(50).structure],
    ['an empty dashboard', emptyDashboard('Blank')],
  ];

  it.each(cases)('reads %s exactly as the package does', (_name, structure) => {
    const ydoc = structureToYDoc(structure);
    expect(readStructure(ydoc)).toEqual(yDocToStructure(ydoc));
  });

  it('follows edits: after ops are written, both readers still agree', () => {
    const { structure } = purchaseOrderDashboard(50);
    const ydoc = structureToYDoc(structure);
    const result = planOps(
      structure,
      [
        { op: 'add_widget', id: 'w:extra_note', type: 'text', layout: { x: 0, y: 30, w: 6, h: 2 }, props: { markdown: 'Hi' } },
        { op: 'rename', title: 'Renamed' },
        { op: 'set_meta', sensitive: true },
      ],
      { mode: 'direct', author },
    );
    expect(result.errors).toEqual([]);
    writeStructure(ydoc, result.structure);
    expect(readStructure(ydoc)).toEqual(yDocToStructure(ydoc));
    expect(readStructure(ydoc).title).toBe('Renamed');
    expect(readStructure(ydoc).meta.sensitive).toBe(true);
  });

  it('knows an empty Y.Doc is still loading', () => {
    expect(hasStructure(new Y.Doc())).toBe(false);
    expect(hasStructure(structureToYDoc(emptyDashboard('x')))).toBe(true);
  });

  it('lists the Markdown sources a page needs rendered', () => {
    const { structure } = purchaseOrderDashboard(10);
    const sources = textSources(structure);
    expect(sources.length).toBeGreaterThan(0);
    expect(textSources(null)).toEqual([]);
  });
});

describe('posting ops', () => {
  it('sends the batch direct, with the revision the browser shows', async () => {
    const send = vi.fn(async () => ({ ok: true as const, revision: 'r2', applied: 1, created: [], summary: [], broken_widgets: [], warnings: [] }));
    await postOps([{ op: 'rename', title: 'X' }], { send, revision: () => 'r1', nextChange: async () => undefined });
    expect(send).toHaveBeenCalledWith({ ops: [{ op: 'rename', title: 'X' }], base_revision: 'r1', mode: 'direct' });
  });

  it('after a version conflict, waits for the other change, checks the batch again and resends against the new revision', async () => {
    let revision = 'r1';
    const send = vi
      .fn()
      .mockRejectedValueOnce(new ApiError(409, { code: 'version_conflict', message: 'stale' }))
      .mockResolvedValueOnce({ ok: true, revision: 'r3' });
    const nextChange = vi.fn(async () => {
      revision = 'r2';
    });
    const recheck = vi.fn(() => null);
    await postOps([{ op: 'rename', title: 'X' }], { send, revision: () => revision, nextChange, recheck });
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[1]![0]).toMatchObject({ base_revision: 'r2' });
    expect(nextChange).toHaveBeenCalledTimes(1);
    expect(recheck).toHaveBeenCalledTimes(1);
  });

  it('stops when the batch no longer applies to what changed', async () => {
    const send = vi.fn().mockRejectedValue(new ApiError(409, { code: 'version_conflict', message: 'stale' }));
    const error = await postOps([{ op: 'delete_widget', id: 'w:gone' }], {
      send,
      revision: () => 'r',
      nextChange: async () => undefined,
      recheck: () => [{ index: 0, rule: 'not_found', message: 'w:gone is not a widget of this dashboard.' }],
    }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(OpsRejected);
    expect((error as OpsRejected).errors[0]!.message).toMatch(/w:gone/);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("passes the server's teaching errors through for the editor to show", () => {
    const rejected = toRejected(
      new ApiError(400, {
        code: 'validation_failed',
        message: 'Nothing was changed.',
        details: { errors: [{ index: 0, rule: 'unknown_column', message: 'w:k3 (bar): y_keys[1] "total_valu" is not a column of d:po; did you mean "total_value"?' }] },
      }),
    );
    expect(rejected.errors).toEqual([{ index: 0, rule: 'unknown_column', message: 'w:k3 (bar): y_keys[1] "total_valu" is not a column of d:po; did you mean "total_value"?' }]);
    expect(toRejected(new TypeError('Failed to fetch')).errors[0]!.rule).toBe('network');
  });
});
