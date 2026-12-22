/**
 * Decks on the server (DECKS_BRD.md): what every deck MCP tool and its REST
 * twin under /api/v1/decks does. One function per tool, taking a Caller and
 * the tool's parsed input, so the two ways in answer with the same thing.
 *
 * Changes go through the ops kernel (types/kernel.ts), as docs' and
 * dashboards' do.
 */

import * as Y from 'yjs';
import { and, desc, eq } from 'drizzle-orm';
import {
  DECK_GUIDE,
  brandTheme,
  deckFromMarkdown,
  deckFromSnapshot,
  deckRevision,
  deckSnapshot,
  deckToYDoc,
  emptyDeck,
  isAssetSrc,
  newId as newDeckId,
  planOps,
  plainWords,
  readDeck,
  slideTitle,
  textOfElement,
  viewerDeck,
  writeDeck,
  yDocToDeck,
  type Deck,
  type FontKey,
  type Problem,
} from '@open-artifact/deck';
import type { AppContext } from '../http/app.js';
import type { ArtifactDetail } from '../artifacts/service.js';
import { canAccess } from '../artifacts/access.js';
import { isAgentCaller, requireScope, requireTypeGrant, type Caller } from '../auth/caller.js';
import { artifactVersions, artifactYdocs, templates } from '../db/schema.js';
import { copyLogoToDoc } from '../brands/service.js';
import { newId } from '../ids.js';
import { ApiError, notFound } from '../errors.js';
import { actorOf } from '../events/bus.js';
import { opsRefused, type BatchResult } from '../types/kernel.js';
import type { OpsAuthor } from '../types/driver.js';
import { DECK_FALLBACK_TITLE, deckOpsError } from '../types/deck-driver.js';
import { nowIso } from '../time.js';
import type { SlideTargets } from '../comments/service.js';
import type { DeckInput } from './inputs.js';
import { BUILT_IN_DECKS } from './templates.js';

export type DeckAccess = 'view' | 'comment' | 'edit' | 'owner';

const MAX_PERSONAL_TEMPLATES = 100;

export class DeckService {
  constructor(private readonly context: AppContext) {}

  url(artifact: Pick<ArtifactDetail, 'slug'>): string {
    return `${this.context.config.baseUrl}/a/${artifact.slug}`;
  }

  /** A deck by id or link that the caller may at least view; refused the same way otherwise. */
  resolve(caller: Caller, reference: string): { artifact: ArtifactDetail; access: DeckAccess } {
    requireTypeGrant(caller, 'deck', 'read');
    const { artifacts, sharing } = this.context;
    const fromLink = /\/a\/([A-Za-z0-9_-]+)/.exec(reference)?.[1];
    let artifact: ArtifactDetail | null = fromLink ? artifacts.findBySlug(fromLink) : null;
    if (!artifact) {
      try {
        artifact = artifacts.get(reference);
      } catch {
        artifact = null;
      }
    }
    const missing = new ApiError('not_found', 'No deck you can open has that id or link.');
    if (!artifact) throw missing;
    const facts = sharing.accessFactsFor(artifact);
    if (!canAccess(caller, facts, 'view')) {
      if (caller.user && canAccess(caller.user, facts, 'view')) requireScope(caller, 'artifacts:read');
      throw missing;
    }
    if (artifact.type !== 'deck') throw new ApiError('unsupported_type', `That artifact is a ${artifact.type}, not a deck.`);
    const access: DeckAccess = canAccess(caller, facts, 'manage') ? 'owner' : canAccess(caller, facts, 'edit') ? 'edit' : canAccess(caller, facts, 'comment') ? 'comment' : 'view';
    return { artifact, access };
  }

  private requireEdit(caller: Caller, access: DeckAccess): void {
    requireTypeGrant(caller, 'deck', 'write');
    if (access === 'edit' || access === 'owner') return;
    requireScope(caller, 'artifacts:write');
    throw new ApiError('forbidden', 'You can read this deck but not change it. Ask its owner for edit access.');
  }

  private requireUser(caller: Caller) {
    if (!caller.user) throw new ApiError('unauthenticated', 'You need to be signed in to do this.');
    return caller.user;
  }

  /** The deck as it stands, unsaved live edits included. */
  async live(artifactId: string): Promise<Deck> {
    const copy = await this.context.realtime.snapshotState(artifactId);
    try {
      return yDocToDeck(copy);
    } finally {
      copy.destroy();
    }
  }

