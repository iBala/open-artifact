/**
 * What a host's data endpoint serves (DASHBOARDS_PRD.md §5): its catalogue of
 * logical datasets, each with a JSON Schema for the params a dashboard may
 * send. An admin sets it on the host's registration; a dashboard's source
 * `{host_id, dataset, params}` is checked against it when the op lands and
 * again before every pull.
 *
 * Params are flat scalars (a dataset source carries nothing else), so the
 * schema language is the small part of JSON Schema that describes them:
 *
 *   { "type": "object",
 *     "properties": { "<name>": { "type": "string" | "number" | "integer" | "boolean" | "null" | [...],
 *                                  "enum": [...], "const": x,
 *                                  "minimum", "maximum", "minLength", "maxLength",
 *                                  "pattern", "format": "date" | "date-time",
 *                                  "title", "description", "default", "examples" } },
 *     "required": ["<name>", ...],
 *     "additionalProperties": false }      // the default: unknown params are refused
 *
 * Anything else is refused when the catalogue is saved, so a schema never
 * says more than is checked.
 */

import { ApiError } from '../errors.js';

type ParamType = 'string' | 'number' | 'integer' | 'boolean' | 'null';
const PARAM_TYPES: readonly ParamType[] = ['string', 'number', 'integer', 'boolean', 'null'];

export interface ParamSchema {
  type?: ParamType | ParamType[];
  enum?: Array<string | number | boolean | null>;
  const?: string | number | boolean | null;
  minimum?: number;
  maximum?: number;
  minLength?: number;
  maxLength?: number;
  pattern?: string;
  format?: 'date' | 'date-time';
  title?: string;
  description?: string;
  default?: unknown;
  examples?: unknown[];
}

export interface ParamsSchema {
  type: 'object';
  properties: Record<string, ParamSchema>;
  required: string[];
  additionalProperties: boolean;
}

export interface CatalogueEntry {
  description?: string;
  params: ParamsSchema;
}

export type DataCatalogue = Record<string, CatalogueEntry>;

const MAX_DATASETS = 200;
const MAX_PARAMS = 50;
const NAME = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/;
const PARAM_KEYWORDS = new Set(['type', 'enum', 'const', 'minimum', 'maximum', 'minLength', 'maxLength', 'pattern', 'format', 'title', 'description', 'default', 'examples']);
const OBJECT_KEYWORDS = new Set(['type', 'properties', 'required', 'additionalProperties', 'title', 'description', '$schema']);
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const DATETIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/;

const EMPTY_PARAMS: ParamsSchema = { type: 'object', properties: {}, required: [], additionalProperties: false };

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isScalar(value: unknown): value is string | number | boolean | null {
  return value === null || ['string', 'number', 'boolean'].includes(typeof value);
}

function fail(message: string): never {
  throw new ApiError('validation_failed', message);
}

