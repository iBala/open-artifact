// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { useDashboardFilters } from '../../src/dashboard/filters/useDashboardFilters';
import type { UrlFilter } from '../../src/dashboard/filters/filter-url';

const FILTERS: UrlFilter[] = [
  { id: 'f:region', type: 'multi_select' },
  { id: 'f:status', type: 'select' },
];

afterEach(cleanup);
beforeEach(() => window.history.replaceState(null, '', '/a/po-dashboard?thread=t1'));

describe('useDashboardFilters', () => {
  it('reads the address on load', () => {
    window.history.replaceState(null, '', '/a/x?f.region=North&f.region=South&f.status=');
    const { result } = renderHook(() => useDashboardFilters(FILTERS));
    expect(result.current.values).toEqual({ 'f:region': ['North', 'South'], 'f:status': null });
  });

  it('writes changes into the address without adding history, keeping other parameters', () => {
    const before = window.history.length;
    const { result } = renderHook(() => useDashboardFilters(FILTERS));
    act(() => result.current.setValue('f:region', ['East']));
    act(() => result.current.setValue('f:status', 'open'));
    expect(result.current.values).toEqual({ 'f:region': ['East'], 'f:status': 'open' });
    expect(window.location.search).toBe('?thread=t1&f.region=East&f.status=open');
    expect(window.history.length).toBe(before);
    act(() => result.current.setValue('f:region', undefined));
    expect(window.location.search).toBe('?thread=t1&f.status=open');
    act(() => result.current.reset());
    expect(window.location.search).toBe('?thread=t1');
    expect(result.current.values).toEqual({});
  });

  it('follows Back and Forward', () => {
    const { result } = renderHook(() => useDashboardFilters(FILTERS));
    act(() => {
      window.history.replaceState(null, '', '/a/x?f.status=closed');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    expect(result.current.values).toEqual({ 'f:status': 'closed' });
  });

  it('can stay out of the address', () => {
    const { result } = renderHook(() => useDashboardFilters(FILTERS, { syncUrl: false }));
    act(() => result.current.setValue('f:status', 'open'));
    expect(result.current.values).toEqual({ 'f:status': 'open' });
    expect(window.location.search).toBe('?thread=t1');
  });
});