  /** The deck as this caller may have it: people who can only view get no notes, suggestions or skipped slides. */
  async visible(caller: Caller, reference: string): Promise<{ artifact: ArtifactDetail; access: DeckAccess; deck: Deck }> {
    const { artifact, access } = this.resolve(caller, reference);
    const deck = await this.live(artifact.id);
    return { artifact, access, deck: access === 'view' ? viewerDeck(deck) : deck };
  }

  private requireOwnFolder(userId: string, folderId: string): void {
    if (!this.context.folders.list(userId).folders.some((folder) => folder.id === folderId)) throw notFound('folder');
  }

  // --- making decks --------------------------------------------------------

  guide() {
    return { text: DECK_GUIDE };
  }

  /** Stores a finished deck as a new artifact. */
  store(caller: Caller, deck: Deck, folderId?: string): ArtifactDetail {
    const user = this.requireUser(caller);
    requireScope(caller, 'artifacts:write');
    requireTypeGrant(caller, 'deck', 'write');
    if (folderId !== undefined) this.requireOwnFolder(user.id, folderId);
    const created = this.context.artifacts.create({
      ownerId: user.id,
      connectionId: caller.actor?.kind === 'mcp' ? caller.actor.connectionId : null,
      type: 'deck',
      content: deckSnapshot(deck),
      ...(caller.workspace?.id ? { workspaceId: caller.workspace.id } : {}),
      actor: actorOf(caller),
    });
    this.storeState(created.id, deck);
    // An agent keeps building what it made: its own deck takes direct edits.
    if (isAgentCaller(caller)) this.context.readers.setAiEditMode(created.id, 'direct');
    if (folderId !== undefined) this.context.folders.file(user.id, created.id, folderId);
    return this.context.artifacts.get(created.id);
  }

  private storeState(artifactId: string, deck: Deck): void {
    const document = deckToYDoc(deck);
    const state = Buffer.from(Y.encodeStateAsUpdate(document));
    document.destroy();
    this.context.database.db
      .insert(artifactYdocs)
      .values({ artifactId, state, updatedAt: nowIso() })
      .onConflictDoUpdate({ target: artifactYdocs.artifactId, set: { state, updatedAt: nowIso() } })
      .run();
  }

  /** Replaces what a deck made a moment ago holds, as part of making it: no version, no history. */
  fill(artifactId: string, deck: Deck): ArtifactDetail {
    this.context.artifacts.writeSnapshot(artifactId, deckSnapshot(deck), { version: false });
    this.storeState(artifactId, deck);
    return this.context.artifacts.get(artifactId);
  }

  /**
   * Stores a deck whose pictures belong to other artifacts, copying each one
   * the caller may see. A picture they may not see becomes an empty box.
   */
  private async storeCopy(caller: Caller, deck: Deck, folderId?: string): Promise<ArtifactDetail> {
    const created = this.store(caller, deck, folderId);
    const { assets, artifacts, sharing } = this.context;
    const copies = new Map<string, string | null>();
    const copy = async (src: string): Promise<string | null> => {
      const known = copies.get(src);
      if (known !== undefined) return known;
      let next: string | null = null;
      try {
        const row = assets.row(src.slice('/api/assets/'.length));
        if (canAccess(caller, sharing.accessFactsFor(artifacts.get(row.artifactId)), 'view')) {
          const bytes = await assets.bytesOf(row);
          artifacts.requireStorage(caller.user!.id, bytes.byteLength);
          next = `/api/assets/${(await assets.upload({ artifactId: created.id, uploadedByUserId: caller.user!.id, bytes, filename: row.filename })).id}`;
        }
      } catch (error) {
        if (!(error instanceof ApiError) || error.code === 'validation_failed') throw error;
      }
      copies.set(src, next);
      return next;
    };
    try {
      const pictures = await mapImages(deck, copy);
      if (copies.size === 0) return created;
      return this.fill(created.id, pictures);
    } catch (error) {
      artifacts.delete(created.id, actorOf(caller));
      throw error;
    }
  }

