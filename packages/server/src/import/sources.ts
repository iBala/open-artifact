/**
 * Turning each importable format into HTML or Markdown.
 *
 * Word files go through mammoth. Older formats (.doc, .odt, .rtf) are first
 * converted to .docx by LibreOffice, when the instance has it. Google Docs
 * shared as "anyone with the link" are fetched through Google's own .docx
 * export. Markdown and text come in as they are.
 */

import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ApiError } from '../errors.js';
import { createLimiter } from './limit.js';
import { checkDocxArchive } from './zip-guard.js';

/** LibreOffice is heavy: two conversions at a time, a few more waiting. */
const soffice = createLimiter(2, 8, 'The converter is busy. Try the import again in a minute.');

export type ImportKind = 'docx' | 'legacy' | 'markdown' | 'html' | 'text';

const EXTENSIONS: Record<string, ImportKind> = {
  docx: 'docx',
  doc: 'legacy',
  odt: 'legacy',
  rtf: 'legacy',
  md: 'markdown',
  markdown: 'markdown',
  html: 'html',
  htm: 'html',
  txt: 'text',
};

export const ACCEPTED_EXTENSIONS = Object.keys(EXTENSIONS);
/** Files that become a deck instead (import/deck.ts). */
export const DECK_EXTENSIONS = ['pptx'];

export function kindOf(filename: string): ImportKind {
  const extension = /\.([a-z0-9]+)$/i.exec(filename)?.[1]?.toLowerCase() ?? '';
  const kind = EXTENSIONS[extension];
  if (!kind) {
    throw new ApiError(
      'validation_failed',
      `Open Artifact can import ${[...ACCEPTED_EXTENSIONS, ...DECK_EXTENSIONS].map((e) => `.${e}`).join(', ')}. "${filename}" is none of those.`,
    );
  }
  return kind;
}

export interface WordConversion {
  html: string;
  warnings: string[];
}

/** A .docx file as HTML, with images inlined as data: URIs for the caller to store. */
export async function docxToHtml(bytes: Uint8Array): Promise<WordConversion> {
  if (!(bytes[0] === 0x50 && bytes[1] === 0x4b)) {
    throw new ApiError('validation_failed', 'That file is not a Word document (.docx), or it is damaged.');
  }
  checkDocxArchive(bytes);
  try {
    const { default: mammoth } = await import('mammoth');
    const result = await mammoth.convertToHtml(
      { buffer: Buffer.from(bytes) },
      {
        externalFileAccess: false,
        styleMap: ['comment-reference => sup'],
        convertImage: mammoth.images.imgElement(async (image) => ({
          src: `data:${image.contentType};base64,${await image.read('base64')}`,
        })),
      },
    );
    return {
      html: result.value,
      warnings: result.messages.map((message) => message.message),
    };
  } catch {
    throw new ApiError('validation_failed', 'That Word document could not be read. It may be damaged or password-protected.');
  }
}

