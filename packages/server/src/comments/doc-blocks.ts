/**
 * Reading a doc's top-level blocks for comments: each block's id and its plain
 * text, as a person sees it (pending suggested insertions left out).
 */

import type { JSONContent } from '@open-artifact/doc';

export interface DocBlock {
  id: string;
  type: string;
  text: string;
  /** The text a comment's range is counted in: the words alone, as the editor counts them. */
  counted: string;
  /** What a block without words is called, such as a picture. */
  label: string;
}

const NAMES: Record<string, string> = { horizontalRule: 'Divider', image: 'Picture' };

function labelOf(node: JSONContent): string {
  const { alt, title, name } = node.attrs ?? {};
  const own = [alt, title, name].find((one) => typeof one === 'string' && one.trim());
  if (own) return String(own);
  const type = node.type ?? 'block';
  return NAMES[type] ?? (type[0]!.toUpperCase() + type.slice(1)).replace(/([a-z])([A-Z])/g, (_, a: string, b: string) => `${a} ${b.toLowerCase()}`);
}

function countedOf(node: JSONContent): string {
  if (node.type === 'text') return textOf(node);
  return (node.content ?? []).map(countedOf).join('');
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
      counted: countedOf(node),
      label: labelOf(node),
    }))
    .filter((block) => block.id !== '');
}

export function blockTextMap(json: JSONContent): Map<string, DocBlock> {
  return new Map(docBlocks(json).map((block) => [block.id, block]));
}
