import { describe, expect, it } from 'vitest';
import {
  analyzeQuery,
  bucketDate,
  evalExpr,
  exprFields,
  ExprError,
  parseExpr,
  QueryError,
  runQuery,
  type Column,
  type Query,
  type Row,
} from '../src/index.js';

const schema: Column[] = [
  { key: 'po_id', type: 'string' },
  { key: 'supplier', type: 'string' },
  { key: 'region', type: 'string' },
  { key: 'order_date', type: 'date' },
  { key: 'qty', type: 'integer' },
  { key: 'total_value', type: 'number' },
  { key: 'paid', type: 'boolean' },
];

const rows: Row[] = [
  { po_id: 'PO-1', supplier: 'Acme', region: 'North', order_date: '2026-01-15', qty: 10, total_value: 100, paid: true },
  { po_id: 'PO-2', supplier: 'Birla', region: 'South', order_date: '2026-01-20', qty: 5, total_value: 50, paid: false },
  { po_id: 'PO-3', supplier: 'Acme', region: 'South', order_date: '2026-02-03', qty: 2, total_value: null, paid: false },
  { po_id: 'PO-4', supplier: 'Cipla', region: 'North', order_date: '2026-04-30', qty: 8, total_value: 400, paid: true },
  { po_id: 'PO-5', supplier: 'Birla', region: null, order_date: null, qty: null, total_value: 25, paid: null },
];
const data = { schema, rows };
const run = (q: Omit<Query, 'dataset'>, opts = {}) => runQuery({ dataset: 'd:po', ...q }, data, opts);

describe('expressions', () => {
  const ev = (src: string, row: Row = {}) => evalExpr(parseExpr(src), row);

  it('does arithmetic with precedence and parentheses', () => {
    expect(ev('1 + 2 * 3')).toBe(7);
    expect(ev('(1 + 2) * 3')).toBe(9);
    expect(ev('-2 * -3')).toBe(6);
    expect(ev('10 % 4')).toBe(2);
    expect(ev('1.5e2 / 3')).toBe(50);
  });

  it('reads fields, quoted or bare', () => {
    expect(ev('(revenue - cost) / revenue * 100', { revenue: 200, cost: 150 })).toBe(25);
    expect(ev('"total value" + `unit cost`', { 'total value': 5, 'unit cost': 2 })).toBe(7);
    expect(exprFields(parseExpr('a + b * a - "c d"'))).toEqual(['a', 'b', 'c d']);
  });

  it('gives null for null operands and division by zero', () => {
    expect(ev('a + 1', { a: null })).toBeNull();
    expect(ev('a + 1', {})).toBeNull();
    expect(ev('a / b', { a: 1, b: 0 })).toBeNull();
    expect(ev('a % 0', { a: 5 })).toBeNull();
    expect(ev('-a', { a: null })).toBeNull();
    expect(ev("a * 2", { a: 'abc' })).toBeNull();
  });

  it('compares, with = and != testing for null', () => {
    expect(ev("status = 'open'", { status: 'open' })).toBe(true);
    expect(ev("status <> 'open'", { status: 'open' })).toBe(false);
    expect(ev('a >= 3', { a: 3 })).toBe(true);
    expect(ev('a < 3', { a: null })).toBeNull();
    expect(ev('a = null', { a: null })).toBe(true);
    expect(ev('a != null', { a: 1 })).toBe(true);
    expect(ev("'10' > 9")).toBe(true);
  });

  it('combines with and, or, not (null counts as false)', () => {
    expect(ev("days > 30 and status != 'closed'", { days: 40, status: 'open' })).toBe(true);
    expect(ev('a or b', { a: null, b: 0 })).toBe(false);
    expect(ev('not a', { a: null })).toBe(true);
    expect(ev('!(1 = 1) || true')).toBe(true);
    expect(ev('true + true')).toBe(2);
  });

  it('refuses function calls, eval tricks and bad syntax with a position', () => {
    expect(() => parseExpr('sum(a)')).toThrow(/function call/);
    expect(() => parseExpr('constructor.constructor("x")()')).toThrow(ExprError);
    expect(() => parseExpr('a +')).toThrow(/end of the expression/);
    expect(() => parseExpr('(a + b')).toThrow(/expected "\)"/);
    expect(() => parseExpr('a < b < c')).toThrow(/chained/);
    expect(() => parseExpr('a, b')).toThrow(/function calls or lists/);
    expect(() => parseExpr('a $ b')).toThrow(/not part of/);
    expect(() => parseExpr("'open")).toThrow(/closing quote/);
    expect(() => parseExpr('')).toThrow(/empty/);
    expect(() => parseExpr('x'.repeat(501))).toThrow(/500/);
    expect(() => parseExpr('-'.repeat(60) + '1')).toThrow(/nested too deeply/);
    try {
      parseExpr('a + * b');
    } catch (error) {
      expect((error as ExprError).at).toBe(4);
    }
  });

  it('never reaches prototype properties', () => {
    expect(ev('constructor', {})).toBeNull();
    expect(ev('__proto__ + 1', {})).toBeNull();
  });
});

