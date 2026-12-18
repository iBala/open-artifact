/**
 * What every MCP tool is built from: the shapes, argument readers, limits and
 * result helpers. Shared by tools.ts and doc-tools.ts.
 */

import type { ArtifactService } from '../artifacts/service.js';
import type { SharingService } from '../artifacts/sharing.js';
import type { CommentService, ThreadStatus } from '../comments/service.js';
import type { NotificationService } from '../notifications/service.js';
import type { Mailer } from '../mail/mailer.js';
import type { RateLimiter, RateLimit } from '../http/rate-limit.js';
import type { Config } from '../config.js';
import type { UserRow, McpConnectionRow } from '../db/schema.js';
import type { AppContext } from '../http/app.js';
import { ApiError } from '../errors.js';
import { mcpCaller, type Caller } from '../auth/caller.js';
import { jsonSchemaOf } from '../schema/zod.js';
import { MCP_INPUTS, type McpToolName } from './inputs.js';
import { DEFAULT_THREAD_CAP, MAX_THREAD_CAP } from './render-threads.js';

/**
 * The content cap for an MCP publish. Far below the 5 MB artifact limit on
 * purpose: content here is generated token by token, so anything approaching a
 * megabyte is a runaway generation, not a real document.
 */
export const MCP_CONTENT_CAP_BYTES = 1024 * 1024;

/** What a tools/call hands back. isError true is a failure the model should read. */
export interface McpToolResult {
  content: { type: 'text'; text: string }[];
  isError?: boolean;
}

export interface McpToolContext {
  /**
   * Everything else the server has, for the doc tools (folders, live docs,
   * templates). Optional so older callers and tests that build a context by
   * hand keep working.
   */
  app?: AppContext;
  artifacts: ArtifactService;
  sharing: SharingService;
  comments: CommentService;
  notifications: NotificationService;
  mailer: Mailer;
  rateLimiter: RateLimiter;
  config: Config;
  /** Who this call acts as, and through which connection. */
  user: UserRow;
  connection: McpConnectionRow;
  /**
   * The same person as a Caller, with the MCP connection's scopes. Optional so
   * tests that build a context by hand keep working; read it with callerOfTool.
   */
  caller?: Caller;
}

/** The caller a tool acts as: the connection's person, narrowed to MCP scopes. */
export function callerOfTool(ctx: McpToolContext): Caller {
  return ctx.caller ?? mcpCaller(ctx.user, ctx.connection);
}

/**
 * What a tool does to the world, in the three flags the MCP spec defines.
 *
 * These are hints for the client, not enforcement — the real limits are in the
 * tool bodies and in the access checks underneath them. What they buy is an
 * honest prompt: a client that knows `share_artifact` reaches other people can
 * confirm before calling it, and one that knows `list_comments` only reads can
 * stop asking. Both directories that list this server also require them, and
 * mislabelling is the usual reason a submission comes back.
 *
 * The rule for filling them in: describe the tool as it is, not as the safest
 * thing it could be. `readOnly` false on something that only reads is as wrong
 * as the reverse, because it trains a client to ignore the flag.
 */
export interface McpToolAnnotations {
  /** Human-readable name for a client's own UI. */
  title: string;
  /** True when the tool changes nothing. */
  readOnlyHint: boolean;
  /** True when the tool can remove or overwrite something already there. */
  destructiveHint: boolean;
  /** True when calling it twice with the same arguments is the same as once. */
  idempotentHint: boolean;
  /** True when it touches anything beyond this instance's own store. */
  openWorldHint: boolean;
}

export interface McpTool {
  name: string;
  annotations: McpToolAnnotations;
  description: string;
  inputSchema: Record<string, unknown>;
  run(args: Record<string, unknown>, ctx: McpToolContext): Promise<McpToolResult> | McpToolResult;
}

export const WINDOW_SECONDS = 3600;

