import { describe, expect, it } from 'vitest';
import { paramName, readFilterParams, writeFilterParams, type UrlFilter } from '../../src/dashboard/filters/filter-url';

const FILTERS: UrlFilter[] = [
  { id: 'f:region', type: 'multi_select' },
  { id: 'f:status', type: 'select' },
  { id: 'f:date', type: 'date_range' },
  { id: 'f:q', type: 'search' },
  { id: 'f:value', type: 'number_range' },
];

describe('filter values in the address', () => {
  it('names a parameter after the filter id', () => {
    expect(paramName('f:region')).toBe('f.region');
  });

  it('round-trips every filter type', () => {
    const values = {
      'f:region': ['North', 'South'],
      'f:status': 'open',
      'f:date': { from: '2026-01-01', to: '2026-03-31' },
      'f:q': 'acme & co',
      'f:value': { min: 100, max: 5000 },
    };
    const params = writeFilterParams('', FILTERS, values);
    expect(params.getAll('f.region')).toEqual(['North', 'South']);
    expect(params.get('f.date')).toBe('2026-01-01..2026-03-31');
    expect(params.get('f.value')).toBe('100..5000');
    expect(readFilterParams(params.toString(), FILTERS)).toEqual(values);
  });

  it('writes presets and open-ended ranges', () => {
    const params = writeFilterParams('', FILTERS, { 'f:date': { preset: 'last_30_days' }, 'f:value': { min: 10 } });
    expect(params.toString()).toBe('f.date=last_30_days&f.value=10..');
    expect(readFilterParams(params, FILTERS)).toEqual({ 'f:date': { preset: 'last_30_days' }, 'f:value': { min: 10 } });
    expect(readFilterParams('f.date=..2026-02-01', FILTERS)).toEqual({ 'f:date': { to: '2026-02-01' } });
  });

  it('an empty parameter means "no filter", a missing one "the default"', () => {
    const params = writeFilterParams('', FILTERS, { 'f:status': null });
    expect(params.toString()).toBe('f.status=');
    expect(readFilterParams(params, FILTERS)).toEqual({ 'f:status': null });
    expect(readFilterParams('', FILTERS)).toEqual({});
  });

  it('keeps parameters that are not filters, and drops values set back to the default', () => {
    const params = writeFilterParams('tab=2&f.status=open&thread=t1', FILTERS, {});
    expect(params.toString()).toBe('tab=2&thread=t1');
  });

  it('ignores values it cannot read', () => {
    expect(readFilterParams('f.date=yesterday&f.value=lots..', FILTERS)).toEqual({});
    expect(readFilterParams('f.unknown=1', FILTERS)).toEqual({});
  });
});
