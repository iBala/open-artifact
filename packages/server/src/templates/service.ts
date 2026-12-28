/**
 * Templates: the built-in gallery plus the ones each person saves from their
 * own docs. A template is extended Markdown with {{field}} placeholders.
 *
 * Built-ins are files read once at start-up and are the same for everyone.
 * Personal templates are rows, visible only to the person who saved them.
 */

import { and, desc, eq } from 'drizzle-orm';
import type { Db } from '../db/index.js';
import { artifacts, templates, type TemplateRow } from '../db/schema.js';
import { newId } from '../ids.js';
import { nowIso } from '../time.js';
import { ApiError, notFound } from '../errors.js';
import type { ArtifactService, ArtifactDetail } from '../artifacts/service.js';
import type { AiService } from '../ai/service.js';
import type { EventActor } from '../events/bus.js';
import { renderMarkdown } from '../render/markdown.js';
import { toPlainMarkdown } from '../export/markdown.js';
import {
  TEMPLATE_CATEGORIES,
  FIELD_PATTERN,
  fillTemplate,
  fillPageText,
  isTemplateCategory,
  loadBuiltInTemplates,
  type BuiltInTemplate,
  type TemplateCategory,
  type TemplateField,
  type TemplatePage,
} from './catalog.js';

export interface TemplateSummary {
  id: string;
  title: string;
  category: TemplateCategory;
  description: string;
  icon: string | null;
  layout: 'page' | null;
  popular: number | null;
  /** The letterhead header and footer a page template draws, with its {{fields}}. */
  page: TemplatePage | null;
  /** 'builtin' for the gallery, 'personal' for one this person saved. */
  source: 'builtin' | 'personal';
  fields: TemplateField[];
  /** The top of the template filled with its examples, as safe HTML, for a thumbnail. */
  preview: string;
}

export interface TemplateDetail extends TemplateSummary {
  body: string;
}

const MAX_PERSONAL_TEMPLATES = 200;
const MAX_TITLE = 120;
const MAX_DESCRIPTION = 300;
const MAX_BRIEF = 2000;

export class TemplateService {
  private readonly db: Db;
  private readonly artifacts: ArtifactService;
  private readonly builtIns: BuiltInTemplate[];
  private readonly byId: Map<string, BuiltInTemplate>;
  private readonly ai: () => AiService | null;

  constructor(options: {
    db: Db;
    artifacts: ArtifactService;
    /** Looked up per call, so the AI can be set up or removed while running. */
    ai?: () => AiService | null;
    builtIns?: BuiltInTemplate[];
  }) {
    this.db = options.db;
    this.artifacts = options.artifacts;
    this.builtIns = options.builtIns ?? loadBuiltInTemplates();
    this.byId = new Map(this.builtIns.map((template) => [template.id, template]));
    this.ai = options.ai ?? (() => null);
  }

  categories() {
    return TEMPLATE_CATEGORIES.map((category) => ({
      ...category,
      count: this.builtIns.filter((template) => template.category === category.key).length,
    }));
  }

  /** Everything this person can start from: the gallery, then their own. */
  list(userId: string | null, workspaceId?: string | null): TemplateSummary[] {
    const builtIn = this.builtIns.map((template) => summaryOf(template, 'builtin'));
    if (!userId) return builtIn;
    // Personal templates belong to the workspace they were saved in.
    const personal = this.db
      .select()
      .from(templates)
      .where(and(eq(templates.kind, 'doc'), eq(templates.ownerId, userId), workspaceId ? eq(templates.workspaceId, workspaceId) : undefined))
      .orderBy(desc(templates.updatedAt))
      .all()
      .map((row) => summaryOf(fromRow(row), 'personal'));
    return [...builtIn, ...personal];
  }

  get(id: string, userId: string | null): TemplateDetail {
    const builtIn = this.byId.get(id);
    if (builtIn) return { ...summaryOf(builtIn, 'builtin'), body: builtIn.body };
    if (!userId) throw notFound('template');
    const row = this.db
      .select()
      .from(templates)
      .where(and(eq(templates.kind, 'doc'), eq(templates.id, id), eq(templates.ownerId, userId)))
      .get();
    if (!row) throw notFound('template');
    const template = fromRow(row);
    return { ...summaryOf(template, 'personal'), body: template.body };
  }

  /** The template's Markdown with these field values put in. */
  render(id: string, fields: Record<string, string> = {}, userId: string | null = null): string {
    const template = this.get(id, userId);
    return fillTemplate(template.body, template.fields, fields, today());
  }

