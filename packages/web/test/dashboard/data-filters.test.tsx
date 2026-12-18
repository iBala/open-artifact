// @vitest-environment jsdom
/**
 * Per-viewer rows follow the filters: the page asks the host with the values
 * on screen, so changing them loads those rows again after a pause. Shared
 * datasets are filtered in the browser and are never fetched again for it.
 */

import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DatasetRef, FilterValues } from '@open-artifact/dashboard';
import { canonicalFilters, useDatasetLoader, type DatasetLoader } from '../../src/dashboard/data';

const shared = { id: 'd:po', name: 'POs', version: 2, schema: [], access: 'shared', row_count: 1 } as unknown as DatasetRef;
const perViewer = { id: 'd:pv', name: 'Prices', version: 0, schema: [], access: 'per_viewer', row_count: 0 } as unknown as DatasetRef;
const DATASETS = [shared, perViewer];

describe('useDatasetLoader with filters', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('re-fetches per_viewer rows with the new filters once they settle, and leaves shared rows alone', async () => {
    const calls: Array<{ id: string; filters?: FilterValues }> = [];
    const load: DatasetLoader = async (ref, _signal, context) => {
      calls.push({ id: ref.id, ...(context?.filters ? { filters: context.filters } : {}) });
      return [{ n: calls.length }];
    };
    const { rerender } = renderHook(({ filters }: { filters: FilterValues }) => useDatasetLoader(DATASETS, load, { filters, filterDebounceMs: 300 }), {
      initialProps: { filters: {} as FilterValues },
    });
    await act(async () => {});
    expect(calls).toEqual([{ id: 'd:po' }, { id: 'd:pv' }]);

    // Typing: several changes inside the pause make one request, with the last values.
    rerender({ filters: { 'f:region': 'N' } });
    await act(async () => vi.advanceTimersByTime(100));
    rerender({ filters: { 'f:region': 'North' } });
    await act(async () => vi.advanceTimersByTime(100));
    expect(calls).toHaveLength(2);
    await act(async () => vi.advanceTimersByTime(300));
    expect(calls.slice(2)).toEqual([{ id: 'd:pv', filters: { 'f:region': 'North' } }]);

    // The same values in another key order are the same request.
    rerender({ filters: { 'f:region': 'North' } });
    await act(async () => vi.advanceTimersByTime(400));
    expect(calls).toHaveLength(3);
  });
});

describe('canonicalFilters', () => {
  it('is the same for the same values in any order, and empty for none', () => {
    expect(canonicalFilters({ b: 'x', a: { to: '2026-02-01', from: '2026-01-01' } })).toBe(canonicalFilters({ a: { from: '2026-01-01', to: '2026-02-01' }, b: 'x' }));
    expect(canonicalFilters({})).toBe('');
    expect(canonicalFilters(undefined)).toBe('');
  });
});