/** .doc, .odt and .rtf, converted to .docx by LibreOffice running headless. */
export async function legacyToDocx(
  bytes: Uint8Array,
  filename: string,
  sofficePath: string | null,
): Promise<Uint8Array> {
  if (!sofficePath) {
    throw new ApiError(
      'validation_failed',
      'This instance cannot convert .doc, .odt or .rtf files. Save the file as .docx in Word or LibreOffice and import that.',
    );
  }
  const dir = await mkdtemp(join(tmpdir(), 'oa-import-'));
  try {
    const extension = /\.([a-z0-9]+)$/i.exec(filename)?.[1]?.toLowerCase() ?? 'doc';
    const input = join(dir, `input.${extension}`);
    await writeFile(input, bytes);
    await soffice.run(() => new Promise<void>((resolve, reject) => {
      execFile(
        sofficePath,
        [
          // Its own profile, so concurrent conversions do not lock each other out.
          `-env:UserInstallation=${pathToFileURL(join(dir, 'profile')).href}`,
          '--headless',
          '--norestore',
          '--convert-to',
          'docx',
          '--outdir',
          dir,
          input,
        ],
        { timeout: 60_000, maxBuffer: 1024 * 1024 },
        (error) => (error ? reject(error) : resolve()),
      );
    }));
    return new Uint8Array(await readFile(join(dir, 'input.docx')));
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError('validation_failed', 'That file could not be converted. It may be damaged or password-protected.');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

// --- Google Docs ---------------------------------------------------------------

const GOOGLE_DOC_ID = /^[A-Za-z0-9_-]{20,}$/;
/** Hosts the export may pass through. Anything else ends the fetch. */
const GOOGLE_HOSTS = [/^docs\.google\.com$/, /^[a-z0-9-]+\.googleusercontent\.com$/];
const PPTX_TYPE = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
const DOCX_TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

/**
 * The document id from a Google Docs link, or an error saying what a valid
 * link looks like. Only docs.google.com/document/d/<id>/… is accepted, over
 * https, with no credentials or port, so the link cannot point us anywhere else.
 */
export function googleDocId(link: unknown): string {
  const failure = new ApiError(
    'validation_failed',
    'Paste a Google Docs link, like https://docs.google.com/document/d/…/edit, or a Google Slides one.',
  );
  if (typeof link !== 'string' || link.length > 2000) throw failure;
  let url: URL;
  try {
    url = new URL(link.trim());
  } catch {
    throw failure;
  }
  if (url.protocol !== 'https:' || url.hostname !== 'docs.google.com' || url.port || url.username || url.password) {
    throw failure;
  }
  const match = /^\/document\/(?:u\/\d+\/)?d\/([^/]+)(?:\/|$)/.exec(url.pathname);
  const id = match?.[1];
  if (!id || !GOOGLE_DOC_ID.test(id)) throw failure;
  return id;
}

/** The id from a Google Slides link, or null when it is not one. The same rules as for a doc. */
export function googleSlidesId(link: unknown): string | null {
  if (typeof link !== 'string' || link.length > 2000 || !URL.canParse(link.trim())) return null;
  const url = new URL(link.trim());
  if (url.protocol !== 'https:' || url.hostname !== 'docs.google.com' || url.port || url.username || url.password) return null;
  const id = /^\/presentation\/(?:u\/\d+\/)?d\/([^/]+)(?:\/|$)/.exec(url.pathname)?.[1];
  return id && GOOGLE_DOC_ID.test(id) ? id : null;
}

export interface FetchedGoogleDoc {
  bytes: Uint8Array;
  /** The file name Google gave the export, without .docx, when it said. */
  title: string | null;
}

/** What Google exports, by the kind of link. */
const GOOGLE_EXPORTS = {
  document: { url: (id: string) => `https://docs.google.com/document/d/${id}/export?format=docx`, type: DOCX_TYPE, extension: 'docx', name: 'doc', app: 'Google Docs' },
  presentation: { url: (id: string) => `https://docs.google.com/presentation/d/${id}/export/pptx`, type: PPTX_TYPE, extension: 'pptx', name: 'presentation', app: 'Google Slides' },
} as const;

/** Fetches a public Google Doc as .docx, or Google Slides as .pptx, following only Google's own redirects. */
export async function fetchGoogleDoc(
  id: string,
  maxBytes: number,
  fetchImpl: typeof fetch = fetch,
  kind: keyof typeof GOOGLE_EXPORTS = 'document',
): Promise<FetchedGoogleDoc> {
  const wanted = GOOGLE_EXPORTS[kind];
  let url: string = wanted.url(id);
  const deadline = AbortSignal.timeout(20_000);
  for (let hop = 0; hop < 5; hop += 1) {
    let response: Response;
    try {
      response = await fetchImpl(url, { redirect: 'manual', signal: deadline, headers: { accept: wanted.type } });
    } catch {
      throw new ApiError('validation_failed', `${wanted.app} did not answer in time. Try again in a moment.`);
    }
    if (response.status >= 300 && response.status < 400) {
      const next = response.headers.get('location');
      const target = next ? new URL(next, url) : null;
      if (!target || target.protocol !== 'https:' || !GOOGLE_HOSTS.some((host) => host.test(target.hostname))) {
        // Google sends a private doc to its sign-in page.
        throw privateDoc(wanted);
      }
      url = target.href;
      continue;
    }
    if (response.status === 401 || response.status === 403 || response.status === 404) throw privateDoc(wanted);
    if (!response.ok) throw new ApiError('validation_failed', `${wanted.app} refused the export (${response.status}).`);
    const type = response.headers.get('content-type') ?? '';
    if (!type.includes(wanted.type)) throw privateDoc(wanted);
    const declared = Number(response.headers.get('content-length') ?? '0');
    if (declared > maxBytes) throw tooBig(maxBytes);
    const bytes = await readCapped(response, maxBytes);
    const disposition = response.headers.get('content-disposition') ?? '';
    const name = /filename\*=UTF-8''([^;]+)/i.exec(disposition)?.[1] ?? /filename="([^"]+)"/i.exec(disposition)?.[1];
    const title = name ? safeDecode(name).replace(/\.(docx|pptx)$/i, '') || null : null;
    return { bytes, title };
  }
  throw new ApiError('validation_failed', `${wanted.app} redirected too many times.`);
}

/** decodeURIComponent that keeps the raw text when it is malformed, such as a lone '%'. */
function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function privateDoc(wanted: { name: string; extension: string; app: string }): ApiError {
  return new ApiError(
    'validation_failed',
    `That ${wanted.name} is not shared as "anyone with the link", so Open Artifact cannot read it. Change its sharing in ${wanted.app}, or download it as .${wanted.extension} and import the file.`,
  );
}

function tooBig(maxBytes: number): ApiError {
  return new ApiError(
    'payload_too_large',
    `That file is larger than the ${Math.round(maxBytes / 1024 / 1024)} MB this instance imports.`,
  );
}

async function readCapped(response: Response, maxBytes: number): Promise<Uint8Array> {
  const reader = response.body?.getReader();
  if (!reader) return new Uint8Array(await response.arrayBuffer());
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw tooBig(maxBytes);
    }
    chunks.push(value);
  }
  const joined = new Uint8Array(total);
  let at = 0;
  for (const chunk of chunks) {
    joined.set(chunk, at);
    at += chunk.byteLength;
  }
  return joined;
}

/** Plain text: each blank-line-separated run is a paragraph, kept literally. */
export function textToMarkdown(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .split(/\n{2,}/)
    .map((paragraph) =>
      paragraph
        .trim()
        .replace(/([\\`*_[\]<>#~|])/g, '\\$1')
        .replace(/^(\s*)([+-])(\s)/gm, '$1\\$2$3')
        .replace(/^(\s*\d+)([.)])(\s)/gm, '$1\\$2$3')
        .replace(/\n/g, '  \n'),
    )
    .filter(Boolean)
    .join('\n\n');
}
