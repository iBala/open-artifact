/**
 * HTML to doc Markdown, for imports.
 *
 * Word files (through mammoth), Google Docs exports and .html files all arrive
 * as HTML. This walks the tree and writes the Markdown the doc parser reads,
 * keeping what a doc can hold (headings, lists, tables, quotes, code, images,
 * links, emphasis) and reporting what it had to change or leave behind, so
 * nothing disappears without anyone being told.
 *
 * Images are not fetched or stored here. Each becomes a placeholder URL
 * `oa-image:N`, and its original source is returned in `images` for the caller
 * to upload and swap in.
 */

import { parse, type DefaultTreeAdapterMap } from 'parse5';

type Node = DefaultTreeAdapterMap['node'];
type Element = DefaultTreeAdapterMap['element'];
type TextNode = DefaultTreeAdapterMap['textNode'];

export interface ConversionNote {
  /** What was found, such as "Heading 5" or "Embedded video". */
  what: string;
  /** What became of it, such as "Became Heading 3". */
  became: string;
  count: number;
}

export interface HtmlConversion {
  markdown: string;
  /** Original image sources, in placeholder order: data: URIs or http(s) URLs. */
  images: string[];
  notes: ConversionNote[];
}

export const IMAGE_PLACEHOLDER = 'oa-image:';

const SKIP = new Set(['script', 'style', 'head', 'meta', 'link', 'title', 'noscript', 'template']);
const UNSUPPORTED: Record<string, string> = {
  iframe: 'Embedded frame',
  video: 'Video',
  audio: 'Audio',
  object: 'Embedded object',
  embed: 'Embedded object',
  canvas: 'Canvas drawing',
  svg: 'Vector drawing',
  form: 'Form',
  input: 'Form field',
  select: 'Form field',
  textarea: 'Form field',
  button: 'Button',
};
const BLOCKS = new Set([
  'p', 'div', 'section', 'article', 'main', 'header', 'footer', 'aside', 'nav', 'figure',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'li', 'blockquote', 'pre', 'table',
  'hr', 'dl', 'dt', 'dd', 'figcaption', 'body', 'html', 'center', 'address',
]);

class Converter {
  readonly images: string[] = [];
  private readonly notes = new Map<string, ConversionNote>();

  note(what: string, became: string): void {
    const key = `${what}\u0000${became}`;
    const existing = this.notes.get(key);
    if (existing) existing.count += 1;
    else this.notes.set(key, { what, became, count: 1 });
  }

  allNotes(): ConversionNote[] {
    return [...this.notes.values()];
  }

  /** Block-level Markdown for a list of nodes, as separate blocks. */
  blocks(nodes: Node[]): string[] {
    const out: string[] = [];
    let inline: Node[] = [];
    const flush = () => {
      const text = this.inline(inline).trim();
      if (text) out.push(escapeLineStart(text));
      inline = [];
    };
    for (const node of nodes) {
      if (isElement(node) && (BLOCKS.has(node.tagName) || node.tagName in UNSUPPORTED || node.tagName === 'img')) {
        flush();
        out.push(...this.block(node));
      } else {
        inline.push(node);
      }
    }
    flush();
    return out;
  }

  private block(el: Element): string[] {
    const tag = el.tagName;
    if (SKIP.has(tag)) return [];
    if (tag in UNSUPPORTED) {
      this.note(UNSUPPORTED[tag]!, 'Left out: a doc cannot hold it');
      return [];
    }
    switch (tag) {
      case 'h1':
      case 'h2':
      case 'h3': {
        const text = this.inline(el.childNodes).trim();
        return text ? [`${'#'.repeat(Number(tag[1]))} ${text}`] : [];
      }
      case 'h4':
      case 'h5':
      case 'h6': {
        const text = this.inline(el.childNodes).trim();
        if (!text) return [];
        this.note(`Heading ${tag[1]}`, 'Became Heading 3');
        return [`### ${text}`];
      }
      case 'p':
      case 'dt':
      case 'dd':
      case 'figcaption':
      case 'address': {
        // A paragraph that is only an image is a block image.
        const meaningful = el.childNodes.filter((child) => !isBlankText(child));
        const only = meaningful.length === 1 ? meaningful[0] : undefined;
        if (only && isElement(only) && only.tagName === 'img') return this.image(only);
        const text = this.inline(el.childNodes).trim();
        return text ? [escapeLineStart(text)] : [];
      }
      case 'img':
        return this.image(el);
      case 'hr':
        return ['---'];
      case 'pre':
        return [this.code(el)];
      case 'blockquote': {
        const inner = this.blocks(el.childNodes);
        if (inner.length === 0) return [];
        return [inner.map((block) => block.split('\n').map((line) => (line ? `> ${line}` : '>')).join('\n')).join('\n>\n')];
      }
      case 'ul':
      case 'ol':
        return [this.list(el, 0)];
      case 'li':
        // A stray list item outside a list: treat it as a one-item list.
        return [this.listItem(el, '- ', 0)];
      case 'table':
        return this.table(el);
      default:
        return this.blocks(el.childNodes);
    }
  }

