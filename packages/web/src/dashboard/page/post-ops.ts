/**
 * Sending the editor's ops to the server, the one way a dashboard changes.
 *
 * Each batch carries base_revision: the revision of the structure the person
 * was looking at, read from the live Y.Doc. If somebody else's change landed
 * first, the server refuses the batch (version_conflict) rather than applying
 * it to a dashboard the person has not seen. The editor's ops say what to do
 * ("move w:a here"), not what the whole dashboard should become, so once the
 * other change has arrived over the live connection the batch is checked
 * again against it and resent, up to a few times.
 */

import { ApiError } from '../../api';
import type { OpsRequest, OpsResponse } from './api';

export interface PostOpsOptions {
  send: (request: OpsRequest) => Promise<OpsResponse>;
  /** The revision of the structure as this browser has it now. */
  revision: () => string;
  /** Resolves when the live document next changes (or soon after, if it does not). */
  nextChange: () => Promise<void>;
  /** Checks the batch again against the current structure; returns errors, or null when it still applies. */
  recheck?: (ops: unknown[]) => OpErrorLike[] | null;
  mode?: 'direct' | 'suggest';
  attempts?: number;
}

export interface OpErrorLike {
  index: number;
  rule: string;
  message: string;
  op?: string;
  id?: string;
}

/** Thrown with the teaching errors, for the editor to show inline. */
export class OpsRejected extends Error {
  constructor(readonly errors: OpErrorLike[]) {
    super(errors.map((e) => e.message).join(' '));
    this.name = 'OpsRejected';
  }
}

export async function postOps(ops: unknown[], options: PostOpsOptions): Promise<OpsResponse> {
  const attempts = options.attempts ?? 3;
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await options.send({ ops, base_revision: options.revision(), mode: options.mode ?? 'direct' });
    } catch (error) {
      if (error instanceof ApiError && error.code === 'version_conflict' && attempt < attempts) {
        await options.nextChange();
        const problems = options.recheck?.(ops) ?? null;
        if (problems?.length) throw new OpsRejected(problems);
        continue;
      }
      throw toRejected(error);
    }
  }
}

/** The server's refusal as errors the editor can list. */
export function toRejected(error: unknown): OpsRejected {
  if (error instanceof OpsRejected) return error;
  if (error instanceof ApiError) {
    const listed = error.details?.errors;
    if (Array.isArray(listed) && listed.length) {
      return new OpsRejected(
        listed.map((e: Record<string, unknown>) => ({
          index: typeof e.index === 'number' ? e.index : -1,
          rule: String(e.rule ?? error.code),
          message: String(e.message ?? error.message),
          ...(typeof e.op === 'string' ? { op: e.op } : {}),
          ...(typeof e.id === 'string' ? { id: e.id } : {}),
        })),
      );
    }
    if (error.code === 'version_conflict') {
      return new OpsRejected([{ index: -1, rule: 'version_conflict', message: 'Someone else kept changing the dashboard while this was saved. Try again.' }]);
    }
    return new OpsRejected([{ index: -1, rule: error.code, message: error.message }]);
  }
  return new OpsRejected([{ index: -1, rule: 'network', message: 'The change did not reach the server. Check your connection and try again.' }]);
}
