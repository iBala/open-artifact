import { describe, expect, it } from 'vitest';
import {
  coerceValue,
  conditionsForDataset,
  effectiveFilterValue,
  filterColumnFor,
  filterOptions,
  filterToConditions,
  formatChange,
  formatFor,
  formatValue,
  inferSchema,
  prepareDataset,
  removedColumns,
  resolveDatePreset,
  runQuery,
  schemaChanged,
  utf8Length,
  type Column,
  type FilterLike,
} from '../src/index.js';

describe('schema inference', () => {
  it('types each column by its values, in first-seen key order', () => {
    const schema = inferSchema([
      { id: 1, name: 'a', price: 1.5, ok: true, day: '2026-01-02', at: '2026-01-02T10:00:00Z', mixed: 1 },
      { id: 2, name: null, price: 2, ok: false, day: '2026-01-03', at: '2026-01-03', mixed: 'x', late: 3 },
    ]);
    expect(schema).toEqual([
      { key: 'id', type: 'integer' },
      { key: 'name', type: 'string' },
      { key: 'price', type: 'number' },
      { key: 'ok', type: 'boolean' },
      { key: 'day', type: 'date' },
      { key: 'at', type: 'datetime' },
      { key: 'mixed', type: 'string' },
      { key: 'late', type: 'integer' },
    ]);
  });

  it('calls an all-null column a string', () => {
    expect(inferSchema([{ x: null }, { x: '' }])).toEqual([{ key: 'x', type: 'string' }]);
  });
});

describe('preparing datasets', () => {
  it('coerces values to their column types', () => {
    expect(coerceValue('12', 'integer')).toEqual({ value: 12 });
    expect(coerceValue('1.5', 'integer')).toEqual({ error: '1.5 is not a whole number' });
    expect(coerceValue('abc', 'number')).toEqual({ error: '"abc" is not a number' });
    expect(coerceValue('true', 'boolean')).toEqual({ value: true });
    expect(coerceValue(0, 'boolean')).toEqual({ value: false });
    expect(coerceValue('2026-03-01T10:00:00Z', 'date')).toEqual({ value: '2026-03-01' });
    expect(coerceValue('March', 'date')).toHaveProperty('error');
    expect(coerceValue('2026-13-45T99:00', 'datetime')).toHaveProperty('error');
    expect(coerceValue(5, 'string')).toEqual({ value: '5' });
    expect(coerceValue({ a: 1 }, 'string')).toHaveProperty('error');
    expect(coerceValue('', 'number')).toEqual({ value: null });
  });

  it('keeps exactly the schema columns, in order, filling missing ones with null', () => {
    const schema: Column[] = [
      { key: 'b', type: 'number' },
      { key: 'a', type: 'string' },
    ];
    const r = prepareDataset({ schema, rows: [{ a: 'x', b: '2' }, { a: 'y' }] });
    expect(r.ok).toBe(true);
    expect(r.dataset!.rows).toEqual([
      { b: 2, a: 'x' },
      { b: null, a: 'y' },
    ]);
    expect(Object.keys(r.dataset!.rows[0]!)).toEqual(['b', 'a']);
    expect(r.dataset!.bytes).toBe(utf8Length(JSON.stringify(r.dataset!.rows)));
  });

  it('accepts one object as a single-row (scalar) dataset', () => {
    const r = prepareDataset({ rows: { open: 128, value: 42_000_000 } });
    expect(r.dataset!.rows).toEqual([{ open: 128, value: 42_000_000 }]);
  });

  it('reports bad rows with their place, up to five, then a count', () => {
    const schema: Column[] = [{ key: 'qty', type: 'integer' }];
    const r = prepareDataset({ schema, rows: Array.from({ length: 8 }, () => ({ qty: 'many' })) }, { label: 'd:po' });
    expect(r.ok).toBe(false);
    expect(r.errors[0]).toBe('d:po: rows[0].qty: "many" is not a number (column "qty" is integer)');
    expect(r.errors).toHaveLength(6);
    expect(r.errors[5]).toBe('d:po: and 3 more problems like these');
  });

  it('refuses keys outside the schema, non-object rows, duplicate columns and empty data', () => {
    expect(prepareDataset({ schema: [{ key: 'a', type: 'string' }], rows: [{ a: 'x', b: 1 }] }).errors[0]).toMatch(/has "b", which is not in the schema/);
    expect(prepareDataset({ rows: [1, 2] }).errors[0]).toMatch(/rows\[0\] is not an object/);
    expect(prepareDataset({ rows: 'nope' }).errors[0]).toMatch(/must be a list of objects/);
    expect(prepareDataset({ schema: [{ key: 'a', type: 'string' }, { key: 'a', type: 'number' }], rows: [] }).errors[0]).toMatch(/appears twice/);
    expect(prepareDataset({ rows: [] }).errors[0]).toMatch(/no columns/);
  });

  it('enforces the row and size limits, which are configurable', () => {
    const rows = Array.from({ length: 11 }, (_, i) => ({ i }));
    expect(prepareDataset({ rows }, { limits: { maxRows: 10 }, label: 'd:x' }).errors[0]).toBe(
      'd:x: 11 rows is over the limit of 10; aggregate before sending (e.g. one row per day and region)',
    );
    expect(prepareDataset({ rows: [{ s: 'x'.repeat(2000) }] }, { limits: { maxBytes: 1000 } }).errors[0]).toMatch(/over the limit of 0\.0 MB/);
    expect(prepareDataset({ rows }, { limits: { maxRows: 11 } }).ok).toBe(true);
  });

  it('counts UTF-8 bytes', () => {
    expect(utf8Length('a')).toBe(1);
    expect(utf8Length('₹')).toBe(3);
    expect(utf8Length('é')).toBe(2);
    expect(utf8Length('😀')).toBe(4);
  });

  it('tells when the shape changed', () => {
    const a: Column[] = [{ key: 'x', type: 'number' }, { key: 'y', type: 'string' }];
    expect(schemaChanged(a, [{ key: 'x', type: 'number', label: 'X' }, { key: 'y', type: 'string' }])).toBe(false);
    expect(schemaChanged(a, [{ key: 'x', type: 'integer' }, { key: 'y', type: 'string' }])).toBe(true);
    expect(schemaChanged(a, [{ key: 'x', type: 'number' }])).toBe(true);
    expect(schemaChanged(undefined, a)).toBe(true);
    expect(removedColumns(a, [{ key: 'x', type: 'number' }])).toEqual(['y']);
  });
});

