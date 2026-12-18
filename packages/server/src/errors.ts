/**
 * The error contract.
 *
 * Every failure the API returns has a stable machine-readable `code`. Agents and
 * the CLI branch on the code; the `message` is for humans and may be reworded.
 * Adding a code is fine; changing what an existing one means is a breaking change.
 *
 * Response shape: { "error": { "code": "...", "message": "...", "details": {...} } }
 */

import type { ApiErrorCode } from '@open-artifact/shared';

export const ERROR_CODES = {
  /** No credentials, or credentials that are expired or revoked. */
  unauthenticated: 401,
  /** Authenticated, but not allowed to do this. Used only where hiding the
   *  resource would be more confusing than helpful; private artifacts return
   *  not_found instead, so nobody can probe for which ids exist. */
  forbidden: 403,
  /** No such thing, or you are not allowed to know it exists. */
  not_found: 404,
  /** It existed and is no longer reachable: deleted, or the link expired. */
  gone: 410,
  /** The request body or parameters are wrong. */
  validation_failed: 400,
  /** The file is not Markdown or HTML. */
  unsupported_type: 400,
  /** The file is larger than this instance allows. */
  payload_too_large: 413,
  /** Someone else changed the artifact since the version you based this on. */
  version_conflict: 409,
  /** Too many requests. */
  rate_limited: 429,
  /** Something went wrong on the server. */
  internal_error: 500,
  /** A per-viewer dashboard dataset: its rows come for each viewer from the pull protocol, never from storage. */
  per_viewer_dataset: 409,
  /** A dashboard dataset version whose rows expired. Refresh to load current data. */
  dataset_expired: 410,
  /** A pull refresh failed: the host did not answer, or answered wrongly. The last data stays; the UI says "Couldn't refresh". */
  refresh_failed: 502,
} as const;

export type ErrorCode = keyof typeof ERROR_CODES;

/**
 * The codes here and the codes clients branch on are the same set, by
 * construction. Adding one to the server without adding it to the shared list is
 * a compile error rather than something a client discovers at runtime.
 */
const _codesMatchTheContract: Record<ApiErrorCode, number> = ERROR_CODES;
void _codesMatchTheContract;

export class ApiError extends Error {
  readonly code: ErrorCode;
  readonly status: number;
  readonly details: Record<string, unknown> | undefined;

  constructor(code: ErrorCode, message: string, details?: Record<string, unknown>) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
    this.status = ERROR_CODES[code];
    this.details = details;
  }

  toResponseBody(): { error: { code: ErrorCode; message: string; details?: Record<string, unknown> } } {
    return {
      error: {
        code: this.code,
        message: this.message,
        ...(this.details ? { details: this.details } : {}),
      },
    };
  }
}

/** Shorthand for the case that comes up most: this does not exist, or you cannot see it. */
export function notFound(what = 'artifact'): ApiError {
  return new ApiError('not_found', `No such ${what}, or you do not have access to it.`);
}

/**
 * The link was good and has expired.
 *
 * Only ever thrown for somebody who would otherwise have had access, so it
 * gives nothing away that they were not already given. The deadline travels in
 * `details` so a client can say when it ended without a second request.
 */
export function linkExpired(expiredAt: string | null): ApiError {
  return new ApiError('gone', 'This link has expired.', { expiredAt });
}
