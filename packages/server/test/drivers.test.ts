import { describe, it, expect } from 'vitest';
import * as Y from 'yjs';
import { blockIdsOf, docToYDoc, yDocToDoc } from '@open-artifact/doc';
import { z } from 'zod';
import { driverFor, findDriver, isLive, registerDriver, registeredTypes } from '../src/types/registry.js';
import type { ArtifactTypeDriver } from '../src/types/driver.js';
import { DOCUMENT_STORED, fromStored, parseStored, toStored } from '../src/comments/anchor-model.js';
import { describeIssues, jsonSchemaOf, parseInput } from '../src/schema/zod.js';
import { DASHBOARD_INPUTS_DOCUMENTED } from '../src/dashboards/inputs.js';
import { DECK_INPUTS_DOCUMENTED } from '../src/decks/inputs.js';
import { MCP_INPUTS } from '../src/mcp/inputs.js';
import { listMcpTools } from '../src/mcp/tools.js';
import { ApiError } from '../src/errors.js';

/**
 * F1, F3 and F6 in isolation: the type registry, Zod as the one schema
 * source, and the generic comment anchor.
 */

describe('the type registry', () => {
  it('knows the three built-in types, and what each one is', () => {
    expect(registeredTypes()).toEqual(expect.arrayContaining(['html', 'markdown', 'doc']));
    expect(driverFor('doc')).toMatchObject({ live: true, contentFormat: 'markdown', pages: true, aiComments: true, allowsEmptyContent: true });
    expect(driverFor('deck')).toMatchObject({ live: true, aiComments: true });
    expect(driverFor('markdown')).toMatchObject({ live: false, contentFormat: 'markdown', pages: false });
    expect(driverFor('html')).toMatchObject({ live: false, contentFormat: 'html', exports: [] });
    expect(isLive('doc')).toBe(true);
    expect(isLive('html')).toBe(false);
    expect(findDriver('spreadsheet')).toBeNull();
    expect(() => driverFor('spreadsheet')).toThrow(ApiError);
  });

  it('lets a later type register itself', () => {
    const fake: ArtifactTypeDriver = {
      type: 'fake-type-for-test',
      live: false,
      contentFormat: 'html',
      noun: 'thing',
      allowsEmptyContent: false,
      fallbackTitle: null,
      pages: false,
      aiComments: false,
      exports: [],
      anchors: { kinds: ['document', 'widget'], relocate: () => ({ found: true, drifted: false }) },
    };
    registerDriver(fake);
    expect(driverFor('fake-type-for-test').noun).toBe('thing');
  });

  it('gives docs only the ops, the live seam and the guide', () => {
    const doc = driverFor('doc');
    expect(doc.ops?.maxBatch).toBeGreaterThan(0);
    expect(doc.guide?.()).toContain('block');
    expect(driverFor('html').ops).toBeUndefined();
    expect(driverFor('markdown').liveDoc).toBeUndefined();
  });

  it('seeds, settles and replaces a doc through its live driver', () => {
    const live = driverFor('doc').liveDoc!;
    const document = live.seed('# Title\n\nFirst paragraph.');
    const settled = live.settle(document);
    expect(settled.snapshot).toContain('First paragraph.');
    expect(settled.dropped).toBeNull();
    expect([...settled.anchorTargets]).toEqual(blockIdsOf(yDocToDoc(document)));
    live.replace(document, '# Title\n\nChanged.');
    expect(live.snapshot(document)).toContain('Changed.');
    expect(live.revision(document)).toMatch(/\S+/);
  });

  it('drops unsafe content a client wrote straight into the state, and says so', () => {
    const live = driverFor('doc').liveDoc!;
    const document = docToYDoc({
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          attrs: { blockId: 'aaaa1111' },
          content: [{ type: 'text', text: 'bad', marks: [{ type: 'link', attrs: { href: 'javascript:alert(1)' } }] }],
        },
      ],
    });
    const settled = live.settle(document);
    expect(settled.dropped).toMatchObject({ droppedLinks: 1 });
    expect(settled.snapshot).not.toContain('javascript:');
  });

  it("guards a commenter's live update through the doc driver", () => {
    const live = driverFor('doc').liveDoc!;
    const before = live.seed('# Title\n\nWords.');
    const after = new Y.Doc();
    Y.applyUpdate(after, Y.encodeStateAsUpdate(before));
    live.replace(after, '# Title\n\nOther words.');
    const update = Y.encodeStateAsUpdate(after, Y.encodeStateVector(before));
    expect(live.guard(before, update, { id: 'usr_1', name: 'Reader' })).toMatch(/suggest/i);
  });

  it('applies doc ops and reports refusals in the driver shape', () => {
    const doc = driverFor('doc');
    const document = doc.liveDoc!.seed('# Title\n\nWords.');
    const [, words] = blockIdsOf(yDocToDoc(document));
    const author = { id: 'u', kind: 'user' as const, name: 'U' };
    const ok = doc.ops!.apply(document, [{ op: 'delete', id: words }], { mode: 'direct', author });
    expect(ok).toMatchObject({ ok: true, applied: 1, created: [], errors: [] });
    expect(ok.summary).toContain('Applied 1');
    const bad = doc.ops!.apply(document, [{ op: 'delete', id: 'zzzz9999' }], { mode: 'direct', author });
    expect(bad.ok).toBe(false);
    expect(bad.errors[0]).toMatchObject({ index: 0, rule: expect.any(String) });
    expect(doc.ops!.validate([{ op: 'nope' }, { op: 'delete', id: 'aaaa1111' }])).toEqual([
      expect.objectContaining({ index: 0, rule: 'invalid_op' }),
    ]);
  });
});

