/**
 * Importing a file or a Google Doc as a new doc.
 *
 * Everything becomes HTML or Markdown first (see sources.ts), then doc Markdown
 * (html-to-markdown.ts). The doc is created, its images are stored as its own
 * assets, and the finished Markdown becomes its content. The result comes with
 * a report of anything that did not come across exactly, so nothing goes
 * missing without the person being told.
 */

import type { JSONContent } from '@open-artifact/doc';
import type { UserRow } from '../db/schema.js';
import type { ArtifactService, ArtifactDetail } from '../artifacts/service.js';
import type { AssetService } from '../assets/service.js';
import type { FolderService } from '../folders/service.js';
import { ApiError } from '../errors.js';
import type { EventActor } from '../events/bus.js';
import type { ConversionNote } from './html-to-markdown.js';
import type { ImportKind } from './sources.js';

export const IMPORT_MAX_BYTES = 50 * 1024 * 1024;

export interface ImportReport {
  source: { name: string; bytes: number; kind: ImportKind | 'google-doc' };
  counts: { blocks: number; headings: number; tables: number; images: number; links: number; words: number };
  /** Things that changed on the way in, with how many times each happened. */
  changes: ConversionNote[];
  /** What the converter itself said, such as styles it did not recognise. */
  warnings: string[];
}

export interface ImportResult {
  artifact: ArtifactDetail;
  report: ImportReport;
}

interface Prepared {
  markdown: string;
  images: string[];
  notes: ConversionNote[];
  warnings: string[];
}

export class ImportService {
  constructor(
    private readonly deps: {
      artifacts: ArtifactService;
      assets: AssetService;
      folders: FolderService;
      sofficePath: string | null;
      fetchImpl?: typeof fetch;
    },
  ) {}

  async importFile(
    user: UserRow,
    input: { filename: string; bytes: Uint8Array; folderId?: string | null; workspaceId?: string | null; actor?: EventActor },
  ): Promise<ImportResult> {
    const { kindOf } = await import('./sources.js');
    const filename = cleanName(input.filename);
    const kind = kindOf(filename);
    if (input.bytes.byteLength === 0) throw new ApiError('validation_failed', `${filename} is empty.`);
    if (input.bytes.byteLength > IMPORT_MAX_BYTES) {
      throw new ApiError('payload_too_large', 'Files up to 50 MB can be imported.');
    }
    const prepared = await this.prepare(kind, input.bytes, filename);
    return this.create(user, prepared, {
      title: filename.replace(/\.[a-z0-9]+$/i, ''),
      source: { name: filename, bytes: input.bytes.byteLength, kind },
      folderId: input.folderId ?? null,
      workspaceId: input.workspaceId ?? null,
      ...(input.actor ? { actor: input.actor } : {}),
    });
  }

  async importGoogleDoc(
    user: UserRow,
    input: { url: unknown; folderId?: string | null; workspaceId?: string | null; actor?: EventActor },
  ): Promise<ImportResult> {
    const { googleDocId, fetchGoogleDoc } = await import('./sources.js');
    const id = googleDocId(input.url);
    const fetched = await fetchGoogleDoc(id, IMPORT_MAX_BYTES, this.deps.fetchImpl);
    const prepared = await this.prepare('docx', fetched.bytes, 'google-doc.docx');
    return this.create(user, prepared, {
      title: fetched.title ?? 'Imported Google Doc',
      source: { name: fetched.title ?? 'Google Doc', bytes: fetched.bytes.byteLength, kind: 'google-doc' },
      folderId: input.folderId ?? null,
      workspaceId: input.workspaceId ?? null,
      ...(input.actor ? { actor: input.actor } : {}),
    });
  }

  private async prepare(kind: ImportKind, bytes: Uint8Array, filename: string): Promise<Prepared> {
    const text = () => new TextDecoder('utf-8', { fatal: false }).decode(bytes);
    switch (kind) {
      case 'docx':
      case 'legacy': {
        const [{ docxToHtml, legacyToDocx }, { htmlToMarkdown }] = await Promise.all([
          import('./sources.js'),
          import('./html-to-markdown.js'),
        ]);
        const docx = kind === 'legacy' ? await legacyToDocx(bytes, filename, this.deps.sofficePath) : bytes;
        const word = await docxToHtml(docx);
        const converted = htmlToMarkdown(word.html);
        return { ...converted, warnings: word.warnings.slice(0, 20) };
      }
      case 'html': {
        const { htmlToMarkdown } = await import('./html-to-markdown.js');
        const converted = htmlToMarkdown(text());
        return { ...converted, warnings: [] };
      }
      case 'markdown':
        return { markdown: text(), images: [], notes: [], warnings: [] };
      case 'text': {
        const { textToMarkdown } = await import('./sources.js');
        return { markdown: textToMarkdown(text()), images: [], notes: [], warnings: [] };
      }
    }
  }