describe('query engine: raw rows', () => {
  it('returns rows as they are with no groupBy or measures', () => {
    const r = run({});
    expect(r.rows).toHaveLength(5);
    expect(r.rows[0]).toBe(rows[0]);
    expect(r.columns.map((c) => c.key)).toEqual(schema.map((c) => c.key));
  });

  it('filters with every condition op', () => {
    const ids = (q: Omit<Query, 'dataset'>) => run(q).rows.map((r) => r.po_id);
    expect(ids({ where: [{ key: 'region', op: 'eq', value: 'North' }] })).toEqual(['PO-1', 'PO-4']);
    expect(ids({ where: [{ key: 'region', op: 'ne', value: 'North' }] })).toEqual(['PO-2', 'PO-3', 'PO-5']);
    expect(ids({ where: [{ key: 'total_value', op: 'gt', value: 50 }] })).toEqual(['PO-1', 'PO-4']);
    expect(ids({ where: [{ key: 'total_value', op: 'gte', value: 50 }] })).toEqual(['PO-1', 'PO-2', 'PO-4']);
    expect(ids({ where: [{ key: 'total_value', op: 'lt', value: 50 }] })).toEqual(['PO-5']);
    expect(ids({ where: [{ key: 'total_value', op: 'lte', value: 50 }] })).toEqual(['PO-2', 'PO-5']);
    expect(ids({ where: [{ key: 'supplier', op: 'in', value: ['Acme', 'Cipla'] }] })).toEqual(['PO-1', 'PO-3', 'PO-4']);
    expect(ids({ where: [{ key: 'supplier', op: 'not_in', value: ['Acme', 'Cipla'] }] })).toEqual(['PO-2', 'PO-5']);
    expect(ids({ where: [{ key: 'supplier', op: 'contains', value: 'IR' }] })).toEqual(['PO-2', 'PO-5']);
    expect(ids({ where: [{ key: 'po_id', op: 'starts_with', value: 'po-4' }] })).toEqual(['PO-4']);
    expect(ids({ where: [{ key: 'qty', op: 'between', value: [5, 8] }] })).toEqual(['PO-2', 'PO-4']);
    expect(ids({ where: [{ key: 'region', op: 'is_null' }] })).toEqual(['PO-5']);
    expect(ids({ where: [{ key: 'total_value', op: 'not_null' }] })).toEqual(['PO-1', 'PO-2', 'PO-4', 'PO-5']);
    expect(ids({ where: [{ key: 'region', op: 'eq', value: null }] })).toEqual(['PO-5']);
    expect(ids({ where: [{ key: 'region', op: 'in', value: ['North', null] }] })).toEqual(['PO-1', 'PO-4', 'PO-5']);
    expect(ids({ where: [{ key: 'paid', op: 'eq', value: true }] })).toEqual(['PO-1', 'PO-4']);
  });

  it('compares dates as dates and ANDs conditions', () => {
    const r = run({
      where: [
        { key: 'order_date', op: 'gte', value: '2026-01-16' },
        { key: 'order_date', op: 'lt', value: '2026-04-30' },
      ],
    });
    expect(r.rows.map((x) => x.po_id)).toEqual(['PO-2', 'PO-3']);
  });

  it('applies dashboard filter conditions together with where', () => {
    const r = run({ where: [{ key: 'paid', op: 'eq', value: false }] }, { conditions: [{ key: 'supplier', op: 'eq', value: 'Acme' }] });
    expect(r.rows.map((x) => x.po_id)).toEqual(['PO-3']);
  });

  it('coerces numeric strings in number columns', () => {
    const r = runQuery({ dataset: 'd:x', where: [{ key: 'n', op: 'gt', value: 5 }] }, { schema: [{ key: 'n', type: 'number' }], rows: [{ n: '10' }, { n: '2' }, { n: 'x' }] });
    expect(r.rows).toEqual([{ n: '10' }]);
  });

  it('sorts with nulls last either way, stable, by several keys', () => {
    expect(run({ sort: [{ key: 'total_value', dir: 'desc' }] }).rows.map((r) => r.po_id)).toEqual(['PO-4', 'PO-1', 'PO-2', 'PO-5', 'PO-3']);
    expect(run({ sort: [{ key: 'total_value', dir: 'asc' }] }).rows.map((r) => r.po_id)).toEqual(['PO-5', 'PO-2', 'PO-1', 'PO-4', 'PO-3']);
    expect(run({ sort: [{ key: 'supplier' }, { key: 'qty', dir: 'desc' }] }).rows.map((r) => r.po_id)).toEqual(['PO-1', 'PO-3', 'PO-2', 'PO-5', 'PO-4']);
    expect(run({ sort: [{ key: 'order_date', dir: 'desc' }] }).rows[0]!.po_id).toBe('PO-4');
  });

  it('limits and reports the total', () => {
    const r = run({ sort: [{ key: 'qty', dir: 'desc' }], limit: 2 });
    expect(r.rows.map((x) => x.po_id)).toEqual(['PO-1', 'PO-4']);
    expect(r.total).toBe(5);
    expect(r.truncated).toBe(true);
  });

  it('adds computed fields on raw rows without changing the source rows', () => {
    const r = run({ computed: [{ as: 'unit', expr: 'total_value / qty' }, { as: 'big', expr: 'unit > 20' }] });
    expect(r.rows.map((x) => x.unit)).toEqual([10, 10, null, 50, null]);
    expect(r.rows.map((x) => x.big)).toEqual([false, false, null, true, null]);
    expect(rows[0]).not.toHaveProperty('unit');
    expect(r.columns.find((c) => c.key === 'big')!.type).toBe('boolean');
  });
});

