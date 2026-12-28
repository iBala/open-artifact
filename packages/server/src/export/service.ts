/**
 * Exporting a doc: Markdown (with or without our directives), standalone HTML,
 * Word and PDF. Every format is built from the doc's stored Markdown, which the
 * live-editing server keeps current.
 */

import type { ArtifactDetail } from '../artifacts/service.js';
import type { AssetService } from '../assets/service.js';
import { ApiError } from '../errors.js';
import type { DocxImage } from './docx.js';
import type { PageSize } from './html.js';
import type { Deck } from '@open-artifact/deck';
import type { PageDesign, PageFont } from '../pages/design.js';

export const EXPORT_FORMATS = ['md', 'html', 'docx', 'pdf', 'pptx'] as const;
export type ExportFormat = (typeof EXPORT_FORMATS)[number];

export interface ExportOptions {
  format: ExportFormat;
  /** Markdown only: keep callouts, toggles and the rest as Open Artifact directives. */
  directives?: boolean;
  pageSize?: PageSize;
  pageNumbers?: boolean;
  /** The doc's page settings: letterhead header, footer, watermark and font. */
  page?: { design: PageDesign; font: PageFont };
}

export interface ExportFile {
  bytes: Uint8Array;
  contentType: string;
  filename: string;
}

const ASSET_SRC = /^\/api\/assets\/([A-Za-z0-9_-]+)$/;

export class ExportService {
  constructor(private readonly deps: { assets: AssetService; chromiumPath: string | null }) {}

  get canMakePdf(): boolean {
    return this.deps.chromiumPath !== null;
  }

  async export(artifact: ArtifactDetail, options: ExportOptions): Promise<ExportFile> {
    if (options.format === 'pptx') throw new ApiError('unsupported_type', 'Only decks can be exported as PowerPoint.');
    const title = artifact.title || 'Untitled';
    const base = fileBase(title);
    const pageSize = options.pageSize ?? 'A4';
    switch (options.format) {
      case 'md': {
        const markdown = options.directives ? artifact.content : (await import('./markdown.js')).toPlainMarkdown(artifact.content);
        return { bytes: utf8(markdown), contentType: 'text/markdown; charset=utf-8', filename: `${base}.md` };
      }
      case 'html': {
        const html = await this.html(artifact, title, pageSize, options.page, false);
        return { bytes: utf8(html), contentType: 'text/html; charset=utf-8', filename: `${base}.html` };
      }
      case 'docx': {
        const [{ parseMarkdown }, { docToDocx }] = await Promise.all([import('@open-artifact/doc'), import('./docx.js')]);
        const { doc } = parseMarkdown(artifact.content);
        const bytes = await docToDocx(doc, {
          title,
          loadImage: (src) => this.docxImage(artifact.id, src),
          ...(options.page ? { design: options.page.design, font: options.page.font } : {}),
        });
        return {
          bytes,
          contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
          filename: `${base}.docx`,
        };
      }
      case 'pdf': {
        const [html, { htmlToPdf }, { pdfFooterTemplate }] = await Promise.all([
          this.html(artifact, title, pageSize, options.page, true),
          import('./pdf.js'),
          import('./page-design.js'),
        ]);
        const bytes = await htmlToPdf(html, {
          chromiumPath: this.deps.chromiumPath,
          pageSize,
          footerTemplate: pdfFooterTemplate(options.page?.design ?? { layout: 'doc', header: null, footer: null, watermark: null }, options.pageNumbers ?? true),
        });
        return { bytes, contentType: 'application/pdf', filename: `${base}.pdf` };
      }
    }
  }

