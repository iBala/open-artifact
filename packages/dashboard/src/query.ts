/**
 * The query engine. Pure TypeScript with no browser or Node globals: the
 * browser runs it in a Web Worker for viewing, and the server runs the same
 * code for read_dashboard and headline_summary, so the two cannot disagree.
 *
 * Order: filter (dashboard filters AND the widget's where) → groupBy and
 * measures → computed → sort → limit.
 *
 * Guards: at most `maxGroups` groups (5,000 by default) and, when given, a
 * time budget (the server passes 50 ms). Breaking either throws a QueryError
 * that names the widget, so one bad widget cannot freeze a page or a server.
 */

import { closest, didYouMean } from './didyoumean.js';
import { evalExpr, exprFields, exprIsBoolean, ExprError, parseExpr, type Expr } from './expr.js';
import type { Aggregation, Column, ColumnType, Condition, DatasetRows, Query, Row, TimeGrain } from './schema.js';

export const DEFAULT_MAX_GROUPS = 5_000;
/** The server's time budget per query, in milliseconds (PRD §1). */
export const SERVER_QUERY_BUDGET_MS = 50;

const GRAINS: readonly TimeGrain[] = ['day', 'week', 'month', 'quarter', 'year'];

export interface QueryOptions {
  /** Extra conditions, from the dashboard's filters. ANDed with the query's where. */
  conditions?: Condition[];
  /** Default 5,000. */
  maxGroups?: number;
  /** Stop after this many milliseconds of work. */
  budgetMs?: number;
  /** The clock the budget is measured with. Default Date.now. */
  clock?: () => number;
  /** Prefix for error messages, e.g. "w:k3 (bar)". */
  label?: string;
}

export interface QueryResult {
  columns: Column[];
  rows: Row[];
  /** Rows before the limit. */
  total: number;
  truncated: boolean;
}

export type QueryErrorCode = 'invalid_query' | 'too_many_groups' | 'over_budget';

export class QueryError extends Error {
  constructor(
    readonly code: QueryErrorCode,
    message: string,
    readonly label?: string,
  ) {
    super(label ? `${label}: ${message}` : message);
  }
}

export interface QueryIssue {
  /** Where in the query, e.g. "query.measures[1].key". */
  path: string;
  message: string;
}

// --- static analysis ----------------------------------------------------------

export interface ParsedGroup {
  key: string;
  grain: TimeGrain | null;
}

export function parseGroupKey(entry: string): ParsedGroup {
  const at = entry.lastIndexOf(':');
  if (at > 0) {
    const grain = entry.slice(at + 1) as TimeGrain;
    if (GRAINS.includes(grain)) return { key: entry.slice(0, at), grain };
  }
  return { key: entry, grain: null };
}

export function measureName(m: { key: string; agg: Aggregation; as?: string }): string {
  return m.as ?? (m.key === '*' ? 'count' : m.key);
}

function measureType(agg: Aggregation, source: Column | undefined): ColumnType {
  if (agg === 'count' || agg === 'count_distinct') return 'integer';
  if (agg === 'sum') return source?.type === 'integer' ? 'integer' : 'number';
  if (agg === 'avg') return 'number';
  return source?.type ?? 'string';
}

const NUMERIC = new Set<ColumnType>(['number', 'integer']);

/**
 * Checks a query against a dataset's columns without running it, and works
 * out the fields its result has. Each issue names where it is and, when it
 * can, what was meant.
 */
