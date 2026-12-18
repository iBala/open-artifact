/**
 * Datasets: schema inference, row checking and the size limits. The server
 * stores what prepareDataset returns as an immutable blob.
 */

import { thousands } from './format.js';
import type { Column, ColumnType, Row } from './schema.js';

export interface DatasetLimits {
  /** Default 100,000. */
  maxRows: number;
  /** Uncompressed JSON size of the rows, default 20 MB. */
  maxBytes: number;
}

/** Limits per dataset (§1). Above them, the host aggregates before sending. The admin can change them. */
export const DEFAULT_DATASET_LIMITS: DatasetLimits = { maxRows: 100_000, maxBytes: 20 * 1024 * 1024 };

export const MAX_COLUMNS = 500;
const MAX_REPORTED = 5;

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const DATETIME = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/;

function isPlainObject(v: unknown): v is Row {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** Bytes of a string as UTF-8, without TextEncoder. */
export function utf8Length(s: string): number {
  let bytes = 0;
  for (let i = 0; i < s.length; i += 1) {
    const c = s.charCodeAt(i);
    if (c < 0x80) bytes += 1;
    else if (c < 0x800) bytes += 2;
    else if (c >= 0xd800 && c <= 0xdbff) {
      bytes += 4;
      i += 1;
    } else bytes += 3;
  }
  return bytes;
}

function typeOfValues(values: unknown[]): ColumnType {
  let seen = false;
  let allBool = true;
  let allNum = true;
  let allInt = true;
  let allDate = true;
  let allDateTime = true;
  for (const v of values) {
    if (v === null || v === undefined || v === '') continue;
    seen = true;
    if (typeof v !== 'boolean') allBool = false;
    if (typeof v !== 'number' || !Number.isFinite(v)) {
      allNum = false;
      allInt = false;
    } else if (!Number.isInteger(v)) allInt = false;
    if (typeof v !== 'string' || !DATE.test(v)) allDate = false;
    if (typeof v !== 'string' || !(DATETIME.test(v) || DATE.test(v))) allDateTime = false;
  }
  if (!seen) return 'string';
  if (allBool) return 'boolean';
  if (allInt) return 'integer';
  if (allNum) return 'number';
  if (allDate) return 'date';
  if (allDateTime) return 'datetime';
  return 'string';
}

/** A schema read from the rows: every key in first-seen order, typed by its values. */
export function inferSchema(rows: Row[]): Column[] {
  const keys: string[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    if (!isPlainObject(row)) continue;
    for (const key of Object.keys(row)) {
      if (!seen.has(key)) {
        seen.add(key);
        keys.push(key);
      }
    }
  }
  return keys.map((key) => ({ key, type: typeOfValues(rows.map((r) => (isPlainObject(r) ? r[key] : undefined))) }));
}

/** A value made to fit a column type, or an error saying why it cannot. */
export function coerceValue(value: unknown, type: ColumnType): { value: unknown } | { error: string } {
  if (value === null || value === undefined || value === '') return { value: null };
  switch (type) {
    case 'number':
    case 'integer': {
      let n: number | null = null;
      if (typeof value === 'number') n = value;
      else if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) n = Number(value);
      if (n === null || !Number.isFinite(n)) return { error: `${JSON.stringify(value)} is not a number` };
      if (type === 'integer' && !Number.isInteger(n)) return { error: `${n} is not a whole number` };
      return { value: n };
    }
    case 'boolean':
      if (typeof value === 'boolean') return { value };
      if (value === 'true' || value === 1) return { value: true };
      if (value === 'false' || value === 0) return { value: false };
      return { error: `${JSON.stringify(value)} is not true or false` };
    case 'date':
      if (typeof value === 'string' && DATE.test(value)) return { value };
      if (typeof value === 'string' && DATETIME.test(value)) return { value: value.slice(0, 10) };
      return { error: `${JSON.stringify(value)} is not a date (YYYY-MM-DD)` };
    case 'datetime':
      if (typeof value === 'string' && (DATETIME.test(value) || DATE.test(value)) && !Number.isNaN(Date.parse(value))) return { value };
      return { error: `${JSON.stringify(value)} is not an ISO date-time such as "2026-03-31T14:05:00Z"` };
    case 'string':
      if (typeof value === 'object') return { error: 'nested objects and lists are not allowed; flatten them into columns' };
      return { value: String(value) };
  }
}