describe('query engine: grouping and aggregation', () => {
  it('computes every aggregation, skipping nulls', () => {
    const r = run({
      measures: [
        { key: 'total_value', agg: 'sum', as: 'sum' },
        { key: 'total_value', agg: 'avg', as: 'avg' },
        { key: 'total_value', agg: 'min', as: 'min' },
        { key: 'total_value', agg: 'max', as: 'max' },
        { key: '*', agg: 'count' },
        { key: 'total_value', agg: 'count', as: 'valued' },
        { key: 'supplier', agg: 'count_distinct', as: 'suppliers' },
        { key: 'region', agg: 'first', as: 'first_region' },
        { key: 'region', agg: 'last', as: 'last_region' },
        { key: 'order_date', agg: 'max', as: 'latest' },
      ],
    });
    expect(r.rows).toEqual([
      { sum: 575, avg: 143.75, min: 25, max: 400, count: 5, valued: 4, suppliers: 3, first_region: 'North', last_region: 'North', latest: '2026-04-30' },
    ]);
  });

  it('gives one row even when nothing matches: count 0, sum null', () => {
    const r = run({ where: [{ key: 'supplier', op: 'eq', value: 'Nobody' }], measures: [{ key: '*', agg: 'count' }, { key: 'total_value', agg: 'sum' }] });
    expect(r.rows).toEqual([{ count: 0, total_value: null }]);
  });

  it('groups by fields, null being its own group', () => {
    const r = run({ groupBy: ['region'], measures: [{ key: 'total_value', agg: 'sum' }], sort: [{ key: 'region' }] });
    expect(r.rows).toEqual([
      { region: 'North', total_value: 500 },
      { region: 'South', total_value: 50 },
      { region: null, total_value: 25 },
    ]);
  });

  it('groups by several fields and without measures gives distinct combinations', () => {
    const r = run({ groupBy: ['supplier', 'region'], sort: [{ key: 'supplier' }, { key: 'region' }] });
    expect(r.rows).toEqual([
      { supplier: 'Acme', region: 'North' },
      { supplier: 'Acme', region: 'South' },
      { supplier: 'Birla', region: 'South' },
      { supplier: 'Birla', region: null },
      { supplier: 'Cipla', region: 'North' },
    ]);
  });

  it('buckets dates by month, quarter, year, week and day', () => {
    const r = run({ groupBy: ['order_date:month'], measures: [{ key: '*', agg: 'count' }], sort: [{ key: 'order_date' }] });
    expect(r.rows).toEqual([
      { order_date: '2026-01', count: 2 },
      { order_date: '2026-02', count: 1 },
      { order_date: '2026-04', count: 1 },
      { order_date: null, count: 1 },
    ]);
    expect(bucketDate('2026-05-14', 'quarter')).toBe('2026-Q2');
    expect(bucketDate('2026-05-14', 'year')).toBe('2026');
    expect(bucketDate('2026-12-17', 'week')).toBe('2026-12-14'); // a Thursday → its Monday
    expect(bucketDate('2026-12-14T23:00:00Z', 'day')).toBe('2026-12-14');
    expect(bucketDate('not a date', 'day')).toBeNull();
  });

  it('runs computed after measures, then sorts by it', () => {
    const r = run({
      groupBy: ['supplier'],
      measures: [{ key: 'total_value', agg: 'sum', as: 'value' }, { key: 'qty', agg: 'sum', as: 'units' }],
      computed: [{ as: 'per_unit', expr: 'value / units' }],
      sort: [{ key: 'per_unit', dir: 'desc' }],
    });
    // Birla: (50 + 25) / (5 + null) — the null qty is skipped by sum.
    expect(r.rows.map((x) => [x.supplier, x.per_unit])).toEqual([
      ['Cipla', 50],
      ['Birla', 15],
      ['Acme', 100 / 12],
    ]);
  });

  it('types its output columns and keeps source formats', () => {
    const { columns } = analyzeQuery(
      { dataset: 'd:po', groupBy: ['order_date:month', 'supplier'], measures: [{ key: 'total_value', agg: 'sum' }, { key: 'qty', agg: 'sum', as: 'units' }, { key: '*', agg: 'count' }, { key: 'qty', agg: 'avg', as: 'avg_qty' }] },
      [...schema.slice(0, 4), { key: 'qty', type: 'integer' }, { key: 'total_value', type: 'number', currency: 'INR' }],
    );
    expect(columns).toEqual([
      { key: 'order_date', type: 'string', format: undefined },
      { key: 'supplier', type: 'string' },
      { key: 'total_value', type: 'number', currency: 'INR' },
      { key: 'units', type: 'integer' },
      { key: 'count', type: 'integer' },
      { key: 'avg_qty', type: 'number' },
    ]);
  });
});

