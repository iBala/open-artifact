/**
 * The viewer's filter values, kept in the address (see filter-url.ts) so a
 * filtered view is a link. Writes replace the current history entry rather
 * than adding one: filtering is not navigation, and Back should leave the
 * dashboard, not undo a filter. Back and Forward still re-read the address.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { FilterValue, FilterValues } from '@open-artifact/dashboard';
import { readFilterParams, writeFilterParams, type UrlFilter } from './filter-url';

export interface DashboardFiltersApi {
  /** What the viewer chose; filters not in here use their default. */
  values: FilterValues;
  /** undefined: back to the default. null: no filter, even over a default. */
  setValue: (filterId: string, value: FilterValue | null | undefined) => void;
  /** Every filter back to its default. */
  reset: () => void;
}

export interface UseDashboardFiltersOptions {
  /** Keep the values in the address. Default true; an embed or a preview may turn it off. */
  syncUrl?: boolean;
}

export function useDashboardFilters(filters: UrlFilter[], options: UseDashboardFiltersOptions = {}): DashboardFiltersApi {
  const syncUrl = options.syncUrl !== false && typeof window !== 'undefined';
  const key = filters.map((f) => `${f.id}:${f.type}`).join('|');
  // A new array with the same filters must not re-read the address.
  const stable = useMemo(() => filters, [key]);

  const [values, setValues] = useState<FilterValues>(() => (syncUrl ? readFilterParams(window.location.search, stable) : {}));
  const current = useRef(values);
  current.current = values;

  // Filters added or removed: re-read, so a link that names a new filter applies.
  useEffect(() => {
    if (syncUrl) setValues(readFilterParams(window.location.search, stable));
  }, [stable, syncUrl]);

  useEffect(() => {
    if (!syncUrl) return;
    const onPop = () => setValues(readFilterParams(window.location.search, stable));
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, [stable, syncUrl]);

  const commit = useCallback(
    (next: FilterValues) => {
      current.current = next;
      setValues(next);
      if (!syncUrl) return;
      const params = writeFilterParams(window.location.search, stable, next);
      const query = params.toString();
      const url = `${window.location.pathname}${query ? `?${query}` : ''}${window.location.hash}`;
      window.history.replaceState(window.history.state, '', url);
    },
    [stable, syncUrl],
  );

  const setValue = useCallback(
    (filterId: string, value: FilterValue | null | undefined) => {
      const next = { ...current.current };
      if (value === undefined) delete next[filterId];
      else next[filterId] = value;
      commit(next);
    },
    [commit],
  );

  const reset = useCallback(() => commit({}), [commit]);

  return { values, setValue, reset };
}
