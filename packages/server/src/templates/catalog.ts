/**
 * The built-in templates, read once from packages/server/templates.
 *
 * Each is a Markdown file with a small front matter block:
 *
 *   ---
 *   title: Invoice
 *   category: finance
 *   description: Line items, tax and payment terms
 *   icon: 🧾
 *   layout: page
 *   popular: 2
 *   fields:
 *     - company: Company name | Northwind Labs Ltd
 *     - client: Client
 *   ---
 *
 * A field line is `key: Label` with an optional `| example`. The body is
 * extended Markdown in which {{key}} marks where a field goes. {{today}} is
 * always available and needs no declaring.
 */

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const TEMPLATE_CATEGORIES = [
  { key: 'letters', label: 'Business letters' },
  { key: 'finance', label: 'Finance' },
  { key: 'product', label: 'Product' },
  { key: 'engineering', label: 'Engineering' },
  { key: 'business', label: 'Business' },
  { key: 'meetings', label: 'Meetings' },
  { key: 'marketing', label: 'Marketing' },
  { key: 'hr-legal', label: 'HR & legal' },
  { key: 'personal', label: 'Personal & education' },
] as const;

export type TemplateCategory = (typeof TEMPLATE_CATEGORIES)[number]['key'];

export function isTemplateCategory(value: unknown): value is TemplateCategory {
  return TEMPLATE_CATEGORIES.some((category) => category.key === value);
}

export interface TemplateField {
  key: string;
  label: string;
  /** Shown as the input's placeholder, and used when a field is left empty. */
  example?: string;
}

export interface BuiltInTemplate {
  id: string;
  title: string;
  category: TemplateCategory;
  description: string;
  icon: string | null;
  /** 'page' for letterheads and invoices: a printed-page layout. */
  layout: 'page' | null;
  /** Lower comes first in "Popular". Null: not featured. */
  popular: number | null;
  fields: TemplateField[];
  body: string;
  /** A letterhead header and footer, filled from the fields like the body. */
  page: TemplatePage | null;
}

/**
 * A page template's header and footer, with {{placeholders}}. In the front
 * matter: header_style, header_name, header_tagline, header_details (lines
 * separated by \n) and footer.
 */
export interface TemplatePage {
  header: { style: 'classic' | 'modern' | 'minimal'; name: string; tagline: string; details: string } | null;
  footer: string | null;
}

export const FIELD_PATTERN = /\{\{\s*([a-z][a-z0-9_]*)\s*\}\}/g;
const FIELD_KEY = /^[a-z][a-z0-9_]*$/;

const DEFAULT_ROOT = resolve(fileURLToPath(new URL('../../templates', import.meta.url)));

export class TemplateFormatError extends Error {}

/** Splits a template file into its settings and its body. */
export function parseTemplateFile(id: string, source: string): BuiltInTemplate {
  const text = source.replace(/\r\n?/g, '\n');
  const match = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(text);
  if (!match) throw new TemplateFormatError(`${id}: missing front matter`);
  const [, head = '', body = ''] = match;

  const settings: Record<string, string> = {};
  const fields: TemplateField[] = [];
  let inFields = false;
  for (const raw of head.split('\n')) {
    if (!raw.trim()) continue;
    const fieldLine = /^\s+-\s*([a-z][a-z0-9_]*)\s*:\s*(.+)$/.exec(raw);
    if (inFields && fieldLine) {
      const [label = '', example] = fieldLine[2]!.split('|').map((part) => part.trim());
      fields.push({ key: fieldLine[1]!, label, ...(example ? { example } : {}) });
      continue;
    }
    const setting = /^([a-z_]+)\s*:\s*(.*)$/.exec(raw);
    if (!setting) throw new TemplateFormatError(`${id}: cannot read "${raw}"`);
    inFields = setting[1] === 'fields';
    if (!inFields) settings[setting[1]!] = setting[2]!.trim();
  }

  const category = settings.category;
  if (!isTemplateCategory(category)) throw new TemplateFormatError(`${id}: unknown category "${category}"`);
  if (!settings.title) throw new TemplateFormatError(`${id}: no title`);

  // Every placeholder in the body must be declared, so the form asks for it.
  const declared = new Set(fields.map((field) => field.key).concat('today'));
  const page = pageOf(id, settings);
  const pageText = page ? [page.header?.name, page.header?.tagline, page.header?.details, page.footer].join(' ') : '';
  for (const [, key] of `${body} ${pageText}`.matchAll(FIELD_PATTERN)) {
    if (!declared.has(key!)) throw new TemplateFormatError(`${id}: {{${key}}} is used but not declared`);
  }

  return {
    id,
    title: settings.title,
    category,
    description: settings.description ?? '',
    icon: settings.icon || null,
    layout: settings.layout === 'page' ? 'page' : null,
    popular: settings.popular ? Number(settings.popular) : null,
    fields,
    body: body.replace(/^\n+/, ''),
    page,
  };
}

