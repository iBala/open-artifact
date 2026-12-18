/** Messages between the page and the query worker. */

import type { Row } from '@open-artifact/dashboard/engine';
import type { ComputeRequest, ComputeResponse } from './compute-all';

export type ToWorker =
  /** Rows for one dataset; replaces what the worker held for it. Sent once per version. */
  | { type: 'data'; dataset: string; rows: Row[] }
  | { type: 'drop'; dataset: string }
  | { type: 'compute'; id: number; request: ComputeRequest };

export type FromWorker =
  | ({ type: 'result'; id: number } & ComputeResponse)
  | { type: 'failed'; id: number; message: string };