describe('query engine: parsed date columns are cached per dataset', () => {
  const dtSchema: Column[] = [
    { key: 'id', type: 'integer' },
    { key: 'day', type: 'date' },
    { key: 'at', type: 'datetime' },
    { key: 'region', type: 'string' },
    { key: 'v', type: 'number' },
  ];
  const make = (n: number, offsetDays = 0): Row[] =>
    Array.from({ length: n }, (_, i) => {
      const t = Date.UTC(2025, 0, 1) + ((i * 7919 + offsetDays) % 500) * 86_400_000 + (i % 1440) * 60_000;
      const iso = new Date(t).toISOString();
      return {
        id: i,
        // Plain dates, a missing one, an epoch number and a junk string.
        day: i % 97 === 0 ? null : i % 89 === 0 ? t : i % 83 === 0 ? 'soon' : iso.slice(0, 10),
        // Datetimes with zones, without, and with a space.
        at: i % 3 === 0 ? iso.replace('.000Z', '+05:30') : i % 3 === 1 ? iso.slice(0, 19) : iso.slice(0, 19).replace('T', ' '),
        region: ['North', 'South', 'East'][i % 3]!,
        v: i % 11,
      };
    });
  const queries: Array<Omit<Query, 'dataset'>> = [
    { groupBy: ['day:day'], measures: [{ key: '*', agg: 'count' }], sort: [{ key: 'day' }] },
    { groupBy: ['day:week', 'region'], measures: [{ key: 'v', agg: 'sum' }], sort: [{ key: 'day' }, { key: 'region' }] },
    { groupBy: ['at:month'], measures: [{ key: 'v', agg: 'avg' }], sort: [{ key: 'at' }] },
    { groupBy: ['at:quarter'], where: [{ key: 'day', op: 'between', value: ['2025-03-01', '2025-09-30'] }], measures: [{ key: '*', agg: 'count' }], sort: [{ key: 'at' }] },
    { groupBy: ['day:year'], where: [{ key: 'at', op: 'gte', value: '2025-06-01T00:00:00Z' }, { key: 'region', op: 'in', value: ['North'] }], measures: [{ key: '*', agg: 'count' }] },
    { where: [{ key: 'day', op: 'is_null' }], measures: [{ key: '*', agg: 'count' }] },
    { where: [{ key: 'day', op: 'eq', value: '2025-02-01' }], measures: [{ key: '*', agg: 'count' }] },
    { where: [{ key: 'day', op: 'contains', value: '2025-02' }], measures: [{ key: '*', agg: 'count' }] },
  ];
  const go = (q: Omit<Query, 'dataset'>, r: Row[]) => runQuery({ dataset: 'd:t', ...q }, { schema: dtSchema, rows: r });

  it('gives the same answers warm as cold, in any order', () => {
    const shared = make(2_000);
    const first = queries.map((q) => go(q, shared));
    const again = [...queries].reverse().map((q) => go(q, shared)).reverse();
    const cold = queries.map((q) => go(q, structuredClone(shared)));
    expect(again).toEqual(first);
    expect(cold).toEqual(first);
    expect(first[0]!.total).toBeGreaterThan(100);
  });

  it('buckets the rows a filter kept, not the rows at the same position', () => {
    const shared = make(600);
    go({ groupBy: ['day:month'], measures: [{ key: '*', agg: 'count' }] }, shared); // warm the cache unfiltered
    const where = [{ key: 'region', op: 'eq' as const, value: 'East' }];
    const viaFilter = go({ groupBy: ['day:month'], where, measures: [{ key: 'v', agg: 'sum' }], sort: [{ key: 'day' }] }, shared);
    const prefiltered = shared.filter((r) => r.region === 'East');
    const direct = go({ groupBy: ['day:month'], measures: [{ key: 'v', agg: 'sum' }], sort: [{ key: 'day' }] }, prefiltered);
    expect(viaFilter.rows).toEqual(direct.rows);
  });

  it('keeps datasets apart, even with the same column names', () => {
    const a = make(300);
    const b = make(300, 200);
    const q = { groupBy: ['day:month'], measures: [{ key: '*', agg: 'count' }], sort: [{ key: 'day' as const }] } as Omit<Query, 'dataset'>;
    const ra = go(q, a);
    const rb = go(q, b);
    expect(ra.rows).not.toEqual(rb.rows);
    expect(go(q, a).rows).toEqual(ra.rows);
    expect(go(q, structuredClone(b)).rows).toEqual(rb.rows);
  });

  it('treats rows as immutable per version: a new array is a new cache; rows added in place are seen', () => {
    const r: Row[] = [{ id: 1, day: '2025-01-05', at: null, region: 'North', v: 1 }];
    const q = { groupBy: ['day:month'], measures: [{ key: '*', agg: 'count' }], sort: [{ key: 'day' as const }] } as Omit<Query, 'dataset'>;
    expect(go(q, r).rows).toEqual([{ day: '2025-01', count: 1 }]);
    // Appending in place changes the length, which drops the cache.
    r.push({ id: 2, day: '2025-02-05', at: null, region: 'North', v: 1 });
    expect(go(q, r).rows).toEqual([{ day: '2025-01', count: 1 }, { day: '2025-02', count: 1 }]);
    // Editing a value in place is not seen (documented); the new version, a new array, is.
    r[0] = { ...r[0], day: '2025-03-05' };
    expect(go(q, r).rows).toEqual([{ day: '2025-01', count: 1 }, { day: '2025-02', count: 1 }]);
    expect(go(q, [...r]).rows).toEqual([{ day: '2025-02', count: 1 }, { day: '2025-03', count: 1 }]);
  });
});

