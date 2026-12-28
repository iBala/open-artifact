/**
 * PDFs (PDF_SUPPORT_BRD.md Phase 1): uploaded read-only binary PDF files stored
 * in BlobService, with a compact JSON manifest in `artifacts.content`.
 */

import type { PdfManifest } from '@open-artifact/shared';
import type { ArtifactTypeDriver } from './driver.js';

export const PDF_FALLBACK_TITLE = 'Untitled PDF';

export function parsePdfManifest(content: string): PdfManifest | null {
  try {
    const parsed: unknown = JSON.parse(content);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const obj = parsed as Record<string, unknown>;
    if (obj.schema !== 1 || typeof obj.blobSha256 !== 'string' || typeof obj.pageCount !== 'number') {
      return null;
    }
    return parsed as PdfManifest;
  } catch {
    return null;
  }
}

export const pdfDriver: ArtifactTypeDriver<never> = {
  type: 'pdf',
  live: false,
  contentFormat: 'markdown',
  noun: 'PDF',
  allowsEmptyContent: false,
  fallbackTitle: PDF_FALLBACK_TITLE,
  pages: false,
  aiComments: false,
  exports: [],
  readableText: (content) => {
    const manifest = parsePdfManifest(content);
    if (!manifest) return '';
    return manifest.textPreview?.trim() || manifest.filename || '';
  },
  anchors: {
    kinds: ['document', 'pdf'],
    relocate(anchor, content) {
      if (anchor.kind === 'document') return { found: true, drifted: false };
      if (anchor.kind !== 'pdf') return { found: false, drifted: false };
      const manifest = parsePdfManifest(content);
      const page = typeof anchor.data.page === 'number' ? anchor.data.page : Number(anchor.target);
      if (!manifest || !Number.isInteger(page) || page < 1 || page > manifest.pageCount) {
        return { found: false, drifted: false };
      }
      return { found: true, drifted: false };
    },
  },
};