  private image(el: Element): string[] {
    const src = attr(el, 'src');
    const alt = (attr(el, 'alt') ?? '').replace(/[[\]\n]/g, ' ').trim();
    if (!src || !(/^data:image\//i.test(src) || /^https?:\/\//i.test(src))) {
      this.note('Image without a usable source', 'Left out');
      return [];
    }
    this.images.push(src);
    return [`![${alt}](${IMAGE_PLACEHOLDER}${this.images.length - 1})`];
  }

  private code(el: Element): string {
    const codeEl = el.childNodes.find((child): child is Element => isElement(child) && child.tagName === 'code');
    const className = (codeEl && attr(codeEl, 'class')) ?? attr(el, 'class') ?? '';
    const language = /language-([\w+-]+)/.exec(className)?.[1] ?? '';
    const text = textContent(codeEl ?? el).replace(/\n$/, '');
    const fence = text.includes('```') ? '~~~' : '```';
    return `${fence}${language}\n${text}\n${fence}`;
  }

  private list(el: Element, depth: number): string {
    const ordered = el.tagName === 'ol';
    const start = Number(attr(el, 'start') ?? '1') || 1;
    let index = start;
    const items: string[] = [];
    for (const child of el.childNodes) {
      if (!isElement(child)) continue;
      if (child.tagName === 'li') {
        const marker = ordered ? `${index++}. ` : '- ';
        items.push(this.listItem(child, marker, depth));
      } else if (child.tagName === 'ul' || child.tagName === 'ol') {
        items.push(indent(this.list(child, depth + 1), 2));
      }
    }
    return items.join('\n');
  }

  private listItem(li: Element, marker: string, depth: number): string {
    const pad = ' '.repeat(marker.length);
    const nested: string[] = [];
    const own: Node[] = [];
    let checkbox: boolean | null = null;
    for (const child of li.childNodes) {
      if (isElement(child) && (child.tagName === 'ul' || child.tagName === 'ol')) {
        nested.push(this.list(child, depth + 1));
      } else if (isElement(child) && child.tagName === 'input' && attr(child, 'type') === 'checkbox') {
        checkbox = hasAttr(child, 'checked');
      } else if (isElement(child) && child.tagName === 'p') {
        own.push(...child.childNodes, { nodeName: '#text', value: ' ' } as unknown as TextNode);
      } else if (isElement(child) && BLOCKS.has(child.tagName) && child.tagName !== 'li') {
        // Lists can only hold text and sub-lists here; other blocks are flattened.
        const text = this.blocks([child]).join(' ');
        if (text) own.push({ nodeName: '#text', value: ` ${text} ` } as unknown as TextNode);
      } else {
        own.push(child);
      }
    }
    const task = checkbox === null ? '' : checkbox ? '[x] ' : '[ ] ';
    const text = this.inline(own).trim().replace(/\n+/g, ' ');
    const lines = [`${marker}${task}${text}`];
    for (const sub of nested) lines.push(indent(sub, pad.length));
    return lines.join('\n');
  }

  private table(el: Element): string[] {
    const rows: Element[] = [];
    const collect = (node: Element) => {
      for (const child of node.childNodes) {
        if (!isElement(child)) continue;
        if (child.tagName === 'tr') rows.push(child);
        else if (['thead', 'tbody', 'tfoot'].includes(child.tagName)) collect(child);
      }
    };
    collect(el);
    if (rows.length === 0) return [];

    const grid = rows.map((row) =>
      row.childNodes
        .filter((cell): cell is Element => isElement(cell) && (cell.tagName === 'td' || cell.tagName === 'th'))
        .map((cell) => {
          if (cell.childNodes.some((n) => isElement(n) && n.tagName === 'table')) {
            this.note('Table inside a table', 'Flattened into text');
          }
          if (attr(cell, 'colspan') || attr(cell, 'rowspan')) this.note('Merged table cells', 'Split into separate cells');
          return this.cellText(cell);
        }),
    );
    const width = Math.max(...grid.map((row) => row.length));
    if (width === 0) return [];
    const padded = grid.map((row) => [...row, ...Array<string>(width - row.length).fill('')]);
    const [head, ...body] = padded;
    const line = (cells: string[]) => `| ${cells.map((cell) => cell || ' ').join(' | ')} |`;
    return [[line(head!), line(Array<string>(width).fill('---')), ...body.map(line)].join('\n')];
  }

  private cellText(cell: Element): string {
    const parts = this.blocks(cell.childNodes);
    return parts
      .join(' ')
      .replace(/\n+/g, ' ')
      .replace(/!\[[^\]]*\]\(oa-image:\d+\)/g, (image) => {
        this.note('Image in a table cell', 'Kept in the cell');
        return image;
      })
      .replace(/(?<!\\)\|/g, '\\|')
      .trim();
  }

