/**
 * Where widget values are computed: the worker client (rows sent once per
 * version, failover to the main thread) and the sync fallback, plus the
 * PRD §8 budget: a filter change recomputes every widget of a 10,000-row
 * dashboard in well under 100 ms.
 */

import { describe, expect, it } from 'vitest';
import { computeAll, type ComputeRequest } from '../../src/dashboard/compute/compute-all';
import { createComputeClient, createSyncClient, createWorkerClient } from '../../src/dashboard/compute/client';
import type { FromWorker, ToWorker } from '../../src/dashboard/compute/protocol';
import { purchaseOrderDashboard } from '../../src/dashboard/dev/fixture';

const NOW = '2026-12-17T10:00:00Z';

function requestFor(structure: ReturnType<typeof purchaseOrderDashboard>['structure'], values = {}): ComputeRequest {
  return { widgets: structure.widgets, datasets: structure.datasets, filters: structure.filters, values, now: NOW };
}

/** A stand-in Worker that runs the real worker logic in the same thread, asynchronously. */
class FakeWorker {
  onmessage: ((e: MessageEvent<FromWorker>) => void) | null = null;
  onerror: ((e: ErrorEvent) => void) | null = null;
  posted: ToWorker[] = [];
  terminated = false;
  fail = false;
  private data: Record<string, unknown[]> = {};
  postMessage(message: ToWorker) {
    this.posted.push(message);
    if (message.type === 'data') this.data[message.dataset] = message.rows;
    if (message.type === 'drop') delete this.data[message.dataset];
    if (message.type === 'compute') {
      queueMicrotask(() => {
        if (this.fail) return this.onerror?.({ preventDefault() {} } as ErrorEvent);
        const r = computeAll(message.request, this.data as never);
        this.onmessage?.({ data: { type: 'result', id: message.id, ...r } } as MessageEvent<FromWorker>);
      });
    }
  }
  terminate() {
    this.terminated = true;
  }
}

describe('compute clients', () => {
  const { structure, rows } = purchaseOrderDashboard(500);

  it('falls back to the main thread where there is no Worker (tests, old browsers)', async () => {
    const client = createComputeClient();
    expect(client.kind).toBe('sync');
    const { values } = await client.compute(requestFor(structure), { 'd:po': rows });
    expect(values['w:open_value']?.kind).toBe('kpi');
  });

  it('the worker client sends rows once per dataset version, and the same answers as the sync client', async () => {
    const fake = new FakeWorker();
    const client = createWorkerClient(fake as unknown as Worker);
    const data = { 'd:po': rows };
    const a = await client.compute(requestFor(structure), data);
    const b = await client.compute(requestFor(structure, { 'f:region': ['North'] }), data);
    expect(fake.posted.filter((m) => m.type === 'data')).toHaveLength(1);
    expect(fake.posted.filter((m) => m.type === 'compute')).toHaveLength(2);
    const sync = await createSyncClient().compute(requestFor(structure, { 'f:region': ['North'] }), data);
    expect(b.values).toEqual(sync.values);
    expect(a.values['w:totals']).not.toEqual(b.values['w:totals']);
    // A new version of the rows is sent again; a dataset that left is dropped.
    await client.compute(requestFor(structure), { 'd:po': rows.slice(0, 10) });
    expect(fake.posted.filter((m) => m.type === 'data')).toHaveLength(2);
    await client.compute(requestFor(structure), {});
    expect(fake.posted.some((m) => m.type === 'drop')).toBe(true);
  });

  it('answers on the main thread when the worker fails', async () => {
    const fake = new FakeWorker();
    fake.fail = true;
    const client = createWorkerClient(fake as unknown as Worker);
    const { values } = await client.compute(requestFor(structure), { 'd:po': rows });
    expect(values['w:open_value']?.kind).toBe('kpi');
    expect(fake.terminated).toBe(true);
    expect(client.kind).toBe('sync');
  });
});

describe('speed (PRD §8: a filter change re-renders in under 100 ms for 10,000 rows)', () => {
  it('computes every widget of a 10,000-row dashboard well inside the budget', () => {
    const { structure, rows } = purchaseOrderDashboard(10_000);
    const data = { 'd:po': rows };
    computeAll(requestFor(structure), data); // warm up
    const sets = [{}, { 'f:region': ['North', 'East'] }, { 'f:status': 'open', 'f:date': { preset: 'last_90_days' } }, { 'f:supplier': 'acme', 'f:value': { min: 100_000 } }];
    const samples: number[] = [];
    for (let round = 0; round < 3; round++) for (const values of sets) samples.push(computeAll(requestFor(structure, values), data).ms);
    const sorted = [...samples].sort((a, b) => a - b);
    const median = sorted[Math.floor(sorted.length / 2)]!;
    console.info(`[dashboard bench] ${structure.widgets.length} widgets over 10,000 rows: median ${median.toFixed(1)} ms, worst ${sorted.at(-1)!.toFixed(1)} ms`);
    // The median, so a busy CI machine doesn't make this flaky; the worst case is logged.
    expect(median).toBeLessThan(100);
  });
});
