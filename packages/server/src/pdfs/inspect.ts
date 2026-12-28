/**
 * Server-side PDF validation and metadata/text inspection.
 *
 * Uses pdfjs-dist legacy build in Node with evaluation disabled and strict
 * concurrency/size/page/time guards so malformed or huge PDFs cannot stall the
 * server.
 */

import type { PdfPageInfo } from '@open-artifact/shared';
import { ApiError } from '../errors.js';
import { createLimiter } from '../import/limit.js';

export const DEFAULT_MAX_PDF_BYTES = 50 * 1024 * 1024; // 50 MB
export const HARD_MAX_PDF_BYTES = 100 * 1024 * 1024; // 100 MB
export const MAX_PDF_PAGES = 500;
const TEXT_PREVIEW_CAP = 120_000;
const INSPECT_TIMEOUT_MS = 20_000;

const limiter = createLimiter(2, 8, 'PDF processing is busy. Try uploading again in a moment.');

export interface PdfInspection {
  pageCount: number;
  pages: PdfPageInfo[];
  hasTextLayer: boolean;
  textPreview: string;
  metadataTitle: string | null;
}

/** Checks for the %PDF- magic header within the first 1024 bytes (per PDF spec). */
export function hasPdfMagicHeader(bytes: Uint8Array): boolean {
  const limit = Math.min(bytes.length, 1024);
  for (let i = 0; i + 4 < limit; i++) {
    if (
      bytes[i] === 0x25 && // %
      bytes[i + 1] === 0x50 && // P
      bytes[i + 2] === 0x44 && // D
      bytes[i + 3] === 0x46 && // F
      bytes[i + 4] === 0x2d // -
    ) {
      return true;
    }
  }
  return false;
}

export function maxPdfBytesFromEnv(): number {
  const raw = process.env.MAX_PDF_UPLOAD_MB;
  if (!raw) return DEFAULT_MAX_PDF_BYTES;
  const mb = Number(raw);
  if (!Number.isFinite(mb) || mb <= 0) return DEFAULT_MAX_PDF_BYTES;
  return Math.min(Math.floor(mb * 1024 * 1024), HARD_MAX_PDF_BYTES);
}

async function runInspect(bytes: Uint8Array): Promise<PdfInspection> {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const loadingTask = pdfjs.getDocument({
    data: new Uint8Array(bytes),
    useSystemFonts: true,
    disableFontFace: true,
    verbosity: 0,
  });

  let doc: Awaited<typeof loadingTask.promise> | null = null;
  try {
    doc = await loadingTask.promise;
    const pageCount = doc.numPages;
    if (pageCount < 1) {
      throw new ApiError('validation_failed', 'That PDF has no pages.');
    }
    if (pageCount > MAX_PDF_PAGES) {
      throw new ApiError(
        'payload_too_large',
        `That PDF has ${pageCount} pages. The maximum supported is ${MAX_PDF_PAGES} pages.`,
      );
    }

    let metadataTitle: string | null = null;
    try {
      const meta = await doc.getMetadata();
      const info = meta?.info as Record<string, unknown> | undefined;
      if (info && typeof info.Title === 'string') {
        const trimmed = info.Title.replace(/\s+/g, ' ').trim();
        if (trimmed && trimmed.length >= 2 && trimmed.length <= 200 && !/^untitled$/i.test(trimmed)) {
          metadataTitle = trimmed;
        }
      }
    } catch {
      // Metadata is optional; ignore malformed info dicts.
    }

    const pages: PdfPageInfo[] = [];
    const textChunks: string[] = [];
    let totalChars = 0;

    for (let pageNum = 1; pageNum <= pageCount; pageNum++) {
      const page = await doc.getPage(pageNum);
      try {
        const viewport = page.getViewport({ scale: 1 });
        pages.push({
          page: pageNum,
          width: Math.round(viewport.width * 100) / 100,
          height: Math.round(viewport.height * 100) / 100,
        });

        if (totalChars < TEXT_PREVIEW_CAP) {
          const textContent = await page.getTextContent();
          const parts: string[] = [];
          for (const item of textContent.items) {
            if ('str' in item && typeof item.str === 'string' && item.str) {
              parts.push(item.str);
            }
          }
          const pageText = parts.join(' ').replace(/\s+/g, ' ').trim();
          if (pageText) {
            const remaining = TEXT_PREVIEW_CAP - totalChars;
            const slice = pageText.slice(0, remaining);
            textChunks.push(slice);
            totalChars += slice.length;
          }
        }
      } finally {
        page.cleanup();
      }
    }

    return {
      pageCount,
      pages,
      hasTextLayer: totalChars >= 20,
      textPreview: textChunks.join('\n\n'),
      metadataTitle,
    };
  } catch (err) {
    if (err instanceof ApiError) throw err;
    const name = err && typeof err === 'object' && 'name' in err ? String((err as { name: unknown }).name) : '';
    const message = err && typeof err === 'object' && 'message' in err ? String((err as { message: unknown }).message) : '';
    if (name === 'PasswordException' || /password/i.test(message)) {
      throw new ApiError('validation_failed', 'This PDF is password-protected. Unlock it before uploading.');
    }
    throw new ApiError('validation_failed', 'That file is not a valid PDF, or it is damaged.');
  } finally {
    await loadingTask.destroy().catch(() => {});
  }
}

export async function inspectPdf(bytes: Uint8Array): Promise<PdfInspection> {
  const maxBytes = maxPdfBytesFromEnv();
  if (bytes.byteLength === 0) {
    throw new ApiError('validation_failed', 'The uploaded PDF file is empty.');
  }
  if (bytes.byteLength > maxBytes) {
    const mb = Math.round(maxBytes / (1024 * 1024));
    throw new ApiError('payload_too_large', `PDF files must be ${mb} MB or smaller.`);
  }
  if (!hasPdfMagicHeader(bytes)) {
    throw new ApiError('validation_failed', 'That file is not a valid PDF (missing %PDF- header).');
  }

  return limiter.run(async () => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        runInspect(bytes),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            reject(new ApiError('validation_failed', 'Inspecting that PDF timed out. Try a smaller or simpler file.'));
          }, INSPECT_TIMEOUT_MS);
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  });
}