export function analyzeQuery(query: Query, schema: Column[], datasetLabel = query.dataset): { columns: Column[]; issues: QueryIssue[] } {
  const issues: QueryIssue[] = [];
  const byKey = new Map(schema.map((c) => [c.key, c]));
  const keys = schema.map((c) => c.key);
  const notAColumn = (path: string, key: string) =>
    issues.push({ path, message: `"${key}" is not a column of ${datasetLabel}${didYouMean(key, keys)}` });

  (query.where ?? []).forEach((c, i) => {
    if (!byKey.has(c.key)) notAColumn(`query.where[${i}].key`, c.key);
  });

  const aggregated = (query.groupBy?.length ?? 0) > 0 || (query.measures?.length ?? 0) > 0;
  let columns: Column[];
  if (!aggregated) {
    columns = [...schema];
  } else {
    columns = [];
    const seen = new Set<string>();
    (query.groupBy ?? []).forEach((entry, i) => {
      const { key, grain } = parseGroupKey(entry);
      const col = byKey.get(key);
      if (!col) {
        notAColumn(`query.groupBy[${i}]`, key);
        return;
      }
      if (grain && col.type !== 'date' && col.type !== 'datetime') {
        issues.push({ path: `query.groupBy[${i}]`, message: `"${key}" is a ${col.type} column; only date and datetime columns group by "${grain}"` });
      }
      if (seen.has(key)) issues.push({ path: `query.groupBy[${i}]`, message: `"${key}" is grouped twice` });
      seen.add(key);
      columns.push(grain ? { ...col, type: grain === 'day' || grain === 'week' ? 'date' : 'string', format: undefined } : col);
    });
    (query.measures ?? []).forEach((m, i) => {
      const name = measureName(m);
      if (m.key === '*') {
        if (m.agg !== 'count') issues.push({ path: `query.measures[${i}].key`, message: `"*" only works with "count"; name a column to ${m.agg}` });
      } else if (!byKey.has(m.key)) {
        notAColumn(`query.measures[${i}].key`, m.key);
      } else if ((m.agg === 'sum' || m.agg === 'avg') && !NUMERIC.has(byKey.get(m.key)!.type)) {
        issues.push({ path: `query.measures[${i}].agg`, message: `"${m.agg}" needs a number column, and "${m.key}" is ${byKey.get(m.key)!.type}; use count, count_distinct, min, max, first or last` });
      }
      if (seen.has(name)) {
        issues.push({ path: `query.measures[${i}].as`, message: `the result already has a field "${name}"; give this measure a different "as"` });
      }
      seen.add(name);
      const source = byKey.get(m.key);
      const col: Column = { key: name, type: measureType(m.agg, source) };
      if (source && m.agg !== 'count' && m.agg !== 'count_distinct') {
        if (source.format) col.format = source.format;
        if (source.currency) col.currency = source.currency;
        if (source.unit) col.unit = source.unit;
        if (source.label && !m.as) col.label = source.label;
      }
      columns.push(col);
    });
  }

  (query.computed ?? []).forEach((c, i) => {
    let expr: Expr;
    try {
      expr = parseExpr(c.expr);
    } catch (error) {
      const at = error instanceof ExprError ? ` (at character ${error.at + 1})` : '';
      issues.push({ path: `query.computed[${i}].expr`, message: `${error instanceof Error ? error.message : String(error)}${at}` });
      return;
    }
    const available = columns.map((col) => col.key);
    for (const field of exprFields(expr)) {
      if (!available.includes(field)) {
        const where = aggregated ? 'the grouped result' : datasetLabel;
        issues.push({ path: `query.computed[${i}].expr`, message: `"${field}" is not a field of ${where}${didYouMean(field, available)}` });
      }
    }
    if (available.includes(c.as)) {
      issues.push({ path: `query.computed[${i}].as`, message: `the result already has a field "${c.as}"; pick another name` });
    }
    columns.push({ key: c.as, type: exprIsBoolean(expr) ? 'boolean' : 'number' });
  });

  const outKeys = columns.map((c) => c.key);
  (query.sort ?? []).forEach((s, i) => {
    if (!outKeys.includes(s.key)) {
      issues.push({ path: `query.sort[${i}].key`, message: `"${s.key}" is not a field of the result${didYouMean(s.key, outKeys)}` });
    }
  });
  return { columns, issues };
}

// --- running ----------------------------------------------------------------------

/** A comparable form of a value for a column type; null when missing or unreadable. */
function normalize(value: unknown, type: ColumnType | undefined): number | string | boolean | null {
  if (value === null || value === undefined || value === '') return null;
  switch (type) {
    case 'number':
    case 'integer': {
      if (typeof value === 'number') return Number.isFinite(value) ? value : null;
      if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) return Number(value);
      if (typeof value === 'boolean') return value ? 1 : 0;
      return null;
    }
    case 'date':
    case 'datetime': {
      if (typeof value === 'number') return Number.isFinite(value) ? value : null;
      if (typeof value !== 'string') return null;
      const t = parseTime(value);
      return t;
    }
    case 'boolean':
      if (typeof value === 'boolean') return value;
      if (value === 'true' || value === 1) return true;
      if (value === 'false' || value === 0) return false;
      return null;
    case 'string':
      return typeof value === 'object' ? JSON.stringify(value) : String(value);
    default:
      if (typeof value === 'object') return JSON.stringify(value);
      return typeof value === 'number' || typeof value === 'boolean' ? value : String(value);
  }
}