describe('filters', () => {
  const po = { id: 'd:po', schema: [{ key: 'region', type: 'string' as const }, { key: 'order_date', type: 'date' as const }, { key: 'value', type: 'number' as const }] };
  const stock = { id: 'd:stock', schema: [{ key: 'region', type: 'string' as const }, { key: 'zone', type: 'string' as const }] };
  const now = new Date('2026-12-17T12:00:00Z');

  it('applies to every dataset with the column, or exactly its targets', () => {
    const byColumn: FilterLike = { id: 'f:r', type: 'select', column: 'region' };
    expect(filterColumnFor(byColumn, po)).toBe('region');
    expect(filterColumnFor(byColumn, stock)).toBe('region');
    const targeted: FilterLike = { id: 'f:r', type: 'select', column: 'region', targets: [{ dataset: 'd:stock', column: 'zone' }] };
    expect(filterColumnFor(targeted, po)).toBeNull();
    expect(filterColumnFor(targeted, stock)).toBe('zone');
  });

  it('uses the viewer value, else the default; null and empty mean no filter', () => {
    const f: FilterLike = { id: 'f:r', type: 'multi_select', column: 'region', default: ['North'] };
    expect(effectiveFilterValue(f, {})).toEqual(['North']);
    expect(effectiveFilterValue(f, { 'f:r': ['South'] })).toEqual(['South']);
    expect(effectiveFilterValue(f, { 'f:r': null })).toBeNull();
    expect(effectiveFilterValue(f, { 'f:r': [] })).toBeNull();
    expect(effectiveFilterValue({ id: 'f:s', type: 'search', column: 'x' }, { 'f:s': '  ' })).toBeNull();
  });

  it('turns each filter type into conditions', () => {
    expect(filterToConditions('select', 'region', 'North')).toEqual([{ key: 'region', op: 'eq', value: 'North' }]);
    expect(filterToConditions('multi_select', 'region', ['N', 'S'])).toEqual([{ key: 'region', op: 'in', value: ['N', 'S'] }]);
    expect(filterToConditions('search', 'name', 'acm')).toEqual([{ key: 'name', op: 'contains', value: 'acm' }]);
    expect(filterToConditions('number_range', 'value', { min: 10 })).toEqual([{ key: 'value', op: 'gte', value: 10 }]);
    expect(filterToConditions('number_range', 'value', { min: 1, max: 5 })).toHaveLength(2);
    expect(filterToConditions('date_range', 'd', { from: '2026-01-01', to: '2026-01-31' })).toEqual([
      { key: 'd', op: 'gte', value: '2026-01-01' },
      { key: 'd', op: 'lt', value: '2026-02-01' },
    ]);
  });

  it('resolves date presets in UTC', () => {
    expect(resolveDatePreset('today', now)).toEqual({ from: '2026-12-17', to: '2026-12-17' });
    expect(resolveDatePreset('last_7_days', now)).toEqual({ from: '2026-12-11', to: '2026-12-17' });
    expect(resolveDatePreset('last_30_days', now)).toEqual({ from: '2026-11-18', to: '2026-12-17' });
    expect(resolveDatePreset('last_90_days', now).from).toBe('2026-09-19');
    expect(resolveDatePreset('this_month', now)).toEqual({ from: '2026-12-01', to: '2026-12-31' });
    expect(resolveDatePreset('last_month', now)).toEqual({ from: '2026-11-01', to: '2026-11-30' });
    expect(resolveDatePreset('this_quarter', now)).toEqual({ from: '2026-10-01', to: '2026-12-31' });
    expect(resolveDatePreset('last_quarter', now)).toEqual({ from: '2026-07-01', to: '2026-09-30' });
    expect(resolveDatePreset('this_year', now)).toEqual({ from: '2026-01-01', to: '2026-12-31' });
    expect(resolveDatePreset('last_year', now)).toEqual({ from: '2025-01-01', to: '2025-12-31' });
    expect(resolveDatePreset('year_to_date', now)).toEqual({ from: '2026-01-01', to: '2026-12-17' });
    expect(resolveDatePreset('last_month', new Date('2026-01-10T00:00:00Z'))).toEqual({ from: '2025-12-01', to: '2025-12-31' });
  });

  it('includes the whole last day of a date range, for datetime columns too', () => {
    const data = {
      schema: [{ key: 'at', type: 'datetime' as const }],
      rows: [{ at: '2026-03-31T23:59:00Z' }, { at: '2026-04-01T00:00:00Z' }, { at: '2026-02-28T23:00:00Z' }],
    };
    const conditions = filterToConditions('date_range', 'at', { from: '2026-03-01', to: '2026-03-31' });
    expect(runQuery({ dataset: 'd:x' }, data, { conditions }).rows).toEqual([{ at: '2026-03-31T23:59:00Z' }]);
  });

  it('builds a dataset’s conditions for a widget, skipping ignored filters', () => {
    const filters: FilterLike[] = [
      { id: 'f:r', type: 'select', column: 'region', default: 'North' },
      { id: 'f:z', type: 'select', column: 'zone' },
      { id: 'f:d', type: 'date_range', column: 'order_date' },
    ];
    const values = { 'f:z': 'Z1', 'f:d': { preset: 'this_month' as const } };
    expect(conditionsForDataset(filters, values, po, { now })).toEqual([
      { key: 'region', op: 'eq', value: 'North' },
      { key: 'order_date', op: 'gte', value: '2026-12-01' },
      { key: 'order_date', op: 'lt', value: '2027-01-01' },
    ]);
    expect(conditionsForDataset(filters, values, po, { now, ignore: ['f:r'] })).toHaveLength(2);
    expect(conditionsForDataset(filters, values, stock, { now })).toEqual([
      { key: 'region', op: 'eq', value: 'North' },
      { key: 'zone', op: 'eq', value: 'Z1' },
    ]);
  });

  it('lists the distinct values of a column for select choices', () => {
    expect(filterOptions([{ r: 'b' }, { r: 'a' }, { r: 'b' }, { r: null }, { r: '' }], 'r')).toEqual(['a', 'b']);
    expect(filterOptions([{ n: 10 }, { n: 2 }], 'n')).toEqual([2, 10]);
    expect(filterOptions([{ n: 1 }, { n: 2 }, { n: 3 }], 'n', 2)).toHaveLength(2);
  });
});