  /** Makes a doc from a template, owned by this person. */
  use(
    userId: string,
    id: string,
    fields: Record<string, string>,
    options: { connectionId?: string | null; workspaceId?: string | null; actor?: EventActor } = {},
  ): ArtifactDetail {
    const template = this.get(id, userId);
    const content = fillTemplate(template.body, template.fields, fields, today());
    const created = this.artifacts.create({
      ownerId: userId,
      type: 'doc',
      content,
      connectionId: options.connectionId ?? null,
      ...(options.workspaceId ? { workspaceId: options.workspaceId } : {}),
      ...(options.actor ? { actor: options.actor } : {}),
    });
    // Letterheads and invoices print as pages, under a letterhead header filled
    // from the same fields; the icon shows above the title.
    const settings = template.layout || template.page ? JSON.stringify(pageSettingsOf(template, fields)) : null;
    if (settings || template.icon) {
      this.db
        .update(artifacts)
        .set({ pageSettings: settings, icon: template.icon })
        .where(eq(artifacts.id, created.id))
        .run();
    }
    return created;
  }

  /**
   * Saves a doc's current text as a personal template. Its {{placeholders}}
   * become the template's fields.
   */
  saveFromDoc(
    userId: string,
    artifactId: string,
    input: { title?: unknown; category?: unknown; description?: unknown },
  ): TemplateDetail {
    const count = this.db.select().from(templates).where(eq(templates.ownerId, userId)).all().length;
    if (count >= MAX_PERSONAL_TEMPLATES) {
      throw new ApiError(
        'validation_failed',
        `You have ${count} templates, which is all one person can keep. Delete one first.`,
      );
    }
    const doc = this.artifacts.get(artifactId);
    if (doc.type !== 'doc' && doc.type !== 'markdown') {
      throw new ApiError('unsupported_type', 'Only a doc or markdown artifact can be saved as a doc template.');
    }
    const title = cleanText(input.title, MAX_TITLE) ?? doc.title;
    const category = input.category === undefined ? 'business' : input.category;
    if (!isTemplateCategory(category)) {
      throw new ApiError(
        'validation_failed',
        `category must be one of ${TEMPLATE_CATEGORIES.map((c) => c.key).join(', ')}.`,
      );
    }
    const body = doc.content;
    const keys = [...new Set([...body.matchAll(FIELD_PATTERN)].map((match) => match[1]!))].filter(
      (key) => key !== 'today',
    );
    const fields: TemplateField[] = keys.map((key) => ({ key, label: humanise(key) }));

    const timestamp = nowIso();
    const row: TemplateRow = {
      id: newId('tpl'),
      ownerId: userId,
      category,
      title,
      description: cleanText(input.description, MAX_DESCRIPTION),
      body,
      kind: 'doc',
      fields: JSON.stringify(fields),
      createdAt: timestamp,
      updatedAt: timestamp,
      workspaceId: this.db.select({ id: artifacts.workspaceId }).from(artifacts).where(eq(artifacts.id, artifactId)).get()?.id ?? 'wsp_default',
    };
    this.db.insert(templates).values(row).run();
    return this.get(row.id, userId);
  }

  delete(userId: string, id: string): void {
    if (this.byId.has(id)) {
      throw new ApiError('validation_failed', 'Templates in the gallery cannot be deleted.');
    }
    const result = this.db
      .delete(templates)
      .where(and(eq(templates.kind, 'doc'), eq(templates.id, id), eq(templates.ownerId, userId)))
      .run();
    if (result.changes === 0) throw notFound('template');
  }

  /** Whether "Fill with AI" can be offered right now. */
  canFillWithAi(): boolean {
    return this.ai()?.isAvailable() ?? false;
  }

  /**
   * Asks the server's AI to fill a template's fields from a one-line brief.
   * Returns only declared fields, as plain strings; anything else it says is
   * dropped, so a confused answer cannot inject anything.
   */
  async fillFromBrief(
    userId: string,
    id: string,
    briefInput: unknown,
  ): Promise<{ fields: Record<string, string> }> {
    const ai = this.ai();
    if (!ai?.isAvailable()) {
      throw new ApiError('validation_failed', 'AI is not set up on this instance, so fill the fields in yourself.');
    }
    const brief = cleanText(briefInput, MAX_BRIEF);
    if (!brief) throw new ApiError('validation_failed', 'Say in a sentence what the doc is for.');
    const template = this.get(id, userId);
    if (template.fields.length === 0) return { fields: {} };

    const result = await ai.complete({
      userId,
      feature: 'template_fill',
      maxTokens: 1500,
      system:
        'You fill in the fields of a document template from a short brief. ' +
        'Answer with one JSON object and nothing else. Its keys are the field keys you were given; ' +
        'each value is a short plain-text string, with no Markdown. Leave out any field the brief ' +
        'gives you no basis for, rather than inventing names, numbers or addresses. ' +
        `Today is ${today()}.`,
      prompt: JSON.stringify({
        template: template.title,
        brief,
        fields: template.fields.map((field) => ({
          key: field.key,
          label: field.label,
          ...(field.example ? { example: field.example } : {}),
        })),
      }),
    });
    return { fields: pickFields(result.text, template.fields) };
  }

