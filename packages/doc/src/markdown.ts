import type { JSONContent } from '@tiptap/core';
import { MarkdownManager } from '@tiptap/markdown';
import type { Mark as PMMark } from '@tiptap/pm/model';
import { EditorState } from '@tiptap/pm/state';
import { docExtensions } from './extensions.js';
import { ensureBlockIds, BLOCK_ID_PATTERN } from './ids.js';
import { sanitizeDoc } from './safety.js';
import { docNodeFromJSON, getDocSchema } from './schema.js';
import { decideSuggestions, type Decision } from './suggest/commands.js';

let manager: MarkdownManager | null = null;
const md = () => (manager ??= new MarkdownManager({ extensions: docExtensions() }));

const ID_MARKER = /^<!--\s*b:([0-9a-z]{4,32})\s*-->\s*$/;
const FENCE = /^\s{0,3}(`{3,}|~{3,})/;

/** Splits Markdown into [id, chunk] pairs at `<!-- b:id -->` lines outside code fences. */
function splitAtIdMarkers(source: string): Array<{ id: string | null; text: string }> {
  const chunks: Array<{ id: string | null; text: string }> = [{ id: null, text: '' }];
  let fence: string | null = null;
  for (const line of source.split('\n')) {
    const f = line.match(FENCE);
    if (f) {
      const marker = f[1]!;
      if (fence === null) fence = marker[0]!.repeat(marker.length);
      else if (marker.startsWith(fence)) fence = null;
    }
    const id = fence === null ? line.match(ID_MARKER)?.[1] : undefined;
    if (id) chunks.push({ id, text: '' });
    else chunks[chunks.length - 1]!.text += line + '\n';
  }
  return chunks.filter((c) => c.id !== null || c.text.trim() !== '');
}

/** Blank lines around a chunk would otherwise parse as empty paragraphs. */
function parseChunk(text: string): JSONContent[] {
  const trimmed = text.replace(/^(\s*\n)+/, '').replace(/\s+$/, '');
  if (trimmed === '') return [];
  const json = md().parse(trimmed) as JSONContent;
  return json.content ?? [];
}

/**
 * Rebuilds each text node's marks through the schema, so marks that exclude
 * each other cannot coexist. Inline code excludes every other mark, so
 * "*`x`*" keeps the code and loses the italic.
 */
function normalizeMarks(node: JSONContent): JSONContent {
  const schema = getDocSchema();
  const next: JSONContent = { ...node };
  if (node.marks?.length) {
    let set: readonly PMMark[] = [];
    for (const m of node.marks) {
      const type = schema.marks[m.type];
      if (type) set = type.create(m.attrs ?? null).addToSet(set);
    }
    next.marks = set.map((m) => m.toJSON() as { type: string; attrs?: Record<string, unknown> });
    if (next.marks.length === 0) delete next.marks;
  }
  if (node.content) next.content = node.content.map(normalizeMarks);
  return next;
}

export interface ParseResult {
  doc: JSONContent;
  droppedLinks: number;
  droppedImages: number;
}

/**
 * Markdown to doc JSON. Reads `<!-- b:id -->` markers when present, so an
 * agent can send back what `docToMarkdown(..., { withIds: true })` gave it and
 * keep every block's id. Unsafe links and images are dropped and counted.
 * Blocks without an id get a fresh one.
 */
export function parseMarkdown(source: string): ParseResult {
  const content: JSONContent[] = [];
  for (const chunk of splitAtIdMarkers(source.replace(/\r\n?/g, '\n'))) {
    const blocks = parseChunk(chunk.text);
    // An empty paragraph serialises to nothing; its marker alone brings it back.
    if (chunk.id && blocks.length === 0) blocks.push({ type: 'paragraph' });
    if (chunk.id && blocks[0]) blocks[0] = { ...blocks[0], attrs: { ...(blocks[0].attrs ?? {}), blockId: chunk.id } };
    content.push(...blocks);
  }
  const { doc, report } = sanitizeDoc(
    normalizeMarks({ type: 'doc', content: content.length ? content : [{ type: 'paragraph' }] }),
  );
  const withIds = ensureBlockIds(doc);
  docNodeFromJSON(withIds); // throws if the converter produced something the schema rejects
  return { doc: withIds, ...report };
}

export function markdownToDoc(source: string): JSONContent {
  return parseMarkdown(source).doc;
}

/** Applies every pending suggestion one way, giving the document as it would read. */
export function resolveSuggestions(json: JSONContent, decision: Decision): JSONContent {
  const state = EditorState.create({ schema: getDocSchema(), doc: docNodeFromJSON(json) });
  return decideSuggestions(state, 'all', decision).doc.toJSON() as JSONContent;
}

export interface SerializeOptions {
  /** Emit `<!-- b:id -->` before each top-level block. Default false. */
  withIds?: boolean;
  /**
   * How pending suggestions appear. 'reject' (default) gives the accepted
   * text only; 'accept' gives the text as if every suggestion were accepted.
   */
  suggestions?: Decision;
}

/** Doc JSON to Markdown. Blocks are separated by exactly one blank line. */
export function docToMarkdown(json: JSONContent, options: SerializeOptions = {}): string {
  const resolved = resolveSuggestions(json, options.suggestions ?? 'reject');
  const parts: string[] = [];
  for (const block of resolved.content ?? []) {
    const text = md()
      .serialize({ type: 'doc', content: [block] })
      .replace(/^\n+/, '')
      .replace(/\s+$/, '');
    if (text === '' && !options.withIds) continue;
    const id = block.attrs?.blockId;
    const marker = options.withIds && typeof id === 'string' && BLOCK_ID_PATTERN.test(id) ? `<!-- b:${id} -->\n` : '';
    parts.push(marker + text);
  }
  return unescapeAmpersands(parts.join('\n\n')) + '\n';
}

const STRAY_AMP = /&amp;(?!(?:[a-z][a-z0-9]*|#\d+|#x[0-9a-f]+);)/gi;

/**
 * The serializer writes "&" as "&amp;". A bare "&" is valid Markdown and reads
 * better, so put it back, except where it would then form an entity, inside
 * code spans and inside fenced code.
 */
function unescapeAmpersands(markdown: string): string {
  let fence: string | null = null;
  return markdown
    .split('\n')
    .map((line) => {
      const f = line.match(FENCE);
      if (f) {
        const marker = f[1]!;
        if (fence === null) fence = marker[0]!.repeat(marker.length);
        else if (marker.startsWith(fence)) fence = null;
        return line;
      }
      if (fence !== null) return line;
      return line
        .split(/(`+[^`]*`+)/)
        .map((part, i) => (i % 2 === 1 ? part : part.replace(STRAY_AMP, '&')))
        .join('');
    })
    .join('\n');
}

/** Aliases named in the plan: `serialize(json, { withIds })` and `parse(md)`. */
export const serialize = docToMarkdown;
export const parse = markdownToDoc;