function parseParam(raw: unknown, where: string): ParamSchema {
  if (!isObject(raw)) fail(`${where} must be an object such as {"type": "string"}.`);
  for (const key of Object.keys(raw)) {
    if (!PARAM_KEYWORDS.has(key)) {
      fail(`${where} uses "${key}", which is not supported. Params are scalars; use ${[...PARAM_KEYWORDS].join(', ')}.`);
    }
  }
  const out: ParamSchema = {};
  if (raw.type !== undefined) {
    const types = Array.isArray(raw.type) ? raw.type : [raw.type];
    if (!types.length || types.some((type) => !PARAM_TYPES.includes(type as ParamType))) {
      fail(`${where}.type must be one of ${PARAM_TYPES.join(', ')} (or a list of them).`);
    }
    out.type = Array.isArray(raw.type) ? (types as ParamType[]) : (raw.type as ParamType);
  }
  if (raw.enum !== undefined) {
    if (!Array.isArray(raw.enum) || !raw.enum.length || !raw.enum.every(isScalar)) fail(`${where}.enum must be a non-empty list of strings, numbers, booleans or null.`);
    out.enum = raw.enum as ParamSchema['enum'];
  }
  if (raw.const !== undefined) {
    if (!isScalar(raw.const)) fail(`${where}.const must be a string, number, boolean or null.`);
    out.const = raw.const;
  }
  for (const key of ['minimum', 'maximum'] as const) {
    if (raw[key] === undefined) continue;
    if (typeof raw[key] !== 'number' || !Number.isFinite(raw[key])) fail(`${where}.${key} must be a number.`);
    out[key] = raw[key] as number;
  }
  for (const key of ['minLength', 'maxLength'] as const) {
    if (raw[key] === undefined) continue;
    if (!Number.isInteger(raw[key]) || (raw[key] as number) < 0) fail(`${where}.${key} must be a whole number from 0.`);
    out[key] = raw[key] as number;
  }
  if (raw.pattern !== undefined) {
    if (typeof raw.pattern !== 'string' || raw.pattern.length > 500) fail(`${where}.pattern must be a regular expression of at most 500 characters.`);
    try {
      new RegExp(raw.pattern, 'u');
    } catch {
      fail(`${where}.pattern is not a valid regular expression.`);
    }
    out.pattern = raw.pattern;
  }
  if (raw.format !== undefined) {
    if (raw.format !== 'date' && raw.format !== 'date-time') fail(`${where}.format must be "date" or "date-time".`);
    out.format = raw.format;
  }
  for (const key of ['title', 'description'] as const) {
    if (raw[key] === undefined) continue;
    if (typeof raw[key] !== 'string') fail(`${where}.${key} must be text.`);
    out[key] = (raw[key] as string).slice(0, 1000);
  }
  if (raw.default !== undefined) out.default = raw.default;
  if (raw.examples !== undefined) {
    if (!Array.isArray(raw.examples)) fail(`${where}.examples must be a list.`);
    out.examples = raw.examples;
  }
  return out;
}

function parseParams(raw: unknown, where: string): ParamsSchema {
  if (raw === undefined || raw === null) return { ...EMPTY_PARAMS, properties: {}, required: [] };
  if (!isObject(raw)) fail(`${where} must be a JSON Schema object: {"type": "object", "properties": {...}, "required": [...]}.`);
  for (const key of Object.keys(raw)) {
    if (!OBJECT_KEYWORDS.has(key)) fail(`${where} uses "${key}", which is not supported. Use type, properties, required and additionalProperties.`);
  }
  if (raw.type !== undefined && raw.type !== 'object') fail(`${where}.type must be "object": params are named.`);
  const properties: Record<string, ParamSchema> = {};
  if (raw.properties !== undefined) {
    if (!isObject(raw.properties)) fail(`${where}.properties must be an object from param name to its schema.`);
    const names = Object.keys(raw.properties);
    if (names.length > MAX_PARAMS) fail(`${where} has ${names.length} params; at most ${MAX_PARAMS}.`);
    for (const name of names) {
      if (name === '__proto__' || !NAME.test(name)) fail(`${where}: "${name}" is not a usable param name.`);
      properties[name] = parseParam(raw.properties[name], `${where}.properties.${name}`);
    }
  }
  let required: string[] = [];
  if (raw.required !== undefined) {
    if (!Array.isArray(raw.required) || !raw.required.every((name) => typeof name === 'string')) fail(`${where}.required must be a list of param names.`);
    required = [...new Set(raw.required as string[])];
    const missing = required.filter((name) => !(name in properties));
    if (missing.length) fail(`${where}.required names ${missing.map((name) => `"${name}"`).join(', ')}, not in properties.`);
  }
  if (raw.additionalProperties !== undefined && typeof raw.additionalProperties !== 'boolean') {
    fail(`${where}.additionalProperties must be true or false.`);
  }
  return { type: 'object', properties, required, additionalProperties: raw.additionalProperties === true };
}