describe('comment anchors any type can use', () => {
  it('round-trips every anchor the API knows through {kind, target, data}', () => {
    const anchors = [
      { kind: 'document' as const },
      { kind: 'text' as const, headingId: 'goals', snippet: 'four weeks', occurrence: 2 },
      { kind: 'text' as const, headingId: null, snippet: 'before any heading', occurrence: 0 },
      { kind: 'element' as const, elementId: null, path: '0/1', tag: 'p', text: 'Words', snippet: 'Wor' },
      { kind: 'block' as const, blockId: 'k3f9x2ab', from: null, to: null, snippet: 'Whole block' },
      { kind: 'widget' as const, widgetId: 'w:k3', snippet: 'Revenue' },
      { kind: 'datum' as const, widgetId: 'w:k3', key: '2026-03', snippet: 'March' },
      { kind: 'slide' as const, slideId: 's:cover', elementId: null, snippet: 'Cover' },
      { kind: 'slide' as const, slideId: 's:cover', elementId: 'e:title1', snippet: 'Plan' },
    ];
    for (const anchor of anchors) expect(fromStored(toStored(anchor))).toEqual(anchor);
    expect(toStored(anchors[1]!)).toEqual({ kind: 'heading', target: 'goals', data: { snippet: 'four weeks', occurrence: 2 } });
  });

  it('reads anything odd as a document anchor, never as an error', () => {
    expect(parseStored('nonsense', 'x', '{}')).toEqual(DOCUMENT_STORED);
    expect(parseStored('block', 'k3', 'not json')).toEqual({ kind: 'block', target: 'k3', data: {} });
  });

  it('lets each type say which kinds it takes, and re-find them', () => {
    expect(driverFor('markdown').anchors.kinds).toContain('heading');
    expect(driverFor('html').anchors.kinds).toContain('element');
    expect(driverFor('doc').anchors.kinds).toContain('block');
    const passage = toStored({ kind: 'text', headingId: null, snippet: 'ship in four weeks', occurrence: 0 });
    expect(driverFor('markdown').anchors.relocate(passage, 'We ship in four weeks.').found).toBe(true);
    expect(driverFor('markdown').anchors.relocate(passage, 'Something else entirely.').found).toBe(false);
  });
});

describe('Zod as the one schema source', () => {
  it('generates every MCP inputSchema from its Zod input', () => {
    for (const tool of listMcpTools()) {
      const input =
        MCP_INPUTS[tool.name as keyof typeof MCP_INPUTS] ??
        DASHBOARD_INPUTS_DOCUMENTED[tool.name as keyof typeof DASHBOARD_INPUTS_DOCUMENTED] ??
        DECK_INPUTS_DOCUMENTED[tool.name as keyof typeof DECK_INPUTS_DOCUMENTED];
      expect(input, tool.name).toBeDefined();
      expect(tool.inputSchema).toEqual(jsonSchemaOf(input));
      expect(tool.inputSchema.type).toBe('object');
      expect(tool.inputSchema).not.toHaveProperty('$schema');
    }
  });

  it("spells out each doc op's shape in edit_doc's schema", () => {
    const editDoc = listMcpTools().find((tool) => tool.name === 'edit_doc')!;
    const ops = (editDoc.inputSchema.properties as Record<string, { items: { oneOf: unknown[] } }>).ops;
    expect(ops.items.oneOf).toHaveLength(6);
  });

  it('refuses bad input with a sentence naming the field', () => {
    const schema = z.object({ name: z.string(), count: z.number().int() });
    expect(parseInput(schema, { name: 'x', count: 2 })).toEqual({ name: 'x', count: 2 });
    try {
      parseInput(schema, { count: 'two' });
      throw new Error('should have refused');
    } catch (error) {
      expect(error).toBeInstanceOf(ApiError);
      expect((error as ApiError).message).toContain('name is required.');
      expect((error as ApiError).message).toContain('count:');
    }
    const parsed = schema.safeParse({});
    expect(parsed.success || describeIssues(parsed.error, 'The input', {})).toContain('name is required');
  });
});