  async create(caller: Caller, input: DeckInput<'create_deck'>) {
    this.requireUser(caller);
    const given = [input.slides, input.markdown, input.template].filter((v) => v !== undefined).length;
    if (given > 1) throw new ApiError('validation_failed', 'Send one of slides, markdown or template, not several.');
    const author = this.context.kernel.authorOf(caller);
    const themeOp = input.theme ? [{ op: 'set_theme', theme: input.theme }] : [];

    if (input.template !== undefined) {
      const template = this.templateDeck(input.template, caller);
      const deck = this.planned({ ...template, title: input.title ?? template.title }, themeOp, author).deck;
      const artifact = await this.storeCopy(caller, deck, input.folder_id);
      return this.createdView(artifact, await this.live(artifact.id), []);
    }
    let title = input.title;
    let ops: unknown[] = (input.slides ?? []).map((slide) => ({ ...slide, op: 'add_slide' }));
    let skipped: string[] = [];
    if (input.markdown !== undefined) {
      const read = deckFromMarkdown(input.markdown, title ?? DECK_FALLBACK_TITLE);
      title ??= read.title;
      ops = read.ops;
      skipped = read.skippedImages;
    }
    const planned = this.planned(emptyDeck(title ?? DECK_FALLBACK_TITLE), [...themeOp, ...ops], author);
    this.requireImagesVisible(caller, planned.deck);
    const artifact = await this.storeCopy(caller, planned.deck, input.folder_id);
    return { ...this.createdView(artifact, await this.live(artifact.id), planned.warnings), ...(skipped.length ? { skipped_images: skipped } : {}) };
  }

  /** Runs ops on a deck that is not stored yet. */
  private planned(start: Deck, ops: unknown[], author: OpsAuthor): { deck: Deck; warnings: Problem[] } {
    let deck = start;
    const warnings: Problem[] = [];
    // A new deck may be longer than one batch.
    for (let at = 0; at < ops.length; at += 300) {
      const result = planOps(deck, ops.slice(at, at + 300), { mode: 'direct', author });
      if (!result.ok) throw opsRefused(result.errors.map(deckOpsError));
      deck = result.deck;
      warnings.push(...result.warnings);
    }
    return { deck, warnings };
  }

  private requireImagesVisible(caller: Caller, deck: Deck): void {
    for (const src of imagesOf(deck)) {
      const id = src.slice('/api/assets/'.length);
      let ok = false;
      try {
        const row = this.context.assets.row(id);
        ok = canAccess(caller, this.context.sharing.accessFactsFor(this.context.artifacts.get(row.artifactId)), 'view');
      } catch {
        ok = false;
      }
      if (!ok) throw new ApiError('validation_failed', `There is no uploaded file ${src} you can use. Create the deck first, then add the picture with add_deck_image.`);
    }
  }

  private createdView(artifact: ArtifactDetail, deck: Deck, warnings: Problem[]) {
    return {
      id: artifact.id,
      url: this.url(artifact),
      title: artifact.title,
      revision: deckRevision(deck),
      version: artifact.version,
      slides: deck.slides.map((slide, i) => ({ id: slide.id, number: i + 1, layout: slide.layout, title: slideTitle(slide) })),
      warnings: warnings.map((w) => w.message),
    };
  }

  // --- reading and changing ---------------------------------------------------

  async read(caller: Caller, input: DeckInput<'read_deck'>) {
    const { artifact, access, deck } = await this.visible(caller, input.deck);
    for (const id of input.slides ?? []) {
      if (!deck.slides.some((slide) => slide.id === id)) throw new ApiError('validation_failed', `No slide ${id} in this deck. Its slides: ${deck.slides.map((s) => s.id).join(', ') || 'none'}.`);
    }
    return {
      id: artifact.id,
      url: this.url(artifact),
      version: artifact.version,
      access,
      agents_may_edit_directly: this.context.kernel.agentsMayEditDirectly(artifact.id),
      ...readDeck(deck, { viewer: access === 'view', ...(input.slides ? { slides: input.slides } : {}), ...(input.detail ? { detail: input.detail } : {}) }),
    };
  }

  /** The whole deck, for the web reader and history. */
  async state(caller: Caller, reference: string) {
    const { artifact, access, deck } = await this.visible(caller, reference);
    return { id: artifact.id, access, version: artifact.version, revision: deckRevision(deck), deck };
  }

  /** The same for a reader the route let in by a verified link: always the viewer's copy. */
  async stateForReader(artifact: ArtifactDetail) {
    const deck = viewerDeck(await this.live(artifact.id));
    return { id: artifact.id, access: 'view' as const, version: artifact.version, revision: deckRevision(deck), deck };
  }

