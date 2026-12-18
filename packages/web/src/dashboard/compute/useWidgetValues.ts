/**
 * Widget values for the current structure, rows and filter values, kept up to
 * date as any of them change. The last answer stays on screen while the next
 * is computed, so a filter change never flashes empty widgets; answers that
 * arrive out of order are dropped.
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import type { DataMap, FilterValues, WidgetValue } from '@open-artifact/dashboard/engine';
import type { DashboardStructure } from '@open-artifact/dashboard';
import { createComputeClient, type ComputeClient } from './client';

export interface WidgetValuesState {
  values: Record<string, WidgetValue>;
  /** A newer answer is being computed. */
  pending: boolean;
  /** Time the last answer took to compute, in ms. */
  ms: number | null;
}

export function useComputeClient(given?: ComputeClient): ComputeClient {
  const own = useRef<ComputeClient | null>(null);
  const [, redraw] = useState(0);
  if (!given && !own.current) own.current = createComputeClient();
  useEffect(() => {
    if (given) return;
    // Strict mode unmounts and remounts: start a fresh worker after the cleanup.
    if (!own.current) {
      own.current = createComputeClient();
      redraw((n) => n + 1);
    }
    return () => {
      own.current?.dispose();
      own.current = null;
    };
  }, [given]);
  return given ?? own.current!;
}

export function useWidgetValues(
  structure: Pick<DashboardStructure, 'widgets' | 'datasets' | 'filters'>,
  data: DataMap,
  filterValues: FilterValues,
  client: ComputeClient,
  now?: Date,
): WidgetValuesState {
  const [state, setState] = useState<WidgetValuesState>({ values: {}, pending: true, ms: null });
  const latest = useRef(0);
  const nowIso = now?.toISOString();

  const request = useMemo(
    () => ({
      widgets: structure.widgets,
      datasets: structure.datasets,
      filters: structure.filters,
      values: filterValues,
      now: nowIso,
    }),
    [structure.widgets, structure.datasets, structure.filters, filterValues, nowIso],
  );

  useEffect(() => {
    const ticket = ++latest.current;
    setState((s) => (s.pending ? s : { ...s, pending: true }));
    client.compute(request, data).then(
      (response) => {
        if (ticket !== latest.current) return;
        setState({ values: response.values, pending: false, ms: response.ms });
      },
      (error: unknown) => {
        if (ticket !== latest.current) return;
        const message = error instanceof Error ? error.message : String(error);
        const values: Record<string, WidgetValue> = {};
        for (const w of request.widgets) values[w.id] = { kind: 'error', code: 'failed', message };
        setState({ values, pending: false, ms: null });
      },
    );
  }, [client, request, data]);

  return state;
}
