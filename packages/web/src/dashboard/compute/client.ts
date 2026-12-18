/**
 * Where widget values are computed: in a Web Worker when the browser has one,
 * else on the main thread (tests, very old browsers, or a worker that failed
 * to start). Both run the same engine code, so the answer is the same.
 */

import type { DataMap, Row } from '@open-artifact/dashboard/engine';
import { computeAll, type ComputeRequest, type ComputeResponse } from './compute-all';
import type { FromWorker, ToWorker } from './protocol';

export interface ComputeClient {
  readonly kind: 'worker' | 'sync';
  compute(request: ComputeRequest, data: DataMap): Promise<ComputeResponse>;
  dispose(): void;
}

export function createSyncClient(): ComputeClient {
  return {
    kind: 'sync',
    compute: (request, data) => Promise.resolve(computeAll(request, data)),
    dispose: () => undefined,
  };
}

type Pending = { resolve: (r: ComputeResponse) => void; reject: (e: Error) => void; request: ComputeRequest; data: DataMap };

/**
 * A client backed by a worker. Rows go to the worker once per dataset
 * version (tracked by array identity), so a filter change only sends the
 * small request. If the worker errors, every pending and later request falls
 * back to the main thread.
 */
export function createWorkerClient(worker: Worker): ComputeClient {
  let nextId = 1;
  let broken = false;
  const pending = new Map<number, Pending>();
  const sent = new Map<string, Row[]>();
  const fallback = createSyncClient();

  const failOver = () => {
    if (broken) return;
    broken = true;
    worker.terminate();
    for (const [id, p] of pending) {
      pending.delete(id);
      fallback.compute(p.request, p.data).then(p.resolve, p.reject);
    }
  };

  worker.onmessage = (event: MessageEvent<FromWorker>) => {
    const message = event.data;
    const p = pending.get(message.id);
    if (!p) return;
    pending.delete(message.id);
    if (message.type === 'result') p.resolve({ values: message.values, ms: message.ms });
    else p.reject(new Error(message.message));
  };
  worker.onerror = (event) => {
    event.preventDefault?.();
    failOver();
  };

  const post = (message: ToWorker) => worker.postMessage(message);

  return {
    get kind() {
      return broken ? 'sync' : 'worker';
    },
    compute(request, data) {
      if (broken) return fallback.compute(request, data);
      for (const [dataset, rows] of Object.entries(data)) {
        if (!rows) continue;
        if (sent.get(dataset) !== rows) {
          post({ type: 'data', dataset, rows });
          sent.set(dataset, rows);
        }
      }
      for (const dataset of [...sent.keys()]) {
        if (!data[dataset]) {
          post({ type: 'drop', dataset });
          sent.delete(dataset);
        }
      }
      const id = nextId++;
      return new Promise<ComputeResponse>((resolve, reject) => {
        pending.set(id, { resolve, reject, request, data });
        try {
          post({ type: 'compute', id, request });
        } catch {
          // A request that cannot be cloned: answer it here instead.
          pending.delete(id);
          fallback.compute(request, data).then(resolve, reject);
        }
      });
    },
    dispose() {
      worker.terminate();
      pending.clear();
      sent.clear();
    },
  };
}

/** The best client this environment offers. */
export function createComputeClient(): ComputeClient {
  if (typeof Worker === 'undefined') return createSyncClient();
  try {
    const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module', name: 'oa-dashboard-query' });
    return createWorkerClient(worker);
  } catch {
    return createSyncClient();
  }
}