describe('query engine: errors and guards', () => {
  it('names the widget and suggests the column', () => {
    expect(() => run({ where: [{ key: 'supplir', op: 'eq', value: 'x' }] }, { label: 'w:k3 (bar)' })).toThrow(
      'w:k3 (bar): query.where[0].key: "supplir" is not a column of d:po; did you mean "supplier"?',
    );
  });

  it('lists every static problem in a query', () => {
    const { issues } = analyzeQuery(
      {
        dataset: 'd:po',
        groupBy: ['regon', 'supplier:month', 'supplier'],
        measures: [{ key: 'supplier', agg: 'sum' }, { key: 'region', agg: 'avg', as: 'supplier' }, { key: '*', agg: 'sum' }],
        computed: [{ as: 'x', expr: 'nope + 1' }, { as: 'y', expr: 'a +' }, { as: 'supplier', expr: '1' }],
        sort: [{ key: 'qty' }],
      },
      schema,
    );
    expect(issues.map((i) => i.path)).toEqual([
      'query.groupBy[0]',
      'query.groupBy[1]',
      'query.groupBy[2]',
      'query.measures[0].agg',
      'query.measures[0].as', // "supplier" is already a grouped field
      'query.measures[1].agg',
      'query.measures[1].as',
      'query.measures[2].key',
      'query.computed[0].expr',
      'query.computed[1].expr',
      'query.computed[2].as',
      'query.sort[0].key',
    ]);
    expect(issues[0]!.message).toContain('did you mean "region"?');
    expect(issues[1]!.message).toContain('only date and datetime columns');
    expect(issues[9]!.message).toContain('at character');
  });

  it('stops at the group limit with an error naming the widget', () => {
    const many = { schema: [{ key: 'k', type: 'integer' as const }], rows: Array.from({ length: 6_000 }, (_, i) => ({ k: i })) };
    expect(() => runQuery({ dataset: 'd:x', groupBy: ['k'] }, many, { label: 'w:t (table)' })).toThrow(/w:t \(table\): the query makes more than 5,000 groups/);
    expect(() => runQuery({ dataset: 'd:x', groupBy: ['k'] }, many, { maxGroups: 10 })).toThrow(QueryError);
    expect(runQuery({ dataset: 'd:x', groupBy: ['k'] }, many, { maxGroups: 6_000 }).rows).toHaveLength(6_000);
  });

  it('stops when the time budget runs out', () => {
    let t = 0;
    const clock = () => (t += 1); // every check costs a millisecond
    const big = { schema: [{ key: 'k', type: 'integer' as const }], rows: Array.from({ length: 200_000 }, (_, i) => ({ k: i % 7 })) };
    try {
      runQuery({ dataset: 'd:x', where: [{ key: 'k', op: 'gt', value: 0 }] }, big, { budgetMs: 50, clock, label: 'w:k (kpi)' });
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(QueryError);
      expect((error as QueryError).code).toBe('over_budget');
      expect((error as Error).message).toMatch(/^w:k \(kpi\): the query ran past its 50 ms budget/);
    }
    // Without a budget the same query runs.
    expect(runQuery({ dataset: 'd:x', where: [{ key: 'k', op: 'gt', value: 0 }] }, big).total).toBeGreaterThan(0);
  });

  it('refuses filter conditions on columns the dataset lacks', () => {
    expect(() => run({}, { conditions: [{ key: 'nope', op: 'eq', value: 1 }] })).toThrow(/filter column "nope"/);
  });
});

