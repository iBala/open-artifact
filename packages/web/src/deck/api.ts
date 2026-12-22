/** The deck endpoints the web app uses (REST under /api/v1/decks). */

import type { Deck, DeckOp, Theme } from '@open-artifact/deck';
import { api, ApiError, type VersionSummary } from '../api';
import { withBase } from '../base-path';

const base = (id: string) => `/api/v1/decks/${encodeURIComponent(id)}`;
const post = (body: unknown = {}): RequestInit => ({ method: 'POST', body: JSON.stringify(body) });

export interface DeckTemplate {
  id: string;
  title: string;
  description: string;
  source: 'builtin' | 'personal';
  slide_count: number;
  theme: Theme;
  /** Its first slides, to draw. */
  preview: Deck;
}

export interface ComposePreview {
  dry_run: boolean;
  mode: 'direct' | 'suggest';
  ops: DeckOp[];
  summary: string[];
  explanation?: string;
  warnings: string[];
}

export const deckApi = {
  create: (body: { title?: string; template?: string; folder_id?: string }) => api<{ id: string; url: string; title: string }>('/api/v1/decks', post(body)),
  /** The whole deck; a viewer's copy has no notes, suggestions or skipped slides. */
  state: (id: string) => api<{ deck: Deck; revision: string }>(`${base(id)}/state`),
  suggest: (id: string, ops: DeckOp[]) => api<{ suggestion_id?: string }>(`${base(id)}/ops`, post({ ops, mode: 'suggest' })),
  compose: (id: string, intent: string, slides?: string[]) => api<ComposePreview>(`${base(id)}/compose`, post({ intent, ...(slides ? { slides } : {}) })),
  brand: (id: string, brandId: string) => api<unknown>(`${base(id)}/brand`, post({ brand_id: brandId })),
  versions: (id: string) => api<{ current: number; versions: VersionSummary[] }>(`${base(id)}/versions`),
  version: (id: string, version: number) => api<{ version: number; deck: Deck }>(`${base(id)}/versions/${version}`),
  label: (id: string, label: string) => api<unknown>(`${base(id)}/versions/label`, post({ label })),
  restore: (id: string, version: number) => api<unknown>(`${base(id)}/versions/${version}/restore`, post()),
  duplicate: (id: string) => api<{ id: string; url: string }>(`${base(id)}/duplicate`, post()),
  templates: () => api<{ templates: DeckTemplate[] }>('/api/v1/decks/templates'),
  saveTemplate: (id: string, body: { title: string; description?: string }) => api<{ id: string }>(`${base(id)}/template`, post(body)),
  deleteTemplate: (id: string) => api<void>(`/api/v1/decks/templates/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  image: (id: string, file: Blob, name: string) =>
    api<{ src: string; width?: number | null; height?: number | null }>(`${base(id)}/images?filename=${encodeURIComponent(name)}`, { method: 'POST', body: file, headers: { 'Content-Type': 'application/octet-stream' } }),
};

export const imageUrl = (src: string): string => withBase(src);
export const slugOf = (url: string): string => /\/a\/([A-Za-z0-9_-]+)/.exec(url)?.[1] ?? '';

export function problemOf(error: unknown, fallback: string): string {
  if (!(error instanceof ApiError)) return fallback;
  const listed = error.details?.errors;
  if (Array.isArray(listed) && listed.length) return listed.map((e: { message?: unknown }) => String(e.message ?? '')).join(' ');
  return error.message;
}
