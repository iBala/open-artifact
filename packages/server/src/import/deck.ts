/** Importing PowerPoint, a public Google Slides link or a Markdown outline as a new deck, with a report of what changed. */

import { deckFromMarkdown, emptyDeck, planOps, type Deck } from '@open-artifact/deck';
import type { AppContext } from '../http/app.js';
import type { Caller } from '../auth/caller.js';
import type { ArtifactDetail } from '../artifacts/service.js';
import { ApiError } from '../errors.js';
import { actorOf } from '../events/bus.js';
import { decksOf } from '../decks/index.js';
import type { ConversionNote } from './html-to-markdown.js';
import { readPptx, type PptxDeck } from './pptx.js';
import { fetchGoogleDoc } from './sources.js';
import { IMPORT_MAX_BYTES } from './service.js';

export interface DeckImportReport {
  source: { name: string; bytes: number; kind: 'pptx' | 'google-slides' | 'markdown' };
  counts: { slides: number; images: number; tables: number; charts: number };
  changes: ConversionNote[];
  warnings: string[];
}
export interface DeckImportResult {
  artifact: ArtifactDetail;
  report: DeckImportReport;
}

export async function importPptx(context: AppContext, caller: Caller, input: { filename: string; bytes: Uint8Array; folderId: string | null }, kind: 'pptx' | 'google-slides' = 'pptx'): Promise<DeckImportResult> {
  if (input.bytes.byteLength === 0) throw new ApiError('validation_failed', `${input.filename} is empty.`);
  const read = await readPptx(input.bytes);
  if (read.slides.length === 0) throw new ApiError('validation_failed', 'That presentation has no slides to import.');
  const title = read.title ?? (input.filename.replace(/\.pptx$/i, '').trim().slice(0, 300) || 'Imported deck');
  const notes = [...read.notes];
  const artifact = await store(context, caller, title, read, input.folderId, notes);
  return { artifact, report: { source: { name: input.filename, bytes: input.bytes.byteLength, kind }, counts: countsOf(read.slides), changes: notes, warnings: [] } };
}

export async function importGoogleSlides(context: AppContext, caller: Caller, id: string, folderId: string | null, fetchImpl?: typeof fetch): Promise<DeckImportResult> {
  const file = await fetchGoogleDoc(id, IMPORT_MAX_BYTES, fetchImpl, 'presentation');
  return importPptx(context, caller, { filename: `${file.title ?? 'Google Slides'}.pptx`, bytes: file.bytes, folderId }, 'google-slides');
}

export async function importMarkdownDeck(context: AppContext, caller: Caller, input: { filename: string; bytes: Uint8Array; folderId: string | null }): Promise<DeckImportResult> {
  const markdown = new TextDecoder().decode(input.bytes);
  const read = deckFromMarkdown(markdown, input.filename.replace(/\.[a-z]+$/i, '') || 'Imported deck');
  if (!read.ops.length) throw new ApiError('validation_failed', `${input.filename} has nothing to put on a slide. Start each slide with a "## " heading.`);
  let deck: Deck = emptyDeck(read.title.slice(0, 300));
  for (let from = 0; from < read.ops.length; from += 300) {
    const result = planOps(deck, read.ops.slice(from, from + 300), { mode: 'direct', author: context.kernel.authorOf(caller) });
    if (!result.ok) throw new ApiError('validation_failed', result.errors[0]!.message);
    deck = result.deck;
  }
  const artifact = decksOf(context).store(caller, deck, input.folderId ?? undefined);
  return {
    artifact,
    report: {
      source: { name: input.filename, bytes: input.bytes.byteLength, kind: 'markdown' },
      counts: countsOf(deck.slides),
      changes: read.skippedImages.length ? [{ what: 'Picture linked from elsewhere', became: 'Left out', count: read.skippedImages.length }] : [],
      warnings: [],
    },
  };
}

async function store(context: AppContext, caller: Caller, title: string, read: PptxDeck, folderId: string | null, notes: ConversionNote[]): Promise<ArtifactDetail> {
  const decks = decksOf(context);
  const empty = emptyDeck(title);
  // Made first, so its pictures have somewhere to live; deleted again if anything fails.
  const created = decks.store(caller, empty, folderId ?? undefined);
  try {
    const addresses: Array<string | null> = [];
    let skipped = 0;
    for (const [index, bytes] of read.media.entries()) {
      try {
        if (bytes.byteLength > context.assets.maxBytes) throw new ApiError('payload_too_large', 'Too large');
        context.artifacts.requireStorage(created.ownerId, bytes.byteLength);
        const asset = await context.assets.upload({ artifactId: created.id, uploadedByUserId: caller.user!.id, bytes, filename: `picture-${index + 1}` });
        addresses.push(`/api/assets/${asset.id}`);
      } catch (error) {
        if (!(error instanceof ApiError)) throw error;
        addresses.push(null);
        skipped += 1;
      }
    }
    if (skipped) notes.push({ what: 'Picture too large or over your storage', became: 'Left out', count: skipped });
    const real = (src: string) => addresses[Number(src.replace('media:', ''))] ?? null;
    const slides = read.slides.map((slide) => {
      const { background, ...rest } = slide;
      const image = background?.image ? real(background.image) : null;
      const kept = background && (image || background.color) ? { ...(background.color ? { color: background.color } : {}), ...(image ? { image } : {}) } : undefined;
      return {
        ...rest,
        ...(kept ? { background: kept } : {}),
        elements: slide.elements.flatMap((el) => {
          if (el.type !== 'image' || !el.props.src) return [el];
          const src = real(el.props.src);
          return src ? [{ ...el, props: { ...el.props, src } }] : [];
        }),
      };
    });
    return decks.fill(created.id, { ...empty, theme: read.theme, settings: { ...empty.settings, ...read.settings }, slides });
  } catch (error) {
    context.artifacts.delete(created.id, actorOf(caller));
    throw error;
  }
}

function countsOf(slides: Deck['slides']): DeckImportReport['counts'] {
  const count = (type: string) => slides.reduce((sum, slide) => sum + slide.elements.filter((el) => el.type === type).length, 0);
  return { slides: slides.length, images: count('image'), tables: count('table'), charts: count('chart') };
}