  async edit(caller: Caller, input: DeckInput<'edit_deck'>, internal: { author?: OpsAuthor } = {}) {
    const { artifact } = this.resolve(caller, input.deck);
    const result: BatchResult = await this.context.kernel.applyBatch(artifact.id, caller, input.ops, {
      mode: input.mode ?? 'suggest',
      ...(internal.author ? { author: internal.author } : {}),
      ...(input.base_revision !== undefined ? { base_revision: input.base_revision } : {}),
      ...(input.idempotency_key !== undefined ? { idempotency_key: input.idempotency_key } : {}),
      ...(input.dry_run ? { dry_run: true } : {}),
      ...(input.thread_id !== undefined ? { thread_id: input.thread_id } : {}),
    });
    const extra = (result.extra ?? {}) as { summary?: string[]; warnings?: string[]; slides?: string[] };
    return {
      ok: true as const,
      id: artifact.id,
      url: this.url(artifact),
      mode: result.mode,
      dry_run: result.dryRun,
      replayed: result.replayed,
      applied: result.applied,
      revision: result.revision,
      created: result.created,
      slides: extra.slides ?? [],
      summary: extra.summary ?? [result.summary],
      ...(result.suggestionIds[0] ? { suggestion_id: result.suggestionIds[0] } : {}),
      warnings: extra.warnings ?? [],
    };
  }

  async addImage(caller: Caller, reference: string, bytes: Uint8Array, filename: string | null) {
    const user = this.requireUser(caller);
    const { artifact, access } = this.resolve(caller, reference);
    this.requireEdit(caller, access);
    if (bytes.byteLength > this.context.assets.maxBytes) throw new ApiError('payload_too_large', `A picture can be at most ${Math.floor(this.context.assets.maxBytes / 1024 / 1024)} MB.`);
    if (!isPicture(bytes)) throw new ApiError('validation_failed', 'That is not a PNG, JPEG, GIF or WebP picture.');
    this.context.artifacts.requireStorage(artifact.ownerId, bytes.byteLength);
    const asset = await this.context.assets.upload({ artifactId: artifact.id, uploadedByUserId: user.id, bytes, filename });
    return { id: artifact.id, src: `/api/assets/${asset.id}`, bytes: bytes.byteLength, content_type: asset.contentType };
  }

  async applyBrand(caller: Caller, reference: string, brandId: string) {
    const user = this.requireUser(caller);
    const { artifact, access } = this.resolve(caller, reference);
    this.requireEdit(caller, access);
    const brand = this.context.brands.visible(brandId, user);
    const deck = await this.live(artifact.id);
    const logo = await copyLogoToDoc(this.context.assets, brand, artifact.id, user.id);
    const font: FontKey = brand.font === 'serif' || brand.font === 'mono' ? brand.font : 'sans';
    const theme = { ...brandTheme(brand.color.toLowerCase(), font, deck.theme), chart: null, logo };
    const ops: unknown[] = [{ op: 'set_theme', theme }];
    if (brand.footerText) ops.push({ op: 'set_settings', footer: brand.footerText.slice(0, 200) });
    return this.edit(caller, { deck: artifact.id, ops, mode: 'direct' });
  }

  // --- history ----------------------------------------------------------------

  /** Earlier versions hold notes and slides since removed, so they are for people who may comment. */
  private requireHistory(access: DeckAccess): void {
    if (access === 'view') throw new ApiError('forbidden', "You can view this deck but not its history. Ask its owner for comment access.");
  }

  listVersions(caller: Caller, input: DeckInput<'list_deck_versions'>) {
    const { artifact, access } = this.resolve(caller, input.deck);
    this.requireHistory(access);
    return { id: artifact.id, url: this.url(artifact), current: artifact.version, versions: this.context.versions.list(artifact.id) };
  }

  versionDeck(caller: Caller, reference: string, version: number) {
    const { artifact, access } = this.resolve(caller, reference);
    this.requireHistory(access);
    const deck = deckFromSnapshot(this.context.versions.content(artifact.id, version).content);
    if (!deck) throw new ApiError('validation_failed', `Version ${version} holds no slides.`);
    return { version, deck };
  }

  async restore(caller: Caller, input: DeckInput<'restore_deck_version'>) {
    const { artifact, access } = this.resolve(caller, input.deck);
    this.requireEdit(caller, access);
    const { deck: old } = this.versionDeck(caller, artifact.id, input.version);
    let revision = '';
    await this.context.realtime.applyBatch(
      artifact.id,
      (document) => {
        // What was waiting for a decision still is; the old version's were decided long ago.
        const next = { ...old, suggestions: yDocToDeck(document).suggestions };
        writeDeck(document, next, 'server:restore');
        revision = deckRevision(next);
        return { ok: true };
      },
      { reason: 'restore', userId: caller.user?.id ?? null },
    );
    const after = this.context.artifacts.get(artifact.id).version;
    if (after !== artifact.version) this.setLabel(artifact.id, after, `Restored version ${input.version}`);
    return { id: artifact.id, url: this.url(artifact), restored_from: input.version, version: after, revision };
  }

