/**
 * Reading the host-app form's free-text fields. Pure, so it is tested alone.
 */

import type { HostRole } from '../api.js';

/** One entry per non-empty line, trimmed. */
export function parseLines(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

/**
 * "hostRole=member|admin" lines into a role map. A line that is not of that
 * shape is reported back, so the form can say which one is wrong.
 */
export function parseRoleMap(text: string): { roleMap: Record<string, HostRole>; invalid: string[] } {
  const roleMap: Record<string, HostRole> = {};
  const invalid: string[] = [];
  for (const line of parseLines(text)) {
    const at = line.indexOf('=');
    const key = at > 0 ? line.slice(0, at).trim() : '';
    const value = at > 0 ? line.slice(at + 1).trim().toLowerCase() : '';
    if (!key || (value !== 'member' && value !== 'admin')) {
      invalid.push(line);
      continue;
    }
    roleMap[key] = value;
  }
  return { roleMap, invalid };
}

export function formatRoleMap(roleMap: Record<string, HostRole>): string {
  return Object.entries(roleMap)
    .map(([key, value]) => `${key}=${value}`)
    .join('\n');
}
