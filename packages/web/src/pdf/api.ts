import { appFetch } from '../transport';
import { withBase } from '../base-path';
import { ApiError } from '../api';

export interface UploadedPdf {
  id: string;
  slug: string;
  url: string;
  title: string;
  pageCount: number;
  sizeBytes: number;
}

export interface UploadPdfOptions {
  title?: string;
  folderId?: string | null;
  teamspaceId?: string | null;
  teamspaceFolderId?: string | null;
}

export const pdfApi = {
  async upload(file: File, options: UploadPdfOptions = {}): Promise<UploadedPdf> {
    const form = new FormData();
    form.append('file', file, file.name);
    if (options.title?.trim()) form.append('title', options.title.trim());
    if (options.folderId) form.append('folderId', options.folderId);
    if (options.teamspaceId) form.append('teamspaceId', options.teamspaceId);
    if (options.teamspaceFolderId) form.append('teamspaceFolderId', options.teamspaceFolderId);

    const response = await appFetch(withBase('/api/v1/pdfs'), {
      method: 'POST',
      body: form,
    });
    const data = await response.json().catch(() => null);
    if (!response.ok) {
      const msg =
        (data && typeof data === 'object' && 'error' in data && typeof (data as { error?: { message?: unknown } }).error?.message === 'string'
          ? (data as { error: { message: string } }).error.message
          : null) ?? 'Could not upload PDF.';
      const code =
        (data && typeof data === 'object' && 'error' in data && typeof (data as { error?: { code?: unknown } }).error?.code === 'string'
          ? (data as { error: { code: string } }).error.code
          : 'internal_error') as ConstructorParameters<typeof ApiError>[1];
      throw new ApiError(response.status, code, msg);
    }
    return data as UploadedPdf;
  },

  fileUrl(artifactId: string, options: { download?: boolean } = {}): string {
    const base = withBase(`/api/v1/pdfs/${encodeURIComponent(artifactId)}/file`);
    return options.download ? `${base}?download=1` : base;
  },

  async rename(artifactId: string, title: string): Promise<{ id: string; title: string; version: number }> {
    const response = await appFetch(withBase(`/api/v1/pdfs/${encodeURIComponent(artifactId)}`), {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title }),
    });
    const data = await response.json().catch(() => null);
    if (!response.ok) {
      throw new ApiError(response.status, 'internal_error', 'Could not rename PDF.');
    }
    return data as { id: string; title: string; version: number };
  },
};