  private async create(
    user: UserRow,
    prepared: Prepared,
    meta: { title: string; source: ImportReport['source']; folderId: string | null; workspaceId?: string | null; actor?: EventActor },
  ): Promise<ImportResult> {
    const [{ parseMarkdown, plainText }, { IMAGE_PLACEHOLDER }] = await Promise.all([
      import('@open-artifact/doc'),
      import('./html-to-markdown.js'),
    ]);
    // Parse first, so a file that cannot become a doc fails before anything is made.
    let markdown = prepared.markdown;
    if (!/^#\s/m.test(markdown.split('\n').find((line) => line.trim()) ?? '')) {
      // The first heading is a doc's title; give the doc one named after its source.
      markdown = `# ${meta.title.replace(/([\\`*_[\]<>#])/g, '\\$1')}\n\n${markdown}`;
    }
    parseMarkdown(markdown.replace(new RegExp(`${IMAGE_PLACEHOLDER}\\d+`, 'g'), 'https://example.invalid/x.png'));

    const actor = meta.actor ? { actor: meta.actor } : {};
    const created = this.deps.artifacts.create({ ownerId: user.id, type: 'doc', content: '', workspaceId: meta.workspaceId ?? null, ...actor });
    try {
      const notes = [...prepared.notes];
      markdown = await this.storeImages(user, created.id, markdown, prepared.images, notes, IMAGE_PLACEHOLDER);
      const { doc, droppedImages, droppedLinks } = parseMarkdown(markdown);
      if (droppedLinks) notes.push({ what: 'Link to an unsafe address', became: 'Kept the text, dropped the link', count: droppedLinks });
      if (droppedImages) notes.push({ what: 'Image from an unsafe address', became: 'Left out', count: droppedImages });

      const artifact = this.deps.artifacts.update(created.id, { content: markdown, baseVersion: created.version, ...actor });
      if (meta.folderId) this.deps.folders.file(user.id, artifact.id, meta.folderId);
      return {
        artifact,
        report: { source: meta.source, counts: countsOf(doc, plainText), changes: notes, warnings: prepared.warnings },
      };
    } catch (error) {
      // Leave nothing half-imported behind.
      this.deps.artifacts.delete(created.id, meta.actor);
      throw error;
    }
  }

  /** Stores each embedded image as an asset of the doc and points the Markdown at it. */
  private async storeImages(
    user: UserRow,
    artifactId: string,
    markdown: string,
    images: string[],
    notes: ConversionNote[],
    imagePlaceholder: string,
  ): Promise<string> {
    const urls: (string | null)[] = [];
    let skipped = 0;
    for (const [index, src] of images.entries()) {
      const data = /^data:([^;,]+);base64,(.*)$/s.exec(src);
      if (!data) {
        urls.push(src); // An http(s) image stays where it is.
        continue;
      }
      try {
        const bytes = new Uint8Array(Buffer.from(data[2]!, 'base64'));
        if (bytes.byteLength > this.deps.assets.maxBytes) throw new Error('too big');
        this.deps.artifacts.requireStorage(user.id, bytes.byteLength);
        const asset = await this.deps.assets.upload({
          artifactId,
          uploadedByUserId: user.id,
          bytes,
          filename: `image-${index + 1}.${data[1]!.split('/')[1] ?? 'png'}`,
        });
        urls.push(asset.url);
      } catch {
        urls.push(null);
        skipped += 1;
      }
    }
    if (skipped) notes.push({ what: 'Image too large or over your storage', became: 'Left out', count: skipped });
    return markdown.replace(new RegExp(`!\\[([^\\]]*)\\]\\(${imagePlaceholder}(\\d+)\\)`, 'g'), (_m, alt: string, n: string) => {
      const url = urls[Number(n)];
      return url ? `![${alt}](${url})` : '';
    });
  }
}

function countsOf(doc: JSONContent, plainText: (node: JSONContent) => string): ImportReport['counts'] {
  const counts = { blocks: doc.content?.length ?? 0, headings: 0, tables: 0, images: 0, links: 0, words: 0 };
  const walk = (node: JSONContent) => {
    if (node.type === 'heading') counts.headings += 1;
    if (node.type === 'table') counts.tables += 1;
    if (node.type === 'image') counts.images += 1;
    if (node.marks?.some((mark) => mark.type === 'link')) counts.links += 1;
    node.content?.forEach(walk);
  };
  walk(doc);
  counts.words = (plainText(doc).match(/\S+/g) ?? []).length;
  return counts;
}

function cleanName(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? '';
  const cleaned = [...base]
    .filter((char) => char.charCodeAt(0) > 0x1f && char !== '"')
    .join('')
    .trim()
    .slice(0, 200);
  return cleaned || 'Untitled';
}