/** Checks and normalises a catalogue as an admin sends it. Throws a validation_failed that says what to fix. */
export function parseCatalogue(raw: unknown): DataCatalogue {
  if (!isObject(raw)) {
    fail('datasets must be an object from dataset name to {"description", "params"}, e.g. {"purchase_orders": {"params": {"type": "object", "properties": {"status": {"type": "string"}}}}}.');
  }
  const names = Object.keys(raw);
  if (names.length > MAX_DATASETS) fail(`datasets lists ${names.length}; at most ${MAX_DATASETS}.`);
  const out: DataCatalogue = {};
  for (const name of names) {
    if (name === '__proto__' || !NAME.test(name)) fail(`datasets: "${name}" is not a usable dataset name (letters, digits, . _ : -; up to 200).`);
    const entry = raw[name];
    if (!isObject(entry)) fail(`datasets.${name} must be an object: {"description"?, "params"?}.`);
    for (const key of Object.keys(entry)) {
      if (key !== 'description' && key !== 'params') fail(`datasets.${name} has "${key}"; only description and params are kept.`);
    }
    if (entry.description !== undefined && typeof entry.description !== 'string') fail(`datasets.${name}.description must be text.`);
    out[name] = {
      ...(typeof entry.description === 'string' ? { description: entry.description.slice(0, 2000) } : {}),
      params: parseParams(entry.params, `datasets.${name}.params`),
    };
  }
  return out;
}

/** The stored catalogue; an unreadable one reads as empty (nothing can be pulled). */
export function readCatalogue(stored: string | null | undefined): DataCatalogue {
  if (!stored) return {};
  try {
    return parseCatalogue(JSON.parse(stored));
  } catch {
    return {};
  }
}

function typeOf(value: string | number | boolean | null): ParamType[] {
  if (value === null) return ['null'];
  if (typeof value === 'boolean') return ['boolean'];
  if (typeof value === 'string') return ['string'];
  return Number.isInteger(value) ? ['integer', 'number'] : ['number'];
}

function describe(value: unknown): string {
  return JSON.stringify(value);
}

/**
 * Checks a source's params against one catalogue entry. Returns every
 * problem, each naming the param and what it should be; empty when fine.
 */
export function checkParams(entry: CatalogueEntry, params: Record<string, unknown> | undefined, label: string): string[] {
  const given = params ?? {};
  const schema = entry.params;
  const problems: string[] = [];
  const known = Object.keys(schema.properties);
  for (const name of schema.required) {
    if (!(name in given)) problems.push(`${label}: params.${name} is required${schema.properties[name]?.description ? ` (${schema.properties[name]!.description})` : ''}`);
  }
  for (const [name, value] of Object.entries(given)) {
    const rule = schema.properties[name];
    if (!rule) {
      if (!schema.additionalProperties) {
        problems.push(`${label}: params.${name} is not a param of this dataset${known.length ? `; it takes ${known.join(', ')}` : '; it takes none'}`);
      }
      continue;
    }
    if (!isScalar(value)) {
      problems.push(`${label}: params.${name} must be a string, number, boolean or null`);
      continue;
    }
    const where = `${label}: params.${name}`;
    if (rule.type !== undefined) {
      const wanted = Array.isArray(rule.type) ? rule.type : [rule.type];
      if (!typeOf(value).some((type) => wanted.includes(type))) {
        problems.push(`${where} is ${describe(value)}; it must be ${wanted.join(' or ')}`);
        continue;
      }
    }
    if (rule.const !== undefined && value !== rule.const) problems.push(`${where} must be ${describe(rule.const)}`);
    if (rule.enum !== undefined && !rule.enum.includes(value)) problems.push(`${where} is ${describe(value)}; it must be one of ${rule.enum.map(describe).join(', ')}`);
    if (typeof value === 'number') {
      if (rule.minimum !== undefined && value < rule.minimum) problems.push(`${where} is ${value}; the least it may be is ${rule.minimum}`);
      if (rule.maximum !== undefined && value > rule.maximum) problems.push(`${where} is ${value}; the most it may be is ${rule.maximum}`);
    }
    if (typeof value === 'string') {
      const length = [...value].length;
      if (rule.minLength !== undefined && length < rule.minLength) problems.push(`${where} must be at least ${rule.minLength} characters`);
      if (rule.maxLength !== undefined && length > rule.maxLength) problems.push(`${where} must be at most ${rule.maxLength} characters`);
      if (rule.pattern !== undefined && !new RegExp(rule.pattern, 'u').test(value)) problems.push(`${where} must match ${rule.pattern}`);
      if (rule.format === 'date' && !DATE.test(value)) problems.push(`${where} must be a date such as "2026-03-31"`);
      if (rule.format === 'date-time' && (!DATETIME.test(value) || Number.isNaN(Date.parse(value)))) {
        problems.push(`${where} must be an ISO date-time such as "2026-03-31T14:05:00Z"`);
      }
    }
  }
  return problems;
}