describe('dates without a zone', () => {
  it('reads them as UTC, so server and browsers agree', () => {
    const data = { schema: [{ key: 'at', type: 'datetime' as const }], rows: [{ at: '2026-03-31 23:30' }, { at: '2026-04-01T00:30:00' }] };
    expect(runQuery({ dataset: 'd:x', where: [{ key: 'at', op: 'lt', value: '2026-04-01' }] }, data).rows).toEqual([{ at: '2026-03-31 23:30' }]);
    expect(bucketDate('2026-03-31T23:30:00', 'month')).toBe('2026-03');
    expect(bucketDate('2026-03-31T23:30:00+05:30', 'day')).toBe('2026-03-31');
    expect(bucketDate('2026-04-01T02:00:00+05:30', 'day')).toBe('2026-03-31');
  });
});

describe('the engine entry point', () => {
  it('loads neither Zod nor the doc package, so the Web Worker stays small', async () => {
    const { readFileSync } = await import('node:fs');
    const { join, dirname } = await import('node:path');
    const src = join(__dirname, '..', 'src');
    const seen = new Set<string>();
    const external = new Set<string>();
    const walk = (file: string) => {
      if (seen.has(file)) return;
      seen.add(file);
      const text = readFileSync(file, 'utf8');
      for (const m of text.matchAll(/^(?:import|export)\s+(?!type\b)[^;]*?from\s+'([^']+)'/gm)) {
        const spec = m[1]!;
        if (spec.startsWith('.')) walk(join(dirname(file), spec.replace(/\.js$/, '.ts')));
        else external.add(spec);
      }
    };
    walk(join(src, 'engine.ts'));
    expect([...external]).toEqual([]);
    expect(seen.size).toBeGreaterThan(5);
  });
});