  /** A deck, as this reader may have it (the caller passes the viewer's copy where that applies). */
  async exportDeck(artifactId: string, deck: Deck, format: ExportFormat, options: { notes: boolean }): Promise<ExportFile> {
    const base = fileBase(deck.title);
    const inlineImage = async (src: string) => {
      const file = await this.assetBytes(artifactId, src);
      return file ? `data:${file.contentType};base64,${Buffer.from(file.bytes).toString('base64')}` : null;
    };
    switch (format) {
      case 'pptx': {
        const { deckToPptx } = await import('./deck-pptx.js');
        return {
          bytes: await deckToPptx(deck, (src) => this.assetBytes(artifactId, src)),
          contentType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
          filename: `${base}.pptx`,
        };
      }
      case 'pdf': {
        const [{ deckToHtml }, { htmlToPdf }] = await Promise.all([import('./deck.js'), import('./pdf.js')]);
        const html = await deckToHtml(deck, { inlineImage, forPrint: true });
        // The slides set their own page size; an empty footer keeps Chromium's own out.
        const bytes = await htmlToPdf(html, { chromiumPath: this.deps.chromiumPath, pageSize: 'A4', footerTemplate: '<span></span>' });
        return { bytes, contentType: 'application/pdf', filename: `${base}.pdf` };
      }
      case 'html': {
        const { deckToHtml } = await import('./deck.js');
        return { bytes: utf8(await deckToHtml(deck, { inlineImage, forPrint: false })), contentType: 'text/html; charset=utf-8', filename: `${base}.html` };
      }
      case 'md': {
        const { deckToMarkdown } = await import('@open-artifact/deck');
        return { bytes: utf8(deckToMarkdown(deck, { notes: options.notes })), contentType: 'text/markdown; charset=utf-8', filename: `${base}.md` };
      }
      default:
        throw new ApiError('unsupported_type', 'A deck can be exported as pptx, pdf, html or md.');
    }
  }

  private async html(
    artifact: ArtifactDetail,
    title: string,
    pageSize: PageSize,
    page: ExportOptions['page'],
    forPrint: boolean,
  ): Promise<string> {
    const { docToHtml } = await import('./html.js');
    return docToHtml(artifact.content, {
      title,
      pageSize,
      forPrint,
      ...(page ? { design: page.design, font: page.font } : {}),
      inlineImage: async (src) => {
        const bytes = await this.assetBytes(artifact.id, src);
        if (!bytes) return null;
        return `data:${bytes.contentType};base64,${Buffer.from(bytes.bytes).toString('base64')}`;
      },
    });
  }

  private async docxImage(artifactId: string, src: string): Promise<DocxImage | null> {
    const asset = await this.assetBytes(artifactId, src);
    if (!asset) return null;
    const { imageSize } = await import('./docx.js');
    const size = imageSize(asset.bytes);
    return size ? { ...size, bytes: asset.bytes } : null;
  }

  /**
   * An image's bytes, only when it is a file stored on this doc. Images from
   * elsewhere are never fetched by the server, and another artifact's files
   * are not read on the strength of this doc's access.
   */
  private async assetBytes(artifactId: string, src: string): Promise<{ bytes: Uint8Array; contentType: string } | null> {
    const id = ASSET_SRC.exec(src)?.[1];
    if (!id) return null;
    try {
      const row = this.deps.assets.row(id);
      if (row.artifactId !== artifactId || !row.contentType.startsWith('image/')) return null;
      return { bytes: await this.deps.assets.bytesOf(row), contentType: row.contentType };
    } catch {
      return null;
    }
  }
}

export function parseExportFormat(value: string | undefined): ExportFormat {
  if (value && (EXPORT_FORMATS as readonly string[]).includes(value)) return value as ExportFormat;
  throw new ApiError('validation_failed', `Choose a format: ${EXPORT_FORMATS.join(', ')}.`);
}

function utf8(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

/** A title as a safe, readable file name. */
export function fileBase(title: string): string {
  const cleaned = title
    .normalize('NFKD')
    .replace(/[^\w\s.-]/g, '')
    .trim()
    .replace(/\s+/g, ' ')
    .slice(0, 80);
  return cleaned || 'document';
}
