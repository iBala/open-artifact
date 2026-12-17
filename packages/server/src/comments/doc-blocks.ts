/**
 * Reading a doc's top-level blocks for comments: each block's id and its plain
 * text, as a person sees it (pending suggested insertions left out).
 */

import type { JSONContent } from '@open-artifact/doc';

export interface DocBlock {
  id: string;
  type: string;
  text: string;
}

function textOf(node: JSONContent): string {
  if (node.type === 'text') {
    return node.marks?.some((mark) => mark.type === 'suggestInsert') ? '' : (node.text ?? '');
  }
  if (node.type === 'hardBreak') return '\n';
  const inner = (node.content ?? []).map(textOf);
  // Blocks inside a list or table read as separate lines.
  return node.type === 'paragraph' || node.type === 'heading' || node.type === 'codeBlock'
    ? inner.join('')
    : inner.join(inner.length > 1 ? '\n' : '');
}

/** Top-level blocks with ids, in document order. */
export function docBlocks(json: JSONContent): DocBlock[] {
  return (json.content ?? [])
    .map((node) => ({
      id: typeof node.attrs?.blockId === 'string' ? node.attrs.blockId : '',
      type: node.type ?? 'paragraph',
      text: textOf(node),
    }))
    .filter((block) => block.id !== '');
}

export function blockTextMap(json: JSONContent): Map<string, string> {
  return new Map(docBlocks(json).map((block) => [block.id, block.text]));
}
