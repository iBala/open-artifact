import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { parseMarkdown, plainText, docToMarkdown } from '@open-artifact/doc';
import {
  loadBuiltInTemplates,
  parseTemplateFile,
  fillTemplate,
  TEMPLATE_CATEGORIES,
  TemplateFormatError,
} from '../src/templates/catalog.js';
import { pickFields } from '../src/templates/service.js';
import type { ModelClientFactory, ModelRequest } from '../src/ai/model.js';
import { createTestServer, signIn, jsonBody, type TestServer, type SignedInUser } from './helpers/server.js';

const builtIns = loadBuiltInTemplates();

/** Words in a Markdown source, ignoring syntax, list numbers and code-fence languages. */
function wordsOf(markdown: string): Set<string> {
  const text = markdown
    .replace(/^```.*$/gm, '')
    .replace(/^\s*(\d+[.)]|[-*+])\s+(\[[ x]\]\s+)?/gm, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[#>*_`|~\\-]/g, ' ');
  return new Set(text.toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}'’.,£$€%/&@:]*/gu) ?? []);
}

function normalise(word: string): string {
  return word.replace(/[.,:]+$/, '');
}

describe('built-in templates', () => {
  it('has plenty, across every category', () => {
    expect(builtIns.length).toBeGreaterThanOrEqual(60);
    for (const category of TEMPLATE_CATEGORIES) {
      expect(builtIns.filter((t) => t.category === category.key).length, category.key).toBeGreaterThanOrEqual(5);
    }
    expect(new Set(builtIns.map((t) => t.id)).size).toBe(builtIns.length);
  });

  it('includes the letterheads, invoices and PRD people ask for', () => {
    const ids = builtIns.map((t) => t.id);
    for (const id of ['letterhead-classic', 'letterhead-modern', 'letterhead-minimal', 'invoice', 'quote', 'receipt', 'purchase-order', 'prd']) {
      expect(ids).toContain(id);
    }
    expect(builtIns.find((t) => t.id === 'invoice')!.layout).toBe('page');
  });

  it.each(builtIns.map((t) => [t.id, t] as const))('%s parses into a doc without dropping anything', (_id, template) => {
    const filled = fillTemplate(
      template.body,
      template.fields,
      Object.fromEntries(template.fields.map((f) => [f.key, f.example ?? f.label])),
      '17 December 2026',
    );
    expect(filled).not.toMatch(/\{\{/);
    const { doc, droppedLinks, droppedImages } = parseMarkdown(filled);
    expect(droppedLinks).toBe(0);
    expect(droppedImages).toBe(0);
    const text = plainText(doc).toLowerCase();
    const missing = [...wordsOf(filled)].map(normalise).filter((word) => word && !text.includes(word));
    expect(missing).toEqual([]);
    // Writing the doc back gives Markdown that parses to the same doc.
    const again = docToMarkdown(doc);
    expect(docToMarkdown(parseMarkdown(again).doc)).toBe(again);
  });
});

describe('template files', () => {
  it('reads front matter, fields and body', () => {
    const template = parseTemplateFile(
      'thing',
      '---\ntitle: Thing\ncategory: business\ndescription: A thing\nicon: 🧪\nlayout: page\npopular: 3\nfields:\n  - client: Client name | Acme\n---\n# For {{client}}\n',
    );
    expect(template).toMatchObject({
      id: 'thing',
      title: 'Thing',
      category: 'business',
      layout: 'page',
      popular: 3,
      fields: [{ key: 'client', label: 'Client name', example: 'Acme' }],
    });
    expect(template.body).toBe('# For {{client}}\n');
  });

  it('refuses a placeholder that is not a declared field', () => {
    expect(() =>
      parseTemplateFile('x', '---\ntitle: X\ncategory: business\nfields:\n---\n# {{mystery}}\n'),
    ).toThrow(TemplateFormatError);
  });

  it('refuses an unknown category', () => {
    expect(() => parseTemplateFile('x', '---\ntitle: X\ncategory: snacks\n---\n# X\n')).toThrow(TemplateFormatError);
  });
});

describe('filling a template', () => {
  const fields = [{ key: 'client', label: 'Client' }, { key: 'total', label: 'Total' }];

  it('puts in values, today and [Label] for blanks', () => {
    expect(fillTemplate('{{client}} owes {{total}} on {{today}}', fields, { client: 'Acme' }, '1 May 2027')).toBe(
      'Acme owes [Total] on 1 May 2027',
    );
  });

  it('keeps values as text, never as Markdown structure', () => {
    const filled = fillTemplate('Bill to {{client}}', fields, { client: '**bold** [x](javascript:alert(1))\n# heading' }, 'today');
    const { doc } = parseMarkdown(filled);
    expect(doc.content).toHaveLength(1);
    expect(doc.content![0]!.type).toBe('paragraph');
    expect(JSON.stringify(doc)).not.toContain('"link"');
    expect(JSON.stringify(doc)).not.toContain('"bold"');
  });

  it('takes only declared keys from an AI answer', () => {
    expect(pickFields('Sure! {"client":"Acme","evil":"x","total":"£5"} hope that helps', fields)).toEqual({
      client: 'Acme',
      total: '£5',
    });
    expect(pickFields('no json here', fields)).toEqual({});
  });
});

describe('template routes', () => {
  let server: TestServer;
  let owner: SignedInUser;
  let other: SignedInUser;
  let calls: ModelRequest[];
  const fakeModel: ModelClientFactory = () => ({
    async complete(request) {
      calls.push(request);
      if (request.system.includes('choose')) return { text: '{"template": "invoice"}', inputTokens: 10, outputTokens: 5 };
      return { text: '{"client":"Harbour & Co.","invoice_number":"INV-9"}', inputTokens: 10, outputTokens: 10 };
    },
  });

  beforeEach(async () => {
    calls = [];
    server = createTestServer(
      { SIGNUP_MODE: 'open', ANTHROPIC_API_KEY: 'sk-ant-test-key-0000000000000000' },
      { aiClient: fakeModel },
    );
    owner = await signIn(server, 'owner@example.com');
    other = await signIn(server, 'other@example.com');
  });

  afterEach(() => server.close());

  it('lists the gallery to anyone', async () => {
    const response = await server.request('/api/templates');
    expect(response.status).toBe(200);
    const body = (await response.json()) as { templates: { id: string; source: string }[]; categories: unknown[]; aiFill: boolean };
    expect(body.templates.length).toBeGreaterThanOrEqual(60);
    expect(body.categories).toHaveLength(TEMPLATE_CATEGORIES.length);
    expect(body.aiFill).toBe(true);
  });

  it('renders a preview with fields filled in', async () => {
    const response = await server.request('/api/templates/invoice/render', jsonBody({ fields: { client: 'Acme <b>Ltd</b>' } }));
    const body = (await response.json()) as { markdown: string; html: string };
    expect(body.markdown).toContain('Acme \\<b\\>Ltd\\</b\\>');
    expect(body.html).not.toContain('<b>Ltd</b>');
  });

  it('makes a doc from a template, filed into a folder', async () => {
    const folder = (await (await owner.as('/api/folders', jsonBody({ name: 'Finance' }))).json()) as { id: string };
    const response = await owner.as('/api/templates/invoice/use', jsonBody({ fields: { client: 'Acme Ltd' }, folderId: folder.id }));
    expect(response.status).toBe(201);
    const doc = (await response.json()) as { id: string; type: string; content: string; url: string };
    expect(doc.type).toBe('doc');
    expect(doc.content).toContain('Acme Ltd');
    expect(doc.url).toMatch(/\/a\//);
    const listing = (await (await owner.as('/api/folders')).json()) as { items: { artifactId: string; folderId: string }[] };
    expect(listing.items).toContainEqual(expect.objectContaining({ artifactId: doc.id, folderId: folder.id }));
  });

  it('needs a person to make a doc', async () => {
    expect((await server.request('/api/templates/invoice/use', jsonBody({}))).status).toBe(401);
  });

  it('fills fields from a brief with the AI, keeping only real fields', async () => {
    const response = await owner.as('/api/templates/invoice/fill', jsonBody({ brief: 'Invoice Harbour for the pilot' }));
    expect(response.status).toBe(200);
    const body = (await response.json()) as { fields: Record<string, string> };
    expect(body.fields.client).toBe('Harbour & Co.');
    expect(calls).toHaveLength(1);
    expect(calls[0]!.prompt).toContain('Invoice Harbour for the pilot');
  });

  it('picks and fills a template from a description', async () => {
    const response = await owner.as('/api/templates/suggest', jsonBody({ brief: 'Bill Harbour & Co. for the pilot' }));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ templateId: 'invoice', fields: { client: 'Harbour & Co.', invoice_number: 'INV-9' } });
  });

  it('gives every template a safe thumbnail', async () => {
    const body = (await (await server.request('/api/templates')).json()) as { templates: { id: string; preview: string }[] };
    const invoice = body.templates.find((t) => t.id === 'invoice')!;
    expect(invoice.preview).toContain('<h1');
    expect(invoice.preview).not.toContain('{{');
  });

  it('keeps personal templates to their owner', async () => {
    const doc = await owner.publish({ type: 'doc', content: '# Weekly report for {{team}}\n\nWins this week.' });
    const saved = await owner.as(`/api/artifacts/${doc.id}/template`, jsonBody({ title: 'Weekly report', category: 'meetings' }));
    expect(saved.status).toBe(201);
    const template = (await saved.json()) as { id: string; fields: { key: string }[]; source: string };
    expect(template.source).toBe('personal');
    expect(template.fields.map((f) => f.key)).toEqual(['team']);

    const mine = (await (await owner.as('/api/templates')).json()) as { templates: { id: string }[] };
    expect(mine.templates.map((t) => t.id)).toContain(template.id);
    const theirs = (await (await other.as('/api/templates')).json()) as { templates: { id: string }[] };
    expect(theirs.templates.map((t) => t.id)).not.toContain(template.id);

    expect((await other.as(`/api/templates/${template.id}`)).status).toBe(404);
    expect((await other.as(`/api/templates/${template.id}/use`, jsonBody({}))).status).toBe(404);
    expect((await other.as(`/api/templates/${template.id}`, { method: 'DELETE' })).status).toBe(404);

    const used = (await (await owner.as(`/api/templates/${template.id}/use`, jsonBody({ fields: { team: 'Platform' } }))).json()) as {
      content: string;
    };
    expect(used.content).toContain('Weekly report for Platform');

    expect((await owner.as(`/api/templates/${template.id}`, { method: 'DELETE' })).status).toBe(204);
    expect((await owner.as(`/api/templates/${template.id}`)).status).toBe(404);
  });

  it('will not save a doc you cannot open, or delete a built-in', async () => {
    const doc = await owner.publish({ type: 'doc', content: '# Private' });
    expect((await other.as(`/api/artifacts/${doc.id}/template`, jsonBody({ title: 'Stolen' }))).status).toBe(404);
    expect((await owner.as('/api/templates/invoice', { method: 'DELETE' })).status).toBe(400);
  });
});