  async label(caller: Caller, input: DeckInput<'label_deck_version'>) {
    const { artifact, access } = this.resolve(caller, input.deck);
    this.requireEdit(caller, access);
    let version = input.version;
    if (version === undefined) {
      version = this.context.artifacts.writeSnapshot(artifact.id, deckSnapshot(await this.live(artifact.id)), {
        version: true,
        reason: 'saved',
        createdByUserId: caller.user?.id ?? null,
      }).version;
    } else {
      this.context.versions.content(artifact.id, version); // 404 when there is no such version
    }
    this.setLabel(artifact.id, version, input.label);
    return { id: artifact.id, url: this.url(artifact), version: this.context.versions.list(artifact.id).find((entry) => entry.version === version) };
  }

  private setLabel(artifactId: string, version: number, label: string): void {
    this.context.database.db
      .update(artifactVersions)
      .set({ label })
      .where(and(eq(artifactVersions.artifactId, artifactId), eq(artifactVersions.version, version)))
      .run();
  }

  async duplicate(caller: Caller, input: DeckInput<'duplicate_deck'>) {
    this.requireUser(caller);
    const { artifact, deck } = await this.visible(caller, input.deck);
    const copy: Deck = { ...deck, title: input.title ?? `Copy of ${deck.title}`.slice(0, 300), suggestions: [] };
    const created = await this.storeCopy(caller, copy, input.folder_id);
    return { ...this.createdView(created, await this.live(created.id), []), duplicated_from: artifact.id };
  }

  delete(caller: Caller, input: DeckInput<'delete_deck'>) {
    requireScope(caller, 'artifacts:delete');
    requireTypeGrant(caller, 'deck', 'delete');
    const { artifact, access } = this.resolve(caller, input.deck);
    if (access !== 'owner') throw new ApiError('forbidden', 'Only the owner can delete this deck.');
    this.context.artifacts.delete(artifact.id, actorOf(caller));
    return { deleted: true as const, id: artifact.id };
  }

  // --- templates ----------------------------------------------------------------

  /** The gallery, with each template's first slides for its thumbnail. */
  listTemplates(caller: Caller) {
    const view = (id: string, title: string, description: string, source: 'builtin' | 'personal', deck: Deck) => ({
      id, title, description, source, slide_count: deck.slides.length, theme: deck.theme,
      preview: { ...deck, suggestions: [], slides: deck.slides.slice(0, 4).map((slide) => ({ ...slide, notes: '' })) },
    });
    const personal = caller.user
      ? this.context.database.db
          .select()
          .from(templates)
          .where(and(eq(templates.kind, 'deck'), eq(templates.ownerId, caller.user.id), caller.workspace?.id ? eq(templates.workspaceId, caller.workspace.id) : undefined))
          .orderBy(desc(templates.updatedAt))
          .all()
          .flatMap((row) => {
            const deck = deckFromSnapshot(row.body);
            return deck ? [view(row.id, row.title, row.description ?? '', 'personal', deck)] : [];
          })
      : [];
    return { templates: [...BUILT_IN_DECKS.map((t) => view(t.id, t.title, t.description, 'builtin', builtIn(t.id)!)), ...personal] };
  }

  private templateDeck(id: string, caller: Caller): Deck {
    const found = builtIn(id);
    if (found) return found;
    const row = caller.user
      ? this.context.database.db.select().from(templates).where(and(eq(templates.kind, 'deck'), eq(templates.id, id), eq(templates.ownerId, caller.user.id))).get()
      : undefined;
    const deck = row ? deckFromSnapshot(row.body) : null;
    if (!deck) throw new ApiError('not_found', `There is no deck template "${id}". See list_deck_templates.`);
    return { ...deck, title: row!.title };
  }

