/**
 * Loading a dashboard's rows for the page (the DatasetLoader that
 * useDatasetLoader calls).
 *
 * Shared datasets come from the rows endpoint pinned to a version:
 * GET /api/v1/dashboards/:id/datasets/:datasetId?version=N. A version never
 * changes, so the server marks it immutable with the blob's hash as its ETag,
 * and this module keeps what it fetched by URL: opening the same version again
 * (another tab of the page, a retry, an embed of the same dashboard) costs no
 * request at all, and the browser's HTTP cache covers a reload.
 *
 * Per-viewer datasets (§1, §5) are never stored. Their rows come from
 * GET .../datasets/:datasetId/viewer, which asks the dataset's host app for
 * this person's rows (or serves them from the server's memory while fresh).
 * Those answers are personal: fetched with cache: 'no-store' and never kept in
 * this module's cache. setViewerRowsLoader replaces the fetch (tests, or a
 * host-side pull later).
 */

import { appFetch } from '../../transport';
import type { FilterValues, Row } from '@open-artifact/dashboard/engine';
import type { DatasetRef } from '@open-artifact/dashboard';
import type { DatasetLoader, LoadedRows } from '../data';
import { dashboardApi } from './api';

export type DatasetProblem = 'per_viewer' | 'expired' | 'denied' | 'signin';

/** A dataset that could not be loaded, and why, so the widget can say so plainly. */
export class DatasetLoadError extends Error {
  constructor(
    message: string,
    readonly kind: DatasetProblem | 'failed',
  ) {
    super(message);
    this.name = 'DatasetLoadError';
  }
}

export const PER_VIEWER_PLACEHOLDER = 'Loads with your own data';
export const EXPIRED_MESSAGE = "This version's data has expired. Refresh to load current data.";

/** Rows of a per_viewer dataset for the person looking. The default fetches the viewer endpoint. */
export type ViewerRowsLoader = (input: { artifactId: string; dataset: DatasetRef; signal: AbortSignal; filters?: FilterValues }) => Promise<Row[] | LoadedRows>;

let viewerRows: ViewerRowsLoader | null = null;

/** Replaces how per-viewer rows are fetched. Pass null to go back to the viewer endpoint. */
export function setViewerRowsLoader(loader: ViewerRowsLoader | null): void {
  viewerRows = loader;
}

interface Cached {
  etag: string | null;
  rows: Row[];
}

/** Fetched versions, by URL. Immutable, so they never need checking again. */
const cache = new Map<string, Promise<Cached>>();
const CACHE_LIMIT = 40;

/** For tests. */
export function clearRowsCache(): void {
  cache.clear();
}

interface ViewerAnswer {
  rows?: Row[];
  as_of?: string;
  stale?: boolean;
  refresh_error?: { code?: string; message?: string };
}

/**
 * GET .../viewer: this person's rows, never cached by anyone but the server's
 * memory. The filter values go to the host, which may narrow its answer.
 */
export async function fetchViewerRows(artifactId: string, dataset: DatasetRef, signal: AbortSignal, filters?: FilterValues): Promise<LoadedRows> {
  const response = await appFetch(dashboardApi.viewerUrl(artifactId, dataset.id, filters), { cache: 'no-store', signal });
  if (!response.ok) {
    let message = `Your data could not be loaded (${response.status}).`;
    let reason = '';
    try {
      const body = (await response.json()) as { error?: { message?: string; details?: { reason?: string } } };
      if (body.error?.message) message = body.error.message;
      reason = body.error?.details?.reason ?? '';
    } catch {
      // No JSON body: the status says enough.
    }
    if (response.status === 401) throw new DatasetLoadError('This data is personal to each viewer, so it loads once you sign in.', 'signin');
    if (response.status === 403 || reason === 'viewer_not_from_host') throw new DatasetLoadError(message, 'denied');
    throw new DatasetLoadError(message, 'failed');
  }
  const body = (await response.json()) as ViewerAnswer;
  const rows = Array.isArray(body.rows) ? body.rows : [];
  const loaded: LoadedRows = { rows, ...(body.as_of ? { asOf: body.as_of } : {}) };
  if (body.stale) {
    const said = body.refresh_error?.message ?? '';
    loaded.note = said.startsWith("Couldn't refresh") ? said : `Couldn't refresh${said ? `: ${said}` : '.'} Showing the last rows loaded.`;
  }
  return loaded;
}

async function fetchVersion(url: string, signal: AbortSignal): Promise<Cached> {
  const response = await appFetch(url, { signal });
  if (!response.ok) {
    let message = `The data could not be loaded (${response.status}).`;
    let code = '';
    try {
      const body = (await response.json()) as { error?: { code?: string; message?: string } };
      code = body.error?.code ?? '';
      if (body.error?.message) message = body.error.message;
    } catch {
      // No JSON body: the status says enough.
    }
    if (response.status === 409 || code === 'per_viewer_dataset') throw new DatasetLoadError(PER_VIEWER_PLACEHOLDER, 'per_viewer');
    if (response.status === 410 || code === 'dataset_expired') throw new DatasetLoadError(message.includes('expired') ? message : EXPIRED_MESSAGE, 'expired');
    throw new DatasetLoadError(message, 'failed');
  }
  const body = (await response.json()) as { rows?: unknown };
  const rows = Array.isArray(body.rows) ? (body.rows as Row[]) : body.rows && typeof body.rows === 'object' ? [body.rows as Row] : [];
  return { etag: response.headers.get('ETag'), rows };
}

/** The loader for one dashboard's page. */
export function createRowsLoader(artifactId: string): DatasetLoader {
  return async (ref, signal, context) => {
    if (ref.access === 'per_viewer') {
      const filters = context?.filters;
      if (viewerRows) return viewerRows({ artifactId, dataset: ref, signal, ...(filters ? { filters } : {}) });
      return fetchViewerRows(artifactId, ref, signal, filters);
    }
    // Version 0: no rows pushed yet.
    if (ref.version <= 0) return [];
    const url = dashboardApi.rowsUrl(artifactId, ref.id, ref.version);
    let entry = cache.get(url);
    if (!entry) {
      // The fetch outlives one page's abort: another viewer of the same version may still want it.
      const controller = new AbortController();
      entry = fetchVersion(url, controller.signal);
      cache.set(url, entry);
      entry.catch(() => cache.delete(url));
      if (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value!);
    }
    const settled = await raceAbort(entry, signal);
    return settled.rows;
  };
}

function raceAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(new DOMException('Aborted', 'AbortError'));
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new DOMException('Aborted', 'AbortError'));
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      },
    );
  });
}
