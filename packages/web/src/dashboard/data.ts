/**
 * Loading dataset rows for the viewer. The view never fetches: the page hands
 * it rows, or a loader, and this hook keeps one promise per dataset version.
 *
 * Per-viewer datasets (§1, §5) have no stored rows; the loader is where the
 * page fetches them for this person through the pull protocol. Shared
 * datasets come from their immutable blob at {id, version}.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { DataMap, FilterValues, Row } from '@open-artifact/dashboard/engine';
import type { DatasetRef } from '@open-artifact/dashboard';

/** Why a dataset could not be shown (see page/rows.ts): a widget words each one differently. */
export type DatasetProblemKind = 'per_viewer' | 'expired' | 'denied' | 'signin' | 'failed';
const PROBLEM_KINDS: ReadonlySet<string> = new Set(['per_viewer', 'expired', 'denied', 'signin', 'failed']);

export type DatasetStatus =
  | { state: 'loading' }
  /** note: rows that came with a caveat, e.g. "Couldn't refresh: …" over the last rows kept. */
  | { state: 'ready'; asOf?: string; note?: string }
  | { state: 'error'; message: string; retry?: () => void; kind?: DatasetProblemKind };

/** Rows, or rows with their own as-of time and a caveat (per-viewer rows fetched just now). */
export interface LoadedRows {
  rows: Row[];
  asOf?: string;
  note?: string;
}

/** What a load is for: the filter values a per_viewer dataset's host is sent. */
export interface LoadContext {
  filters?: FilterValues;
}

export type DatasetLoader = (ref: DatasetRef, signal: AbortSignal, context?: LoadContext) => Promise<Row[] | LoadedRows>;

export interface DatasetLoaderOptions {
  /**
   * The viewer's filter values. Per-viewer rows are asked for with them (the
   * host may narrow its answer), so changing them loads those rows again,
   * after a pause; shared datasets are filtered in the browser and never re-fetched.
   */
  filters?: FilterValues;
  /** The pause before changed filters re-fetch per-viewer rows. Default 400 ms. */
  filterDebounceMs?: number;
}

const FILTER_DEBOUNCE_MS = 400;

/** The same JSON for the same values, whatever order their keys were set in. */
export function canonicalFilters(values: FilterValues | undefined): string {
  if (!values) return '';
  const sort = (value: unknown): unknown =>
    Array.isArray(value)
      ? value.map(sort)
      : value && typeof value === 'object'
        ? Object.fromEntries(Object.keys(value as object).sort().map((key) => [key, sort((value as Record<string, unknown>)[key])]))
        : value;
  const sorted = sort(values) as Record<string, unknown>;
  return Object.keys(sorted).length ? JSON.stringify(sorted) : '';
}

/** A value that follows another after it has stopped changing for `ms`. */
function useSettled(value: string, ms: number): string {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    if (value === settled) return;
    const timer = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(timer);
  }, [value, settled, ms]);
  return settled;
}

export interface DatasetState {
  data: DataMap;
  status: Record<string, DatasetStatus>;
  /** Load one dataset again (per-viewer rows after Refresh; shared ones change version instead). */
  reload: (datasetId: string) => void;
}

/**
 * The key that changes when a dataset's rows do. Per-viewer datasets have no
 * version of their own; their rows also follow the filters they were asked with.
 */
const versionKey = (ref: DatasetRef, filters: string) =>
  `${ref.id}@${ref.version}:${ref.access}:${ref.as_of ?? ''}${ref.access === 'per_viewer' && filters ? `:${filters}` : ''}`;

export function useDatasetLoader(datasets: DatasetRef[], load: DatasetLoader, options: DatasetLoaderOptions = {}): DatasetState {
  const [state, setState] = useState<Omit<DatasetState, 'reload'>>({ data: {}, status: {} });
  /** Version keys asked for, and those whose rows arrived. */
  const loaded = useRef(new Map<string, string>());
  const ready = useRef(new Map<string, string>());
  const loader = useRef(load);
  loader.current = load;
  const [attempt, setAttempt] = useState(0);

  const filters = useSettled(canonicalFilters(options.filters), options.filterDebounceMs ?? FILTER_DEBOUNCE_MS);
  const wanted = useMemo(() => datasets.map((d) => [d, versionKey(d, filters)] as const), [datasets, filters]);
  const signature = wanted.map(([, k]) => k).join('|');

  useEffect(() => {
    const controller = new AbortController();
    const ids = new Set(wanted.map(([d]) => d.id));
    // Forget datasets that left the dashboard.
    setState((s) => {
      const data = { ...s.data };
      const status = { ...s.status };
      let changed = false;
      for (const id of Object.keys(data)) if (!ids.has(id)) {
        delete data[id];
        delete status[id];
        loaded.current.delete(id);
        ready.current.delete(id);
        changed = true;
      }
      return changed ? { data, status } : s;
    });
    for (const [ref, key] of wanted) {
      if (loaded.current.get(ref.id) === key) continue;
      loaded.current.set(ref.id, key);
      setState((s) => ({ data: s.data, status: { ...s.status, [ref.id]: { state: 'loading' } } }));
      const context: LoadContext = ref.access === 'per_viewer' && filters ? { filters: JSON.parse(filters) as FilterValues } : {};
      loader.current(ref, controller.signal, context).then(
        (loadedRows) => {
          if (controller.signal.aborted) return;
          ready.current.set(ref.id, key);
          const loaded: LoadedRows = Array.isArray(loadedRows) ? { rows: loadedRows } : loadedRows;
          const asOf = loaded.asOf ?? ref.as_of;
          const ready_: DatasetStatus = { state: 'ready', ...(asOf ? { asOf } : {}), ...(loaded.note ? { note: loaded.note } : {}) };
          setState((s) => ({ data: { ...s.data, [ref.id]: loaded.rows }, status: { ...s.status, [ref.id]: ready_ } }));
        },
        (error: unknown) => {
          if (controller.signal.aborted) return;
          loaded.current.delete(ref.id);
          const message = error instanceof Error ? error.message : String(error);
          // A loader may say why (see page/rows.ts): per-viewer rows still to come, or expired data.
          const kind = (error as { kind?: unknown } | null)?.kind;
          const known: { kind?: DatasetProblemKind } = typeof kind === 'string' && PROBLEM_KINDS.has(kind) ? { kind: kind as DatasetProblemKind } : {};
          setState((s) => ({ data: s.data, status: { ...s.status, [ref.id]: { state: 'error', message, retry: () => setAttempt((n) => n + 1), ...known } } }));
        },
      );
    }
    return () => {
      controller.abort();
      // An aborted load must start again next time.
      for (const [ref, key] of wanted) if (loaded.current.get(ref.id) === key && ready.current.get(ref.id) !== key) loaded.current.delete(ref.id);
    };
  }, [signature, attempt]); // `wanted` changes exactly when `signature` does.

  const reload = useCallback((datasetId: string) => {
    loaded.current.delete(datasetId);
    ready.current.delete(datasetId);
    setAttempt((n) => n + 1);
  }, []);
  return useMemo(() => ({ ...state, reload }), [state, reload]);
}
