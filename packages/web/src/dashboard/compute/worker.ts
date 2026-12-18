/**
 * The query Web Worker (§1): holds each dataset's rows for this viewer and
 * computes every widget's value when the filters change, off the main thread.
 */

import type { DataMap } from '@open-artifact/dashboard/engine';
import { computeAll } from './compute-all';
import type { FromWorker, ToWorker } from './protocol';

const data: DataMap = {};
/** The worker's global, typed narrowly: the app compiles with the DOM library, not the worker one. */
const scope = self as unknown as { onmessage: ((event: MessageEvent<ToWorker>) => void) | null; postMessage(message: FromWorker): void };

scope.onmessage = (event: MessageEvent<ToWorker>) => {
  const message = event.data;
  switch (message.type) {
    case 'data':
      data[message.dataset] = message.rows;
      return;
    case 'drop':
      delete data[message.dataset];
      return;
    case 'compute': {
      let reply: FromWorker;
      try {
        reply = { type: 'result', id: message.id, ...computeAll(message.request, data) };
      } catch (error) {
        reply = { type: 'failed', id: message.id, message: error instanceof Error ? error.message : String(error) };
      }
      scope.postMessage(reply);
    }
  }
};