describe('formatting', () => {
  it('formats numbers with grouping and trimmed decimals', () => {
    expect(formatValue(1234567)).toBe('1,234,567');
    expect(formatValue(1234.5)).toBe('1,234.5');
    expect(formatValue(-0.125, { style: 'number', decimals: 2 })).toBe('-0.13');
    expect(formatValue(null)).toBe('—');
    expect(formatValue('')).toBe('—');
  });

  it('formats currency, Indian grouping and lakh/crore compaction', () => {
    expect(formatValue(42_000_000, { style: 'currency', currency: 'INR', compact: true })).toBe('₹4.2 Cr');
    expect(formatValue(1_250_000, { style: 'currency', currency: 'INR', compact: true })).toBe('₹12.5 L');
    expect(formatValue(1_234_567, { style: 'currency', currency: 'INR' })).toBe('₹12,34,567');
    expect(formatValue(-1500, { style: 'currency', currency: 'USD' })).toBe('-$1,500');
    expect(formatValue(2_500_000, { style: 'currency', currency: 'USD', compact: true })).toBe('$2.5M');
    expect(formatValue(999, { style: 'number', compact: true })).toBe('999');
    expect(formatValue(1_000, { style: 'number', compact: true })).toBe('1K');
    expect(formatValue(5, { style: 'currency', currency: 'CHF' })).toBe('CHF 5');
  });

  it('formats percents from fractions, dates, text, prefixes and suffixes', () => {
    expect(formatValue(0.123, { style: 'percent' })).toBe('12%');
    expect(formatValue(0.034, { style: 'percent' })).toBe('3.4%');
    expect(formatValue(0.5, { style: 'percent', decimals: 1 })).toBe('50.0%');
    expect(formatValue('2026-03-05', { style: 'date' })).toBe('5 Mar 2026');
    expect(formatValue('2026-03', { style: 'date' })).toBe('Mar 2026');
    expect(formatValue('2026-03-05T14:05:00Z', { style: 'datetime' })).toBe('5 Mar 2026, 14:05');
    expect(formatValue(12, { style: 'number', suffix: ' kg' })).toBe('12 kg');
    expect(formatValue(true)).toBe('true');
  });

  it('formats changes', () => {
    expect(formatChange(0.12, 'percent')).toBe('+12%');
    expect(formatChange(-0.034, 'percent')).toBe('-3.4%');
    expect(formatChange(0, 'percent')).toBe('0%');
    expect(formatChange(null, 'percent')).toBeNull();
    expect(formatChange(1240, 'absolute')).toBe('+1,240');
    expect(formatChange(-5, 'absolute', { style: 'currency', currency: 'USD' })).toBe('-$5');
  });

  it('picks the widget format, else the column’s', () => {
    expect(formatFor({ type: 'number', currency: 'INR' })).toEqual({ style: 'currency', currency: 'INR' });
    expect(formatFor({ type: 'date' })).toEqual({ style: 'date' });
    expect(formatFor({ type: 'number', unit: 'kg' })).toEqual({ style: 'number', suffix: ' kg' });
    expect(formatFor({ type: 'number', format: { style: 'number' }, currency: 'USD' })).toEqual({ style: 'number', currency: 'USD' });
    expect(formatFor({ type: 'number' }, { style: 'percent' })).toEqual({ style: 'percent' });
    expect(formatFor(undefined)).toBeUndefined();
  });
});

describe('hostile column names', () => {
  it('refuses __proto__ as a column', () => {
    const rows = JSON.parse('[{"__proto__": 1, "a": 2}]') as Array<Record<string, unknown>>;
    expect(prepareDataset({ rows }).errors).toEqual(['the dataset: "__proto__" cannot be a column name']);
  });
});