  /** Inline Markdown for a run of nodes. */
  inline(nodes: Node[]): string {
    let out = '';
    for (const node of nodes) out += this.inlineNode(node);
    return out.replace(/[ \t]+/g, ' ').replace(/ *\n */g, '\n');
  }

  private inlineNode(node: Node): string {
    if (isText(node)) return escapeText(node.value.replace(/\s+/g, ' '));
    if (!isElement(node)) return '';
    const tag = node.tagName;
    if (SKIP.has(tag)) return '';
    if (tag in UNSUPPORTED) {
      this.note(UNSUPPORTED[tag]!, 'Left out: a doc cannot hold it');
      return '';
    }
    const inner = () => this.inline(node.childNodes);
    switch (tag) {
      case 'strong':
      case 'b':
        return wrap(inner(), '**');
      case 'em':
      case 'i':
        return wrap(inner(), '*');
      case 's':
      case 'del':
      case 'strike':
        return wrap(inner(), '~~');
      case 'code':
      case 'kbd':
      case 'samp':
        return codeSpan(textContent(node));
      case 'br':
        return '  \n';
      case 'a': {
        const href = attr(node, 'href') ?? '';
        const text = inner().trim();
        if (/^(https?:|mailto:)/i.test(href)) return `[${text || href}](${href.replace(/[()\s]/g, encodeURIComponent)})`;
        if (href.startsWith('#') && text) return text;
        if (href && text) this.note('Link to a local file or unknown place', 'Kept the text, dropped the link');
        return text;
      }
      case 'img':
        return this.image(node).join('');
      case 'sup':
      case 'sub':
        return inner();
      case 'u':
      case 'ins':
        this.note('Underline', 'Kept as plain text');
        return inner();
      default:
        return inner();
    }
  }
}

export function htmlToMarkdown(html: string): HtmlConversion {
  const document = parse(html);
  const converter = new Converter();
  const body = findElement(document, 'body') ?? document;
  const blocks = converter.blocks(body.childNodes as Node[]);
  return {
    markdown: blocks.join('\n\n').trim() + '\n',
    images: converter.images,
    notes: converter.allNotes(),
  };
}

// --- helpers -------------------------------------------------------------------

function isElement(node: Node): node is Element {
  return 'tagName' in node;
}

function isText(node: Node): node is TextNode {
  return node.nodeName === '#text';
}

function isBlankText(node: Node): boolean {
  return isText(node) && node.value.trim() === '';
}

function attr(el: Element, name: string): string | undefined {
  return el.attrs.find((a) => a.name === name)?.value;
}

function hasAttr(el: Element, name: string): boolean {
  return el.attrs.some((a) => a.name === name);
}

function textContent(node: Node): string {
  if (isText(node)) return node.value;
  if (!isElement(node)) return '';
  if (node.tagName === 'br') return '\n';
  return node.childNodes.map(textContent).join('');
}

function findElement(node: Node | DefaultTreeAdapterMap['document'], tag: string): Element | null {
  const children = 'childNodes' in node ? (node.childNodes as Node[]) : [];
  for (const child of children) {
    if (isElement(child)) {
      if (child.tagName === tag) return child;
      const found = findElement(child, tag);
      if (found) return found;
    }
  }
  return null;
}

/** Wraps text in a marker, keeping surrounding spaces outside it. */
function wrap(text: string, marker: string): string {
  const match = /^(\s*)([\s\S]*?)(\s*)$/.exec(text)!;
  if (!match[2]) return text;
  return `${match[1]}${marker}${match[2]}${marker}${match[3]}`;
}

function codeSpan(text: string): string {
  const clean = text.replace(/\s+/g, ' ');
  if (!clean.trim()) return clean;
  const ticks = clean.includes('`') ? '``' : '`';
  return `${ticks}${ticks === '``' ? ' ' : ''}${clean}${ticks === '``' ? ' ' : ''}${ticks}`;
}

function escapeText(text: string): string {
  return text.replace(/([\\`*_[\]<>~])/g, '\\$1');
}

/** Characters that would turn a paragraph into a heading, list or quote. */
function escapeLineStart(text: string): string {
  return text
    .split('\n')
    .map((line) =>
      line
        .replace(/^(\s*)([#>+-])(\s)/, '$1\\$2$3')
        // A backslash before a digit is not an escape; it goes before the dot.
        .replace(/^(\s*\d+)([.)])(\s)/, '$1\\$2$3'),
    )
    .join('\n');
}

function indent(text: string, by: number): string {
  const pad = ' '.repeat(by);
  return text
    .split('\n')
    .map((line) => (line ? pad + line : line))
    .join('\n');
}