  async saveTemplate(caller: Caller, reference: string, input: { title?: string; description?: string }) {
    const user = this.requireUser(caller);
    requireScope(caller, 'artifacts:write');
    const { artifact, deck } = await this.visible(caller, reference);
    const count = this.context.database.db.select({ id: templates.id }).from(templates).where(eq(templates.ownerId, user.id)).all().length;
    if (count >= MAX_PERSONAL_TEMPLATES) throw new ApiError('validation_failed', `You have ${count} templates, which is all one person can keep. Delete one first.`);
    const timestamp = nowIso();
    const row = {
      id: newId('tpl'), ownerId: user.id, kind: 'deck', category: 'business',
      title: input.title ?? deck.title, description: input.description ?? null,
      body: deckSnapshot({ ...deck, suggestions: [] }), fields: '[]',
      createdAt: timestamp, updatedAt: timestamp, workspaceId: this.context.artifacts.workspaceOf(artifact.id) ?? 'wsp_default',
    };
    this.context.database.db.insert(templates).values(row).run();
    return { id: row.id, title: row.title };
  }

  deleteTemplate(caller: Caller, id: string): void {
    const user = this.requireUser(caller);
    const { changes } = this.context.database.db.delete(templates).where(and(eq(templates.kind, 'deck'), eq(templates.id, id), eq(templates.ownerId, user.id))).run();
    if (changes === 0) throw notFound('template');
  }

  // --- comments -------------------------------------------------------------------

  /** For the comment routes: what can be commented on, as the deck stands. */
  async commentTargets(artifactId: string): Promise<SlideTargets> {
    const deck = await this.live(artifactId);
    const targets: SlideTargets = { slides: new Map(), elements: new Map() };
    deck.slides.forEach((slide, i) => {
      targets.slides.set(slide.id, slideTitle(slide) || `Slide ${i + 1}`);
      for (const el of slide.elements) targets.elements.set(el.id, { slideId: slide.id, label: plainWords(textOfElement(el)) || el.type });
    });
    return targets;
  }
}

const builtDecks = new Map<string, Deck>();
/** A built-in template as a deck; built once, copied with fresh ids each time it is used. */
function builtIn(id: string): Deck | null {
  const spec = BUILT_IN_DECKS.find((t) => t.id === id);
  if (!spec) return null;
  let deck = builtDecks.get(id);
  if (!deck) {
    const start = { ...emptyDeck(spec.title), theme: { preset: spec.preset } };
    const result = planOps(start, spec.slides.map((slide) => ({ op: 'add_slide', placeholders: true, ...slide })), { mode: 'direct', author: { id: 'templates', kind: 'user', name: 'Templates' } });
    if (!result.ok) throw new Error(`Deck template ${id}: ${result.errors[0]?.message}`);
    deck = result.deck;
    builtDecks.set(id, deck);
  }
  return { ...deck, slides: deck.slides.map((slide) => ({ ...slide, id: newDeckId('s'), elements: slide.elements.map((el) => ({ ...el, id: newDeckId('e') })) })) };
}

function imagesOf(deck: Deck): string[] {
  const found = new Set<string>();
  const add = (src: unknown) => { if (isAssetSrc(src)) found.add(src); };
  add(deck.theme.logo);
  for (const slide of deck.slides) {
    add(slide.background?.image);
    for (const el of slide.elements) if (el.type === 'image') add(el.props.src);
  }
  return [...found];
}

/** The deck with every picture's address passed through `map`; null removes it. */
export async function mapImages(deck: Deck, map: (src: string) => Promise<string | null>): Promise<Deck> {
  const next = new Map<string, string | null>();
  for (const src of imagesOf(deck)) next.set(src, await map(src));
  const { logo, ...theme } = deck.theme;
  const newLogo = logo ? next.get(logo) : null;
  return {
    ...deck,
    theme: { ...theme, ...(newLogo ? { logo: newLogo } : {}) },
    slides: deck.slides.map((slide) => {
      const { background, ...rest } = slide;
      let kept = background;
      if (background?.image) {
        const { image, ...others } = background;
        const moved = next.get(image);
        kept = moved ? { ...others, image: moved } : others;
      }
      return {
        ...rest,
        ...(kept && Object.keys(kept).length ? { background: kept } : {}),
        elements: slide.elements.map((el) => (el.type === 'image' && el.props.src ? { ...el, props: { ...el.props, src: next.get(el.props.src) ?? null } } : el)),
      };
    }),
  };
}

export function isPicture(bytes: Uint8Array): boolean {
  const at = (offset: number, text: string) => [...text].every((ch, i) => bytes[offset + i] === ch.charCodeAt(0));
  return at(0, '\x89PNG') || (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) || at(0, 'GIF8') || (at(0, 'RIFF') && at(8, 'WEBP'));
}
