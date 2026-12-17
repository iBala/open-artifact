import type { JSONContent } from '@tiptap/core';

function textOf(node: JSONContent): string {
  if (node.type === 'text') return node.text ?? '';
  if (node.type === 'hardBreak') return '\n';
  if (node.type === 'mention') return `@${String(node.attrs?.name ?? node.attrs?.email ?? '')}`;
  if (node.type === 'date') return String(node.attrs?.date ?? '');
  if (node.type === 'inlineMath') return String(node.attrs?.latex ?? '');
  return (node.content ?? []).map(textOf).join('');
}

/** Plain text of the whole doc, one line per block. Suggested insertions are left out. */
export function plainText(json: JSONContent): string {
  const lines: string[] = [];
  const walk = (node: JSONContent) => {
    if (node.type === 'text') return;
    const isTextBlock = node.content?.some((c) => ['text', 'hardBreak', 'mention', 'date', 'inlineMath'].includes(c.type ?? ''));
    if (isTextBlock) {
      lines.push(
        (node.content ?? [])
          .filter((c) => !c.marks?.some((m) => m.type === 'suggestInsert'))
          .map(textOf)
          .join(''),
      );
      return;
    }
    (node.content ?? []).forEach(walk);
  };
  walk(json);
  return lines.join('\n').trim();
}

/** The first H1, or else the first non-empty line, trimmed to 200 characters. Null for an empty doc. */
export function extractTitle(json: JSONContent): string | null {
  const blocks = json.content ?? [];
  const h1 = blocks.find((b) => b.type === 'heading' && b.attrs?.level === 1 && textOf(b).trim());
  const candidate = h1 ? textOf(h1) : plainText(json).split('\n').find((l) => l.trim());
  const title = candidate?.replace(/\s+/g, ' ').trim();
  return title ? title.slice(0, 200) : null;
}