  /**
   * "Describe the doc you need": the AI picks the template that fits a brief
   * best, then fills its fields from the same brief. Nothing is made yet; the
   * person sees the filled template and decides.
   */
  async suggest(userId: string, briefInput: unknown): Promise<{ templateId: string; fields: Record<string, string> }> {
    const ai = this.ai();
    if (!ai?.isAvailable()) {
      throw new ApiError('validation_failed', 'AI is not set up on this instance. Pick a template instead.');
    }
    const brief = cleanText(briefInput, MAX_BRIEF);
    if (!brief) throw new ApiError('validation_failed', 'Say in a sentence what the doc is for.');
    const options = this.list(userId);
    const result = await ai.complete({
      userId,
      feature: 'template_fill',
      maxTokens: 100,
      system:
        'You choose the document template that best fits what someone needs. ' +
        'Answer with one JSON object, {"template": "<id>"}, using an id from the list, and nothing else.',
      prompt: JSON.stringify({
        brief,
        templates: options.map((option) => ({ id: option.id, title: option.title, description: option.description })),
      }),
    });
    const chosen = /"template"\s*:\s*"([^"]+)"/.exec(result.text)?.[1];
    const template = options.find((option) => option.id === chosen);
    if (!template) {
      throw new ApiError('validation_failed', 'No template fits that well. Pick one from the gallery, or start a blank doc.');
    }
    const { fields } = await this.fillFromBrief(userId, template.id, brief);
    return { templateId: template.id, fields };
  }
}

/** Reads the model's JSON answer, keeping only declared keys with string values. */
export function pickFields(text: string, fields: TemplateField[]): Record<string, string> {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.slice(start, end + 1));
  } catch {
    return {};
  }
  if (!parsed || typeof parsed !== 'object') return {};
  const out: Record<string, string> = {};
  for (const field of fields) {
    const value = (parsed as Record<string, unknown>)[field.key];
    if (typeof value === 'string' && value.trim()) out[field.key] = value.trim().slice(0, 500);
    else if (typeof value === 'number') out[field.key] = String(value);
  }
  return out;
}

const previews = new Map<string, string>();

/** A thumbnail's worth of the template: its first blocks, filled with the examples. */
function previewOf(template: BuiltInTemplate, source: 'builtin' | 'personal'): string {
  const key = `${source}:${template.id}`;
  const cached = source === 'builtin' ? previews.get(key) : undefined;
  if (cached !== undefined) return cached;
  const filled = fillTemplate(
    template.body,
    template.fields,
    Object.fromEntries(template.fields.map((field) => [field.key, field.example ?? ''])),
    today(),
  );
  const blocks: string[] = [];
  let length = 0;
  for (const block of toPlainMarkdown(filled).split(/\n{2,}/)) {
    if (length > 900 || blocks.length >= 10) break;
    blocks.push(block);
    length += block.length;
  }
  const html = renderMarkdown(blocks.join('\n\n')).replace(/ data-src-(?:start|end)="\d+"/g, '');
  if (source === 'builtin') previews.set(key, html);
  return html;
}

function summaryOf(template: BuiltInTemplate, source: 'builtin' | 'personal'): TemplateSummary {
  return {
    preview: previewOf(template, source),
    id: template.id,
    title: template.title,
    category: template.category,
    description: template.description,
    icon: template.icon,
    layout: template.layout,
    popular: template.popular,
    source,
    fields: template.fields,
    page: template.page,
  };
}

function fromRow(row: TemplateRow): BuiltInTemplate {
  let fields: TemplateField[] = [];
  try {
    fields = JSON.parse(row.fields) as TemplateField[];
  } catch {
    fields = [];
  }
  return {
    id: row.id,
    title: row.title,
    category: isTemplateCategory(row.category) ? row.category : 'business',
    description: row.description ?? '',
    icon: null,
    layout: null,
    popular: null,
    fields,
    body: row.body,
    page: null,
  };
}

/** The page settings a template starts a doc with: layout, header and footer. */
export function pageSettingsOf(template: BuiltInTemplate, fields: Record<string, string>, when: string = today()): Record<string, unknown> {
  const settings: Record<string, unknown> = { layout: template.layout ?? 'doc' };
  const header = template.page?.header;
  if (header) {
    settings.header = {
      style: header.style,
      logo: null,
      name: fillPageText(header.name, fields, when),
      tagline: fillPageText(header.tagline, fields, when),
      details: fillPageText(header.details, fields, when),
      color: '#3141F5',
    };
  }
  if (template.page?.footer) {
    settings.footer = { text: fillPageText(template.page.footer, fields, when), pageNumbers: true };
  }
  return settings;
}

function cleanText(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.replace(/\s+/g, ' ').trim();
  return trimmed ? trimmed.slice(0, max) : null;
}

function humanise(key: string): string {
  const words = key.replace(/_/g, ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** Today's date as people write it on a letter: 17 December 2026. */
export function today(now: Date = new Date()): string {
  return now.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
}