export interface PreparedDataset {
  schema: Column[];
  rows: Row[];
  /** Uncompressed size of the rows as JSON. */
  bytes: number;
}

export interface PrepareResult {
  ok: boolean;
  dataset?: PreparedDataset;
  errors: string[];
}

/**
 * Checks rows against a schema (or infers one), coerces values to their
 * column types, and enforces the limits. Rows come back holding exactly the
 * schema's columns, in order. `label` names the dataset in errors.
 */
export function prepareDataset(
  input: { schema?: Column[]; rows: unknown },
  options: { limits?: Partial<DatasetLimits>; label?: string } = {},
): PrepareResult {
  const label = options.label ?? 'the dataset';
  const limits = { ...DEFAULT_DATASET_LIMITS, ...options.limits };
  // One object stands for a scalar dataset: one row.
  const rawRows = isPlainObject(input.rows) ? [input.rows] : input.rows;
  if (!Array.isArray(rawRows)) return { ok: false, errors: [`${label}: rows must be a list of objects, or one object for a single row`] };
  if (rawRows.length > limits.maxRows) {
    return {
      ok: false,
      errors: [`${label}: ${thousands(rawRows.length)} rows is over the limit of ${thousands(limits.maxRows)}; aggregate before sending (e.g. one row per day and region)`],
    };
  }
  const bad = rawRows.findIndex((r) => !isPlainObject(r));
  if (bad >= 0) return { ok: false, errors: [`${label}: rows[${bad}] is not an object; each row is {"column": value, ...}`] };
  const rows = rawRows as Row[];

  const schema = input.schema && input.schema.length > 0 ? input.schema : inferSchema(rows);
  const errors: string[] = [];
  if (schema.length === 0) return { ok: false, errors: [`${label}: no columns; send a schema, or rows with at least one field`] };
  if (schema.length > MAX_COLUMNS) return { ok: false, errors: [`${label}: ${schema.length} columns is over the limit of ${MAX_COLUMNS}`] };
  const keys = new Set<string>();
  for (const col of schema) {
    if (col.key === '__proto__') errors.push(`${label}: "__proto__" cannot be a column name`);
    if (keys.has(col.key)) errors.push(`${label}: column "${col.key}" appears twice in the schema`);
    keys.add(col.key);
  }
  if (errors.length) return { ok: false, errors };

  let problems = 0;
  const report = (msg: string) => {
    problems += 1;
    if (problems <= MAX_REPORTED) errors.push(msg);
  };
  const out: Row[] = new Array(rows.length);
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i]!;
    for (const key of Object.keys(row)) {
      if (!keys.has(key)) report(`${label}: rows[${i}] has "${key}", which is not in the schema; add it to the schema or leave it out`);
    }
    const clean: Row = {};
    for (const col of schema) {
      const coerced = coerceValue(row[col.key], col.type);
      if ('error' in coerced) {
        report(`${label}: rows[${i}].${col.key}: ${coerced.error} (column "${col.key}" is ${col.type})`);
        clean[col.key] = null;
      } else clean[col.key] = coerced.value;
    }
    out[i] = clean;
  }
  if (problems > MAX_REPORTED) errors.push(`${label}: and ${problems - MAX_REPORTED} more problems like these`);
  if (errors.length) return { ok: false, errors };

  const bytes = utf8Length(JSON.stringify(out));
  if (bytes > limits.maxBytes) {
    const mb = (n: number) => `${(n / 1024 / 1024).toFixed(1)} MB`;
    return { ok: false, errors: [`${label}: the rows come to ${mb(bytes)}, over the limit of ${mb(limits.maxBytes)}; aggregate or trim columns before sending`] };
  }
  return { ok: true, dataset: { schema, rows: out, bytes }, errors: [] };
}

/** Whether the shape of the data changed: columns added, removed, renamed or retyped. */
export function schemaChanged(before: Column[] | undefined, after: Column[]): boolean {
  if (!before) return true;
  if (before.length !== after.length) return true;
  return before.some((c, i) => c.key !== after[i]!.key || c.type !== after[i]!.type);
}

/** Columns in `before` that `after` no longer has. */
export function removedColumns(before: Column[], after: Column[]): string[] {
  const keep = new Set(after.map((c) => c.key));
  return before.filter((c) => !keep.has(c.key)).map((c) => c.key);
}
