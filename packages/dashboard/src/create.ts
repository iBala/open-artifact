/**
 * Creating a dashboard (the driver's `create`): a title, optionally a first
 * batch of ops, checked exactly as edit_dashboard checks them.
 */

import { planOps, type ApplyOptions, type ApplyResult } from './ops.js';
import { emptyDashboard, type DashboardStructure } from './structure.js';

export interface CreateInput {
  title: string;
  /** A first batch, e.g. put_dataset and add_widget ops. */
  ops?: unknown[];
}

/**
 * The initial structure. With ops, they are applied in direct mode; if any
 * fails, the result says why and nothing should be created.
 */
export function createDashboard(input: CreateInput, options: Omit<ApplyOptions, 'mode' | 'base_revision'>): ApplyResult & { structure: DashboardStructure } {
  const title = input.title.trim() || 'Untitled dashboard';
  const empty = emptyDashboard(title);
  if (!input.ops || input.ops.length === 0) {
    return planOps(empty, [{ op: 'rename', title }], { ...options, mode: 'direct' });
  }
  return planOps(empty, input.ops, { ...options, mode: 'direct' });
}