/** Draws on the same per-user budget as the ordinary API, never a separate one. */
export function checkLimit(ctx: McpToolContext, bucket: string, limit: number): McpToolResult | null {
  const rule: RateLimit = { limit, windowSeconds: WINDOW_SECONDS };
  const retryAfter = ctx.rateLimiter.check(bucket, ctx.user.id, rule);
  if (retryAfter === null) return null;
  return errorResult(
    `That is more than this instance allows. Try again in ${describeWait(retryAfter)}.`,
  );
}

export function requireWithinContentCap(content: string): void {
  const bytes = Buffer.byteLength(content, 'utf8');
  if (bytes > MCP_CONTENT_CAP_BYTES) {
    throw new ApiError(
      'payload_too_large',
      `That content is ${Math.round(bytes / 1024)} KB. Documents published this way are capped at ${MCP_CONTENT_CAP_BYTES / 1024} KB — anything larger is almost always a runaway generation.`,
    );
  }
}

export function requireFormat(args: Record<string, unknown>): 'markdown' | 'html' {
  const value = args.format;
  if (value !== 'markdown' && value !== 'html') {
    throw new ApiError('validation_failed', 'format is required and must be "markdown" or "html".');
  }
  return value;
}

export function optionalFormat(args: Record<string, unknown>): 'markdown' | 'html' | undefined {
  if (args.format === undefined || args.format === null) return undefined;
  return requireFormat(args);
}

export function optionalStatus(args: Record<string, unknown>): ThreadStatus | undefined {
  const value = args.status;
  if (value === undefined || value === null) return undefined;
  if (value !== 'open' && value !== 'resolved') {
    throw new ApiError('validation_failed', 'status must be "open" or "resolved".');
  }
  return value;
}

export function clampLimit(value: number | undefined): number {
  if (value === undefined) return 50;
  return Math.max(1, Math.min(200, value));
}

export function clampThreadLimit(value: number | undefined): number {
  if (value === undefined) return DEFAULT_THREAD_CAP;
  return Math.max(1, Math.min(MAX_THREAD_CAP, value));
}

export function requireArgString(args: Record<string, unknown>, field: string): string {
  const value = args[field];
  if (typeof value !== 'string' || value.length === 0) {
    throw new ApiError('validation_failed', `${field} is required and must be text.`);
  }
  return value;
}

export function optionalArgString(args: Record<string, unknown>, field: string): string | undefined {
  const value = args[field];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') {
    throw new ApiError('validation_failed', `${field} must be text.`);
  }
  return value;
}

export function requireArgInteger(args: Record<string, unknown>, field: string): number {
  const value = args[field];
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    throw new ApiError('validation_failed', `${field} is required and must be a whole number.`);
  }
  return value;
}

export function optionalArgInteger(args: Record<string, unknown>, field: string): number | undefined {
  const value = args[field];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    throw new ApiError('validation_failed', `${field} must be a whole number.`);
  }
  return value;
}

export function optionalArgBoolean(args: Record<string, unknown>, field: string): boolean | undefined {
  const value = args[field];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'boolean') {
    throw new ApiError('validation_failed', `${field} must be true or false.`);
  }
  return value;
}

export function urlFor(ctx: McpToolContext, slug: string): string {
  return `${ctx.config.baseUrl}/a/${slug}`;
}

export function textResult(text: string): McpToolResult {
  return { content: [{ type: 'text', text }] };
}

export function errorResult(text: string): McpToolResult {
  return { content: [{ type: 'text', text }], isError: true };
}

export function describeWait(seconds: number): string {
  if (seconds < 60) return `${seconds} seconds`;
  const minutes = Math.ceil(seconds / 60);
  return minutes === 1 ? 'a minute' : `${minutes} minutes`;
}

/** A tool's inputSchema, generated from its Zod input in inputs.ts. */
export function inputSchemaFor(name: McpToolName): Record<string, unknown> {
  return jsonSchemaOf(MCP_INPUTS[name]);
}
