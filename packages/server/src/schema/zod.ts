/**
 * Zod as the one schema source (DASHBOARDS_PRD.md F3).
 *
 * A tool's or a route's input is defined once in Zod. From that one
 * definition come the MCP tool's inputSchema (JSON Schema), the REST route's
 * validation, and the OpenAPI request body, so the ways in cannot drift.
 */

import { z, type ZodType } from 'zod';
import { ApiError } from '../errors.js';

/**
 * The JSON Schema of an input, as MCP's inputSchema and OpenAPI want it: the
 * input side (defaults optional), with no $schema key, and objects open to
 * extra properties, as the hand-written schemas always were.
 */
export function jsonSchemaOf(schema: ZodType): Record<string, unknown> {
  const json = z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any' }) as Record<string, unknown>;
  delete json.$schema;
  return stripClosedObjects(json) as Record<string, unknown>;
}

function stripClosedObjects(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripClosedObjects);
  if (typeof value !== 'object' || value === null) return value;
  const out: Record<string, unknown> = {};
  for (const [key, inner] of Object.entries(value)) {
    if (key === 'additionalProperties' && inner === false) continue;
    // Noise Zod adds that the hand-written schemas never had.
    if (key === 'minimum' && inner === Number.MIN_SAFE_INTEGER) continue;
    if (key === 'maximum' && inner === Number.MAX_SAFE_INTEGER) continue;
    if (key === 'propertyNames' && JSON.stringify(inner) === '{"type":"string"}') continue;
    out[key] = stripClosedObjects(inner);
  }
  return out;
}

/** Validates input against a schema, refusing it with a sentence that names the field. */
export function parseInput<T>(schema: ZodType<T>, value: unknown, what = 'The input'): T {
  const parsed = schema.safeParse(value);
  if (parsed.success) return parsed.data;
  throw new ApiError('validation_failed', describeIssues(parsed.error, what, value), {
    issues: parsed.error.issues.map((issue) => ({ path: issue.path.join('.'), message: issue.message })),
  });
}

/** The first few problems, each with where it is. */
export function describeIssues(error: z.ZodError, what = 'The input', input?: unknown): string {
  const parts = error.issues.slice(0, 5).map((issue) => {
    const where = issue.path.length ? issue.path.join('.') : what;
    if (issue.code === 'invalid_type' && issue.path.length && valueAt(input, issue.path) === undefined) {
      return `${where} is required.`;
    }
    return `${where}: ${issue.message}.`;
  });
  return parts.join(' ');
}

function valueAt(value: unknown, path: readonly PropertyKey[]): unknown {
  let current = value;
  for (const key of path) {
    if (typeof current !== 'object' || current === null) return undefined;
    current = (current as Record<PropertyKey, unknown>)[key];
  }
  return current;
}
