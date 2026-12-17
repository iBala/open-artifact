/**
 * A small concurrency limit for the heavy converters (LibreOffice, Chromium).
 *
 * Each conversion takes a slot; past `max` running, callers wait in order, and
 * past `maxWaiting` waiting, they are turned away at once rather than queued,
 * so a burst cannot pile up processes or the files waiting for them.
 */

import { ApiError } from '../errors.js';

export interface Limiter {
  run<T>(task: () => Promise<T>): Promise<T>;
  /** For tests: how many are running and waiting. */
  readonly load: { running: number; waiting: number };
}

export function createLimiter(max: number, maxWaiting: number, busyMessage: string): Limiter {
  let running = 0;
  const queue: Array<() => void> = [];

  const acquire = (): Promise<void> => {
    if (running < max) {
      running += 1;
      return Promise.resolve();
    }
    if (queue.length >= maxWaiting) {
      return Promise.reject(new ApiError('rate_limited', busyMessage));
    }
    // The slot is handed over directly on release, so running stays counted.
    return new Promise<void>((resolve) => queue.push(resolve));
  };

  const release = (): void => {
    const next = queue.shift();
    if (next) next();
    else running -= 1;
  };

  return {
    async run<T>(task: () => Promise<T>): Promise<T> {
      await acquire();
      try {
        return await task();
      } finally {
        release();
      }
    },
    get load() {
      return { running, waiting: queue.length };
    },
  };
}
