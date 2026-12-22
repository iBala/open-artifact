/**
 * Requests for templates, importing and exporting. Kept apart from the shared
 * api.ts so this feature can change without touching everyone else's calls.
 */

import { appFetch } from '../transport';
import { api, ApiError, type ArtifactDetail } from '../api.js';

export type TemplateCategoryKey =
  | 'letters'
  | 'finance'
  | 'product'
  | 'engineering'
  | 'business'
  | 'meetings'
  | 'marketing'
  | 'hr-legal'
  | 'personal';

export interface TemplateField {
  key: string;
  label: string;
  example?: string;
}

export interface TemplateSummary {
  id: string;
  title: string;
  category: TemplateCategoryKey;
  description: string;
  icon: string | null;
  layout: 'page' | null;
  popular: number | null;
  /** A page template's letterhead header and footer, with {{fields}}. */
  page: {
    header: { style: 'classic' | 'modern' | 'minimal'; name: string; tagline: string; details: string } | null;
    footer: string | null;
  } | null;
  source: 'builtin' | 'personal';
  fields: TemplateField[];
  preview: string;
}

export interface TemplateGallery {
  categories: { key: TemplateCategoryKey; label: string; count: number }[];
  templates: TemplateSummary[];
  aiFill: boolean;
}

export type CreatedDoc = ArtifactDetail & { url: string };

export interface ImportReport {
  source: { name: string; bytes: number; kind: string };
  /** A doc's counts, or a deck's. */
  counts: { blocks?: number; headings?: number; tables: number; images: number; links?: number; words?: number; slides?: number; charts?: number };
  changes: { what: string; became: string; count: number }[];
  warnings: string[];
}

export interface ImportResult {
  artifact: CreatedDoc;
  report: ImportReport;
}

const json = (body: unknown): RequestInit => ({ method: 'POST', body: JSON.stringify(body) });

let galleryCache: Promise<TemplateGallery> | null = null;

export const templateApi = {
  /** The gallery, fetched once per page load and refreshed after a save or delete. */
  gallery(fresh = false): Promise<TemplateGallery> {
    if (fresh || !galleryCache) {
      galleryCache = api<TemplateGallery>('/api/templates').catch((error: unknown) => {
        galleryCache = null;
        throw error;
      });
    }
    return galleryCache;
  },
  render: (id: string, fields: Record<string, string>) =>
    api<{ markdown: string; html: string }>(`/api/templates/${encodeURIComponent(id)}/render`, json({ fields })),
  use: (id: string, fields: Record<string, string>, folderId: string | null, brandId: string | null = null) =>
    api<CreatedDoc>(
      `/api/templates/${encodeURIComponent(id)}/use`,
      json({ fields, ...(folderId ? { folderId } : {}), ...(brandId ? { brandId } : {}) }),
    ),
  fill: (id: string, brief: string) =>
    api<{ fields: Record<string, string> }>(`/api/templates/${encodeURIComponent(id)}/fill`, json({ brief })),
  suggest: (brief: string) => api<{ templateId: string; fields: Record<string, string> }>('/api/templates/suggest', json({ brief })),
  remove: (id: string) => api<void>(`/api/templates/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  saveFromDoc: (artifactId: string, body: { title: string; category: TemplateCategoryKey; description: string }) =>
    api<TemplateSummary>(`/api/artifacts/${artifactId}/template`, json(body)),
};

export const importApi = {
  file: async (file: File, folderId: string | null, as?: 'deck'): Promise<ImportResult> => {
    const form = new FormData();
    form.set('file', file);
    // Not through api(): it would label the form as JSON.
    const response = await appFetch(`/api/import?${new URLSearchParams({ ...(folderId ? { folderId } : {}), ...(as ? { as } : {}) }).toString()}`, {
      method: 'POST',
      body: form,
    });
    if (!response.ok) {
      let failure = { code: 'unknown', message: `The import failed (${response.status}).` };
      try {
        const body = (await response.json()) as { error?: typeof failure };
        if (body.error) failure = body.error;
      } catch {
        // A proxy's error page has no JSON; the status still says something.
      }
      throw new ApiError(response.status, failure);
    }
    return (await response.json()) as ImportResult;
  },
  googleDoc: (url: string, folderId: string | null) =>
    api<ImportResult>('/api/import/google-doc', json({ url, ...(folderId ? { folderId } : {}) })),
};

let formatsCache: Promise<{ formats: string[]; pdf: boolean }> | null = null;

export const exportApi = {
  formats(): Promise<{ formats: string[]; pdf: boolean }> {
    formatsCache ??= api<{ formats: string[]; pdf: boolean }>('/api/export/formats').catch(() => ({
      formats: ['md', 'html', 'docx'],
      pdf: false,
    }));
    return formatsCache;
  },
  url: (artifactId: string, format: string, options: { pageSize?: 'A4' | 'Letter'; pageNumbers?: boolean; directives?: boolean } = {}) => {
    const query = new URLSearchParams({ format });
    if (options.pageSize) query.set('pageSize', options.pageSize);
    if (options.pageNumbers === false) query.set('pageNumbers', '0');
    if (options.directives) query.set('directives', '1');
    return `/api/artifacts/${artifactId}/export?${query.toString()}`;
  },
  async markdown(artifactId: string): Promise<string> {
    const response = await appFetch(exportApi.url(artifactId, 'md'));
    if (!response.ok) throw new Error('Could not read the doc.');
    return response.text();
  },
};

export function messageOf(error: unknown, fallback: string): string {
  return error instanceof ApiError ? error.message : fallback;
}

export const IMPORT_ACCEPT = '.docx,.doc,.odt,.rtf,.pptx,.md,.markdown,.html,.htm,.txt';