/** Milliseconds since the epoch for an ISO date or datetime; a bare date is UTC midnight. */
export function parseTime(value: string): number | null {
  if (!/^\d{4}-\d{2}(-\d{2})?/.test(value)) return null;
  let text = value.length === 7 ? `${value}-01` : value.replace(/^(\d{4}-\d{2}-\d{2}) /, '$1T');
  // A date-time without a zone is read as UTC, so the server and every browser agree.
  if (/T\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(text)) text += 'Z';
  const t = Date.parse(text);
  return Number.isNaN(t) ? null : t;
}

function cmp(a: number | string | boolean | null, b: number | string | boolean | null): number {
  if (a === b) return 0;
  if (a === null) return 1; // nulls last
  if (b === null) return -1;
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  if (typeof a === 'boolean' && typeof b === 'boolean') return a ? 1 : -1;
  const sa = String(a);
  const sb = String(b);
  return sa < sb ? -1 : sa > sb ? 1 : 0;
}

type Predicate = (row: Row, index: number) => boolean;
type Normalized = number | string | boolean | null;

/**
 * Compiles a condition into a predicate. `index` is the row's place in
 * `source`, the dataset's full rows; date and datetime columns read their
 * parsed times from the per-dataset cache instead of parsing every row again.
 */
function compileCondition(c: Condition, type: ColumnType | undefined, source: Row[]): Predicate {
  const key = c.key;
  const one = (v: unknown) => normalize(v, type);
  let value: (row: Row, index: number) => Normalized = (row) => normalize(row[key], type);
  if ((type === 'date' || type === 'datetime') && c.op !== 'contains' && c.op !== 'starts_with') {
    const times = parsedTimes(source, key, type);
    value = (_row, index) => {
      const t = times[index]!;
      return Number.isNaN(t) ? null : t;
    };
  }
  switch (c.op) {
    case 'is_null':
      return (row, i) => value(row, i) === null;
    case 'not_null':
      return (row, i) => value(row, i) !== null;
    case 'eq': {
      const target = one(c.value);
      if (target === null) return (row, i) => value(row, i) === null;
      return (row, i) => value(row, i) === target;
    }
    case 'ne': {
      const target = one(c.value);
      if (target === null) return (row, i) => value(row, i) !== null;
      return (row, i) => value(row, i) !== target;
    }
    case 'gt':
    case 'gte':
    case 'lt':
    case 'lte': {
      const target = one(c.value);
      if (target === null) return () => false;
      const op = c.op;
      return (row, i) => {
        const v = value(row, i);
        if (v === null) return false;
        const d = cmp(v, target);
        return op === 'gt' ? d > 0 : op === 'gte' ? d >= 0 : op === 'lt' ? d < 0 : d <= 0;
      };
    }
    case 'between': {
      const [lo, hi] = (c.value as unknown[]).map(one);
      return (row, i) => {
        const v = value(row, i);
        if (v === null) return false;
        return (lo === null || lo === undefined || cmp(v, lo) >= 0) && (hi === null || hi === undefined || cmp(v, hi) <= 0);
      };
    }
    case 'in':
    case 'not_in': {
      const list = (c.value as unknown[]).map(one);
      const set = new Set(list);
      const wantsNull = list.includes(null);
      const inside = (row: Row, i: number) => {
        const v = value(row, i);
        return v === null ? wantsNull : set.has(v);
      };
      return c.op === 'in' ? inside : (row, i) => !inside(row, i);
    }
    case 'contains':
    case 'starts_with': {
      const needle = String(c.value ?? '').toLowerCase();
      const starts = c.op === 'starts_with';
      return (row) => {
        const v = row[key];
        if (v === null || v === undefined) return false;
        const hay = String(v).toLowerCase();
        return starts ? hay.startsWith(needle) : hay.includes(needle);
      };
    }
  }
}