function pageOf(id: string, settings: Record<string, string>): TemplatePage | null {
  const given = settings.header_style;
  if (given !== undefined && given !== 'classic' && given !== 'modern' && given !== 'minimal') {
    throw new TemplateFormatError(`${id}: header_style must be classic, modern or minimal`);
  }
  const style: 'classic' | 'modern' | 'minimal' = given ?? 'modern';
  const header = settings.header_name
    ? {
        style,
        name: settings.header_name,
        tagline: settings.header_tagline ?? '',
        details: (settings.header_details ?? '').replace(/\\n/g, '\n'),
      }
    : null;
  const footer = settings.footer || null;
  return header || footer ? { header, footer } : null;
}

/**
 * A header or footer line with its fields put in. Plain text, not Markdown: a
 * blank field leaves nothing, rather than a [Label], and a line that comes out
 * empty is dropped along with the separators around it.
 */
export function fillPageText(text: string, values: Record<string, string>, today: string): string {
  const valueOf = (key: string) => (key === 'today' ? today : (values[key]?.replace(/\s+/g, ' ').trim() ?? ''));
  return text
    .split('\n')
    .map((line) =>
      line
        .split(' · ')
        .filter((part) => {
          // "VAT {{vat_number}}" with no number says nothing: a part whose
          // fields are all blank goes, words around them included.
          const keys = [...part.matchAll(FIELD_PATTERN)].map((match) => match[1]!);
          return keys.length === 0 || keys.some((key) => valueOf(key));
        })
        .map((part) => part.replace(FIELD_PATTERN, (_whole, key: string) => valueOf(key)).trim())
        .filter(Boolean)
        .join(' · '),
    )
    .filter(Boolean)
    .join('\n');
}

/** Reads every template under the root: <root>/<category>/<slug>.md. */
export function loadBuiltInTemplates(root: string = DEFAULT_ROOT): BuiltInTemplate[] {
  const found: BuiltInTemplate[] = [];
  for (const category of readdirSync(root)) {
    const dir = join(root, category);
    if (!statSync(dir).isDirectory()) continue;
    for (const file of readdirSync(dir).sort()) {
      if (!file.endsWith('.md')) continue;
      const id = basename(file, '.md');
      const template = parseTemplateFile(id, readFileSync(join(dir, file), 'utf8'));
      if (template.category !== category) {
        throw new TemplateFormatError(`${id}: sits in ${category}/ but says category ${template.category}`);
      }
      found.push(template);
    }
  }
  const ids = new Set<string>();
  for (const template of found) {
    if (ids.has(template.id)) throw new TemplateFormatError(`two templates are called ${template.id}`);
    ids.add(template.id);
  }
  return found;
}

/**
 * Puts field values into a body. A field left empty becomes its label in
 * brackets, so the gap is visible in the doc rather than silently blank.
 */
export function fillTemplate(
  body: string,
  fields: TemplateField[],
  values: Record<string, string>,
  today: string,
): string {
  const byKey = new Map(fields.map((field) => [field.key, field]));
  return body.replace(FIELD_PATTERN, (_whole, key: string) => {
    const given = values[key]?.trim();
    if (given) return escapeInline(given);
    if (key === 'today') return today;
    return `[${byKey.get(key)?.label ?? key}]`;
  });
}

/**
 * A value goes into running Markdown text, so characters that would start
 * formatting or break a table cell are escaped. Line breaks become spaces: a
 * field is one line.
 */
function escapeInline(value: string): string {
  return value
    .replace(/\s*\n\s*/g, ' ')
    .replace(/([\\`*_[\]|<>#])/g, '\\$1')
    .slice(0, 2000);
}

export function isFieldKey(value: string): boolean {
  return FIELD_KEY.test(value);
}
