import { describe, it, expect } from 'vitest';
import { EditorState } from '@tiptap/pm/state';
import { Fragment, Slice } from '@tiptap/pm/model';
import { BlockId, docNodeFromJSON, getDocSchema, sanitizeDoc, sanitizePastedSlice } from '../src/index.js';

describe('Docs paste sanitization & BlockId preservation', () => {
  const schema = getDocSchema();

  it('strips copied blockIds, drops unsafe images, and strips unsafe links while keeping text', () => {
    const pastedDoc = docNodeFromJSON({
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          attrs: { blockId: 'b_copied1234' },
          content: [
            { type: 'text', text: 'Safe ' },
            {
              type: 'text',
              text: 'bad link',
              marks: [{ type: 'link', attrs: { href: 'javascript:alert(1)' } }],
            },
            { type: 'text', text: ' and ' },
            {
              type: 'text',
              text: 'good link',
              marks: [{ type: 'link', attrs: { href: 'https://open-artifact.com' } }],
            },
          ],
        },
        {
          type: 'image',
          attrs: { blockId: 'b_img1234567', src: 'data:image/png;base64,AAAA' },
        },
        {
          type: 'image',
          attrs: { blockId: 'b_img2345678', src: 'https://example.com/ok.png' },
        },
      ],
    });

    const cleaned = sanitizePastedSlice(new Slice(pastedDoc.content, 0, 0), schema);
    const asDoc = schema.topNodeType.create(null, cleaned.content);
    const json = asDoc.toJSON();

    // Unsafe data: image was dropped; safe https image & paragraph survived
    expect(json.content).toHaveLength(2);
    expect(json.content[0].attrs.blockId).toBeNull();
    expect(json.content[1].type).toBe('image');
    expect(json.content[1].attrs.blockId).toBeNull();
    expect(json.content[1].attrs.src).toBe('https://example.com/ok.png');

    // Text of unsafe link survived (merged with adjacent plain text) without the mark; safe link mark survived
    const textNodes = json.content[0].content;
    const mergedPlain = textNodes.find((n: { text?: string }) => n.text?.includes('bad link'));
    expect(mergedPlain?.text).toBe('Safe bad link and ');
    expect(mergedPlain?.marks).toBeUndefined();
    const goodText = textNodes.find((n: { text?: string }) => n.text === 'good link');
    expect(goodText.marks?.[0]?.attrs?.href).toBe('https://open-artifact.com');

    // Server-side sanitizeDoc sees 0 dropped items (no remote server:sanitize rewrite!)
    const { report } = sanitizeDoc(json);
    expect(report).toEqual({ droppedLinks: 0, droppedImages: 0, droppedBlocks: 0 });
  });

  it('preserves an existing blockId when a duplicate-ID block is inserted above it', () => {
    const plugins = BlockId.config.addProseMirrorPlugins!.call({
      name: BlockId.name,
      options: {},
      storage: {},
      editor: {} as never,
      type: null,
      parent: null,
    });

    const initialDoc = docNodeFromJSON({
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          attrs: { blockId: 'orig1234' },
          content: [{ type: 'text', text: 'Original paragraph' }],
        },
      ],
    });

    let state = EditorState.create({ doc: initialDoc, schema, plugins });

    // Insert a paragraph carrying the SAME blockId above the original paragraph
    const duplicate = schema.nodes.paragraph!.create(
      { blockId: 'orig1234' },
      Fragment.from(schema.text('Inserted above')),
    );
    state = state.apply(state.tr.insert(0, duplicate));

    const firstId = state.doc.child(0).attrs.blockId as string;
    const secondId = state.doc.child(1).attrs.blockId as string;

    // The untouched original paragraph keeps its original blockId!
    expect(secondId).toBe('orig1234');
    // The newly inserted paragraph gets a fresh distinct blockId
    expect(firstId).toBeTruthy();
    expect(firstId).not.toBe('orig1234');
  });
});