const pad = (n: number) => String(n).padStart(2, '0');
const PLAIN_DATE = /^\d{4}-\d{2}-\d{2}(?:$|[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?Z?$)/;

/** The bucket a date falls in: day/week "2026-03-02", month "2026-03", quarter "2026-Q1", year "2026". */
export function bucketDate(value: unknown, grain: TimeGrain): string | null {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  // Fast path: a plain date, or a UTC datetime, buckets by slicing the text.
  if (typeof value === 'string' && grain !== 'week' && PLAIN_DATE.test(value)) {
    const month = Number(value.slice(5, 7));
    if (month >= 1 && month <= 12) {
      if (grain === 'day') return value.slice(0, 10);
      if (grain === 'month') return value.slice(0, 7);
      if (grain === 'year') return value.slice(0, 4);
      return `${value.slice(0, 4)}-Q${Math.floor((month - 1) / 3) + 1}`;
    }
  }
  const t = typeof value === 'number' ? value : parseTime(value);
  if (t === null) return null;
  // Keep the calendar date as written; for datetimes, the UTC date.
  const d = new Date(t);
  const y = d.getUTCFullYear();
  const m = d.getUTCMonth() + 1;
  switch (grain) {
    case 'day':
      return `${y}-${pad(m)}-${pad(d.getUTCDate())}`;
    case 'week': {
      const dow = (d.getUTCDay() + 6) % 7; // Monday = 0
      const monday = new Date(Date.UTC(y, d.getUTCMonth(), d.getUTCDate() - dow));
      return `${monday.getUTCFullYear()}-${pad(monday.getUTCMonth() + 1)}-${pad(monday.getUTCDate())}`;
    }
    case 'month':
      return `${y}-${pad(m)}`;
    case 'quarter':
      return `${y}-Q${Math.floor((m - 1) / 3) + 1}`;
    case 'year':
      return String(y);
  }
}

// --- parsed date columns, cached per dataset --------------------------------------

/**
 * Parsed date columns, kept per dataset rows array so that every widget
 * filtering or bucketing the same date column parses it once, not once each.
 *
 * Rows are treated as immutable for a dataset version: a new version is a new
 * array, which starts with an empty cache, and the old one's entries go with
 * it (a WeakMap). Changing a value inside a row in place is not seen. Adding or
 * removing rows in place is: the cache is dropped when the length changes.
 */
interface ColumnCache {
  length: number;
  entries: Map<string, Float64Array | Array<string | null>>;
}

const COLUMN_CACHE = new WeakMap<Row[], ColumnCache>();

function cachedColumn<T extends Float64Array | Array<string | null>>(rows: Row[], key: string, build: () => T): T {
  let cache = COLUMN_CACHE.get(rows);
  if (!cache || cache.length !== rows.length) {
    cache = { length: rows.length, entries: new Map() };
    COLUMN_CACHE.set(rows, cache);
  }
  let entry = cache.entries.get(key);
  if (entry === undefined) {
    entry = build();
    cache.entries.set(key, entry);
  }
  return entry as T;
}

/** Each row's time for a date or datetime column, in ms; NaN where missing or unreadable. */
function parsedTimes(rows: Row[], key: string, type: 'date' | 'datetime'): Float64Array {
  return cachedColumn(rows, `t\u0000${type}\u0000${key}`, () => {
    const out = new Float64Array(rows.length);
    for (let i = 0; i < rows.length; i += 1) {
      const t = normalize(rows[i]![key], type);
      out[i] = typeof t === 'number' ? t : Number.NaN;
    }
    return out;
  });
}

/** Each row's bucket for "column:grain", as bucketDate gives it. */
function dateBuckets(rows: Row[], key: string, grain: TimeGrain): Array<string | null> {
  return cachedColumn(rows, `b\u0000${grain}\u0000${key}`, () => rows.map((row) => bucketDate(row[key], grain)));
}

interface Acc {
  add(value: unknown): void;
  result(): unknown;
}

function accumulator(agg: Aggregation, key: string, type: ColumnType | undefined): Acc {
  const num = (v: unknown) => normalize(v, 'number') as number | null;
  switch (agg) {
    case 'sum': {
      let sum = 0;
      let seen = false;
      return {
        add: (v) => {
          const n = num(v);
          if (n !== null) {
            sum += n;
            seen = true;
          }
        },
        result: () => (seen ? sum : null),
      };
    }
    case 'avg': {
      let sum = 0;
      let count = 0;
      return {
        add: (v) => {
          const n = num(v);
          if (n !== null) {
            sum += n;
            count += 1;
          }
        },
        result: () => (count ? sum / count : null),
      };
    }
    case 'min':
    case 'max': {
      let best: unknown = null;
      let bestNorm: number | string | boolean | null = null;
      const sign = agg === 'min' ? -1 : 1;
      return {
        add: (v) => {
          const n = normalize(v, type);
          if (n === null) return;
          if (bestNorm === null || cmp(n, bestNorm) * sign > 0) {
            best = v;
            bestNorm = n;
          }
        },
        result: () => best,
      };
    }
    case 'count': {
      let count = 0;
      const all = key === '*';
      return {
        add: (v) => {
          if (all || (v !== null && v !== undefined && v !== '')) count += 1;
        },
        result: () => count,
      };
    }
    case 'count_distinct': {
      const set = new Set<unknown>();
      return {
        add: (v) => {
          const n = normalize(v, type);
          if (n !== null) set.add(n);
        },
        result: () => set.size,
      };
    }
    case 'first': {
      let value: unknown = null;
      let done = false;
      return {
        add: (v) => {
          if (!done && v !== null && v !== undefined) {
            value = v;
            done = true;
          }
        },
        result: () => value,
      };
    }
    case 'last': {
      let value: unknown = null;
      return {
        add: (v) => {
          if (v !== null && v !== undefined) value = v;
        },
        result: () => value,
      };
    }
  }
}

class Budget {
  private readonly start: number;
  private ticks = 0;

  constructor(
    private readonly ms: number | undefined,
    private readonly clock: () => number,
    private readonly label: string | undefined,
  ) {
    this.start = ms === undefined ? 0 : clock();
  }

  /** Call once per unit of work; checks the clock every 1,024 units. */
  tick(): void {
    if (this.ms === undefined) return;
    this.ticks += 1;
    if ((this.ticks & 1023) === 0) this.check();
  }

  check(): void {
    if (this.ms === undefined) return;
    if (this.clock() - this.start > this.ms) {
      throw new QueryError(
        'over_budget',
        `the query ran past its ${this.ms} ms budget; narrow it with where or filters, group by fewer fields, or have the host aggregate the data before sending it`,
        this.label,
      );
    }
  }
}

/**
 * Runs a query over a dataset's rows. Throws QueryError for a query that does
 * not fit the dataset, makes too many groups or runs out of time.
 */
export function runQuery(query: Query, data: DatasetRows, options: QueryOptions = {}): QueryResult {
  const label = options.label;
  const { columns, issues } = analyzeQuery(query, data.schema);
  if (issues.length > 0) {
    throw new QueryError('invalid_query', issues.map((i) => `${i.path}: ${i.message}`).join('; '), label);
  }
  const conditionIssues = (options.conditions ?? []).filter((c) => !data.schema.some((col) => col.key === c.key));
  if (conditionIssues.length > 0) {
    throw new QueryError('invalid_query', `filter column "${conditionIssues[0]!.key}" is not in ${query.dataset}`, label);
  }

  const budget = new Budget(options.budgetMs, options.clock ?? Date.now, label);
  const types = new Map(data.schema.map((c) => [c.key, c.type]));
  const predicates = [...(options.conditions ?? []), ...(query.where ?? [])].map((c) => compileCondition(c, types.get(c.key), data.rows));

  // 1. filter. `sourceIndex[i]` is where rows[i] sits in data.rows (null: the same place).
  let rows: Row[];
  let sourceIndex: number[] | null = null;
  if (predicates.length === 0) {
    rows = data.rows;
  } else {
    rows = [];
    sourceIndex = [];
    for (let i = 0; i < data.rows.length; i += 1) {
      budget.tick();
      const row = data.rows[i]!;
      let keep = true;
      for (const p of predicates) {
        if (!p(row, i)) {
          keep = false;
          break;
        }
      }
      if (keep) {
        rows.push(row);
        sourceIndex.push(i);
      }
    }
  }

  // 2. group and measure
  const groupBy = (query.groupBy ?? []).map(parseGroupKey);
  const measures = query.measures ?? [];
  if (groupBy.length > 0 || measures.length > 0) {
    const maxGroups = options.maxGroups ?? DEFAULT_MAX_GROUPS;
    const groups = new Map<string, { keys: unknown[]; accs: Acc[] }>();
    const makeAccs = () => measures.map((m) => accumulator(m.agg, m.key, types.get(m.key)));
    if (groupBy.length === 0) groups.set('', { keys: [], accs: makeAccs() });
    const buckets = groupBy.map((g) => (g.grain ? dateBuckets(data.rows, g.key, g.grain) : null));
    for (let r = 0; r < rows.length; r += 1) {
      budget.tick();
      const row = rows[r]!;
      const source = sourceIndex ? sourceIndex[r]! : r;
      const keys = groupBy.map((g, gi) => {
        const bucketed = buckets[gi];
        if (bucketed) return bucketed[source] ?? null;
        const v = row[g.key];
        return v === undefined || v === '' ? null : v;
      });
      const normal = keys.map((k, i) => normalize(k, groupBy[i]!.grain ? 'string' : types.get(groupBy[i]!.key)));
      const id = normal.length === 0 ? '' : normal.length === 1 ? `${typeof normal[0]}:${String(normal[0])}` : JSON.stringify(normal);
      let group = groups.get(id);
      if (!group) {
        if (groups.size >= maxGroups) {
          throw new QueryError(
            'too_many_groups',
            `the query makes more than ${String(maxGroups).replace(/\B(?=(\d{3})+(?!\d))/g, ',')} groups; group by fewer or coarser fields (e.g. "date:month"), or filter first`,
            label,
          );
        }
        group = { keys, accs: makeAccs() };
        groups.set(id, group);
      }
      measures.forEach((m, i) => group!.accs[i]!.add(m.key === '*' ? 1 : row[m.key]));
    }
    rows = [];
    for (const group of groups.values()) {
      budget.tick();
      const out: Row = {};
      groupBy.forEach((g, i) => {
        out[g.key] = group.keys[i] ?? null;
      });
      measures.forEach((m, i) => {
        out[measureName(m)] = group.accs[i]!.result();
      });
      rows.push(out);
    }
  }

  // 3. computed
  const computed = (query.computed ?? []).map((c) => ({ as: c.as, expr: parseExpr(c.expr) }));
  if (computed.length > 0) {
    rows = rows.map((row) => {
      budget.tick();
      const out: Row = { ...row };
      for (const c of computed) out[c.as] = evalExpr(c.expr, out);
      return out;
    });
  }
  budget.check();

  // 4. sort
  const outTypes = new Map(columns.map((c) => [c.key, c.type]));
  const sort = query.sort ?? [];
  if (sort.length > 0) {
    const keyed = rows.map((row, index) => ({ row, index, keys: sort.map((s) => normalize(row[s.key], outTypes.get(s.key))) }));
    keyed.sort((a, b) => {
      for (let i = 0; i < sort.length; i += 1) {
        const av = a.keys[i]!;
        const bv = b.keys[i]!;
        // Nulls go last whichever way the sort runs.
        if (av === null || bv === null) {
          if (av === bv) continue;
          return av === null ? 1 : -1;
        }
        const d = cmp(av, bv);
        if (d !== 0) return sort[i]!.dir === 'desc' ? -d : d;
      }
      return a.index - b.index;
    });
    rows = keyed.map((k) => k.row);
  }
  budget.check();

  // 5. limit
  const total = rows.length;
  const limited = query.limit !== undefined && rows.length > query.limit ? rows.slice(0, query.limit) : rows;
  return { columns, rows: limited, total, truncated: limited.length < total };
}

/** A did-you-mean for a field among the result's fields, for callers outside the engine. */
export function suggestField(field: string, columns: Column[]): string | null {
  return closest(
    field,
    columns.map((c) => c.key),
  );
}
