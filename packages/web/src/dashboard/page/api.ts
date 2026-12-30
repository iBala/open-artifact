/**
 * The dashboard endpoints the web app uses (REST under /api/v1/dashboards).
 * Kept beside the dashboard page rather than in the app's api.ts so the
 * page's chunk carries them and the app shell does not.
 */

import { api, type VersionSummary } from '../../api';
import type { DashboardStructure } from '@open-artifact/dashboard';

const post = (body: unknown): RequestInit => ({ method: 'POST', body: JSON.stringify(body) });
const base = (id: string) => `/api/v1/dashboards/${encodeURIComponent(id)}`;

export interface OpsResponse {
  ok: true;
  revision: string;
  applied: number;
  created: Array<{ index: number; kind: string; id: string }>;
  summary: string[];
  suggestion_id?: string;
  broken_widgets: Array<{ id: string; message: string }>;
  warnings: string[];
}

export interface OpsRequest {
  ops: unknown[];
  base_revision?: string;
  mode?: 'direct' | 'suggest';
  idempotency_key?: string;
  dry_run?: boolean;
}

export interface RestoreResponse {
  restored_from: number;
  version: number;
  revision: string;
  expired_datasets: string[];
  /** Set when some of the version's data has expired. */
  message?: string;
}

export interface TextHtmlResponse {
  revision: string;
  /** Server-rendered HTML of each text and callout widget, by widget id. */
  widgets: Record<string, { source: string; html: string }>;
}

/** The slug in an artifact link like https://host/a/AbC123. */
export function slugOfUrl(url: string): string {
  return /\/a\/([A-Za-z0-9_-]+)/.exec(url)?.[1] ?? '';
}

export const dashboardApi = {
  create: (title = 'Untitled dashboard') => api<{ id: string; url: string; title: string; revision: string }>('/api/v1/dashboards', post({ title })),
  ops: (id: string, request: OpsRequest) => api<OpsResponse>(`${base(id)}/ops`, post(request)),
  versions: (id: string) => api<{ current: number; versions: VersionSummary[] }>(`${base(id)}/versions`),
  label: (id: string, label: string, version?: number) =>
    api<{ version: VersionSummary | undefined }>(`${base(id)}/versions/label`, post({ label, ...(version !== undefined ? { version } : {}) })),
  restore: (id: string, version: number) => api<RestoreResponse>(`${base(id)}/versions/${version}/restore`, post({})),
  duplicate: (id: string, title?: string) =>
    api<{ id: string; url: string; title: string }>(`${base(id)}/duplicate`, post(title ? { title } : {})),
  /** The whole structure, for readers who do not join the live document. */
  structure: (id: string) => api<{ revision: string; structure: DashboardStructure }>(`${base(id)}/export?format=json`),
  textHtml: (id: string) => api<TextHtmlResponse>(`${base(id)}/text`),
  exportJsonUrl: (id: string) => `${base(id)}/export?format=json`,
  datasetCsvUrl: (id: string, datasetId: string) => `${base(id)}/datasets/${encodeURIComponent(datasetId)}/csv`,
  widgetCsvUrl: (id: string, widgetId: string, filters?: Record<string, unknown>) =>
    `${base(id)}/widgets/${encodeURIComponent(widgetId)}/csv${filters && Object.keys(filters).length ? `?filters=${encodeURIComponent(JSON.stringify(filters))}` : ''}`,
  rowsUrl: (id: string, datasetId: string, version: number) => `${base(id)}/datasets/${encodeURIComponent(datasetId)}?version=${version}`,
  /** A per_viewer dataset's rows for the person asking. Never cached in a shared cache. */
  viewerUrl: (id: string, datasetId: string, filters?: Record<string, unknown>) =>
    `${base(id)}/datasets/${encodeURIComponent(datasetId)}/viewer${filters && Object.keys(filters).length ? `?filters=${encodeURIComponent(JSON.stringify(filters))}` : ''}`,
  /** The Refresh button: new rows from the dataset's host app. */
  pull: (id: string, datasetId: string, filters?: Record<string, unknown>) =>
    api<PullResponse>(`${base(id)}/datasets/${encodeURIComponent(datasetId)}/pull`, {
      method: 'POST',
      body: JSON.stringify(filters && Object.keys(filters).length ? { filters } : {}),
    }),
};

export interface PullResponse {
  dataset: string;
  access: 'shared' | 'per_viewer';
  as_of: string;
  row_count: number;
  version?: number | null;
  revision?: string;
  skipped?: boolean;
  skip_reason?: string;
  remediation?: string;
}
