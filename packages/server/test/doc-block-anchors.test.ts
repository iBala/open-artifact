import { describe, expect, it } from 'vitest';
import { blockTextMap } from '../src/comments/doc-blocks.js';

const text = (words: string, marks?: Array<{ type: string }>) => ({ type: 'text', text: words, ...(marks ? { marks } : {}) });
const item = (words: string) => ({ type: 'listItem', content: [{ type: 'paragraph', content: [text(words)] }] });

describe('what a comment on part of a block is counted in', () => {
  it('counts words the way the editor does, without the breaks between items', () => {
    const list = blockTextMap({
      type: 'doc',
      content: [{ type: 'bulletList', attrs: { blockId: 'b1' }, content: [item('First'), item('Second'), item('Third')] }],
    }).get('b1')!;

    expect(list.text).toBe('First\nSecond\nThird');
    expect(list.counted.slice(5, 11)).toBe('Second');
  });

  it('leaves out words that are only suggested', () => {
    const block = blockTextMap({
      type: 'doc',
      content: [{ type: 'paragraph', attrs: { blockId: 'b1' }, content: [text('new ', [{ type: 'suggestInsert' }]), text('old')] }],
    }).get('b1')!;

    expect(block.counted).toBe('old');
  });

  it('names a block that has no words', () => {
    const blocks = blockTextMap({
      type: 'doc',
      content: [
        { type: 'image', attrs: { blockId: 'b1', alt: 'Orders by month' } },
        { type: 'image', attrs: { blockId: 'b2', alt: '' } },
        { type: 'horizontalRule', attrs: { blockId: 'b3' } },
      ],
    });

    expect([...blocks.values()].map((block) => block.label)).toEqual(['Orders by month', 'Picture', 'Divider']);
  });
});
