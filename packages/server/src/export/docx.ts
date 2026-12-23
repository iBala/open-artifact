/**
 * A doc as a Word file, with Word's own heading styles, real lists and tables,
 * embedded images and monospaced code, so it edits naturally in Word and
 * Google Docs rather than arriving as one long formatted paragraph.
 */

import {
  AlignmentType,
  BorderStyle,
  Document,
  ExternalHyperlink,
  Footer,
  Header,
  HeadingLevel,
  ImageRun,
  LevelFormat,
  Packer,
  PageNumber,
  Paragraph,
  ShadingType,
  Table,
  TableCell,
  TableLayoutType,
  TableRow,
  TabStopPosition,
  TabStopType,
  TextRun,
  VerticalAlign,
  WidthType,
  type IParagraphOptions,
  type ParagraphChild,
} from 'docx';
import type { JSONContent } from '@open-artifact/doc';
import type { PageDesign, PageFont, PageHeader } from '../pages/design.js';

export interface DocxImage {
  bytes: Uint8Array;
  type: 'png' | 'jpg' | 'gif';
  width: number;
  height: number;
}

/** Looks up an image's bytes by its src; null leaves the image out with its alt text. */
export type ImageLoader = (src: string) => Promise<DocxImage | null>;

const MAX_IMAGE_WIDTH = 600;
const CODE_FONT = 'Consolas';

type Block = Paragraph | Table;

interface Context {
  images: Map<string, DocxImage | null>;
  /** Each ordered list gets its own numbering instance, so numbering restarts. */
  nextList: number;
}

const FONTS: Record<PageFont, string> = { sans: 'Calibri', serif: 'Georgia', mono: CODE_FONT };

export async function docToDocx(
  doc: JSONContent,
  options: { title: string; loadImage: ImageLoader; design?: PageDesign; font?: PageFont },
): Promise<Uint8Array> {
  const context: Context = { images: new Map(), nextList: 0 };
  // Load every image first; building the document is synchronous.
  const sources = new Set<string>();
  collectImages(doc, sources);
  for (const src of sources) context.images.set(src, await options.loadImage(src).catch(() => null));

  const children = (doc.content ?? []).flatMap((block) => blockToDocx(block, context, 0));
  const design = options.design;
  const logo = design?.header?.logo ? await options.loadImage(design.header.logo).catch(() => null) : null;
  const header = design?.header ? letterhead(design.header, logo) : null;
  const footer = design?.footer && (design.footer.text || design.footer.pageNumbers) ? pageFooter(design.footer.text, design.footer.pageNumbers) : null;
  const lists = Array.from({ length: Math.max(context.nextList, 1) }, (_, index) => ({
    reference: `ordered-${index}`,
    levels: [0, 1, 2, 3, 4].map((level) => ({
      level,
      format: [LevelFormat.DECIMAL, LevelFormat.LOWER_LETTER, LevelFormat.LOWER_ROMAN][level % 3]!,
      text: `%${level + 1}.`,
      alignment: AlignmentType.START,
      style: { paragraph: { indent: { left: 720 * (level + 1), hanging: 360 } } },
    })),
  }));

  const document = new Document({
    title: options.title,
    creator: 'Open Artifact',
    styles: {
      default: { document: { run: { font: FONTS[options.font ?? 'sans'], size: 22 } } },
    },
    numbering: { config: lists },
    sections: [
      {
        // The letterhead heads the first page only, as on paper; the footer runs on every page.
        properties: { titlePage: header !== null },
        ...(header ? { headers: { first: header, default: new Header({ children: [new Paragraph('')] }) } } : {}),
        ...(footer ? { footers: { first: footer, default: footer } } : {}),
        children: children.length ? children : [new Paragraph('')],
      },
    ],
  });
  return new Uint8Array(await Packer.toBuffer(document));
}

function collectImages(node: JSONContent, into: Set<string>): void {
  if (node.type === 'image' && typeof node.attrs?.src === 'string') into.add(node.attrs.src);
  node.content?.forEach((child) => collectImages(child, into));
}

function blockToDocx(node: JSONContent, context: Context, depth: number): Block[] {
  switch (node.type) {
    case 'heading': {
      const level = Number(node.attrs?.level ?? 1);
      const heading = [HeadingLevel.HEADING_1, HeadingLevel.HEADING_2, HeadingLevel.HEADING_3][level - 1] ?? HeadingLevel.HEADING_3;
      return [new Paragraph({ heading, children: inlines(node.content, context) })];
    }
    case 'paragraph':
      return [new Paragraph({ children: inlines(node.content, context) })];
    case 'blockquote':
      return (node.content ?? []).flatMap((child) =>
        child.type === 'paragraph' ? [quoted(child, context)] : blockToDocx(child, context, depth),
      );
    case 'codeBlock': {
      const lines = textOf(node).split('\n');
      return [
        new Paragraph({
          shading: { type: ShadingType.CLEAR, fill: 'F3F5F8', color: 'auto' },
          border: { left: { style: BorderStyle.SINGLE, size: 12, color: 'DBE1E8', space: 6 } },
          children: lines.flatMap((line, index) => [
            new TextRun({ text: line, font: CODE_FONT, size: 19, break: index > 0 ? 1 : 0 }),
          ]),
        }),
      ];
    }
    case 'horizontalRule':
      return [new Paragraph({ border: { bottom: { style: BorderStyle.SINGLE, size: 6, color: 'DBE1E8', space: 1 } } })];
    case 'bulletList':
      return listItems(node, context, depth, { bullet: true });
    case 'orderedList': {
      const reference = `ordered-${context.nextList++}`;
      return listItems(node, context, depth, { reference });
    }
    case 'taskList':
      return listItems(node, context, depth, { task: true });
    case 'image':
      return [new Paragraph({ children: [imageRun(node, context)] })];
    case 'table':
      return [table(node, context)];
    case 'columns':
      return columnsLayout(node, context, depth);
    case 'callout':
      return [calloutBox(node, context, depth)];
    default:
      // Blocks Word has no equivalent for (embeds, bookmarks) keep their text.
      if (node.content?.some((child) => child.type === 'text')) {
        return [new Paragraph({ children: inlines(node.content, context) })];
      }
      return (node.content ?? []).flatMap((child) => blockToDocx(child, context, depth));
  }
}

const NO_BORDER = { style: BorderStyle.NONE, size: 0, color: 'auto' } as const;
const BORDERLESS = {
  top: NO_BORDER,
  bottom: NO_BORDER,
  left: NO_BORDER,
  right: NO_BORDER,
  insideHorizontal: NO_BORDER,
  insideVertical: NO_BORDER,
} as const;

/** Standard 6.5" body width in twips (DXA) so Word, Google Docs and LibreOffice all size columns equally. */
const BODY_WIDTH_DXA = 9360;

function columnsLayout(node: JSONContent, context: Context, depth: number): Block[] {
  const cols = (node.content ?? []).filter((child) => child.type === 'column');
  if (cols.length === 0) return [];
  const colWidth = Math.floor(BODY_WIDTH_DXA / cols.length);
  const lastIndex = cols.length - 1;

  return [
    new Table({
      width: { size: BODY_WIDTH_DXA, type: WidthType.DXA },
      layout: TableLayoutType.FIXED,
      columnWidths: cols.map(() => colWidth),
      borders: BORDERLESS,
      rows: [
        new TableRow({
          cantSplit: true,
          children: cols.map((col, index) => {
            const blocks = (col.content ?? []).flatMap((child) => blockToDocx(child, context, depth));
            return new TableCell({
              width: { size: colWidth, type: WidthType.DXA },
              verticalAlign: VerticalAlign.TOP,
              borders: { top: NO_BORDER, bottom: NO_BORDER, left: NO_BORDER, right: NO_BORDER },
              margins: {
                top: 40,
                bottom: 40,
                left: index === 0 ? 0 : 180,
                right: index === lastIndex ? 0 : 180,
              },
              children: blocks.length ? blocks : [new Paragraph('')],
            });
          }),
        }),
      ],
    }),
  ];
}

function calloutBox(node: JSONContent, context: Context, depth: number): Table {
  const blocks = (node.content ?? []).flatMap((child) => blockToDocx(child, context, depth));
  return new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    borders: {
      top: { style: BorderStyle.SINGLE, size: 4, color: 'E6E8EC' },
      bottom: { style: BorderStyle.SINGLE, size: 4, color: 'E6E8EC' },
      right: { style: BorderStyle.SINGLE, size: 4, color: 'E6E8EC' },
      left: { style: BorderStyle.SINGLE, size: 18, color: '5E6AD2' },
      insideHorizontal: NO_BORDER,
      insideVertical: NO_BORDER,
    },
    rows: [
      new TableRow({
        cantSplit: true,
        children: [
          new TableCell({
            shading: { type: ShadingType.CLEAR, fill: 'F4F5F7', color: 'auto' },
            margins: { top: 120, bottom: 120, left: 180, right: 180 },
            children: blocks.length ? blocks : [new Paragraph('')],
          }),
        ],
      }),
    ],
  });
}

function quoted(node: JSONContent, context: Context): Paragraph {
  return new Paragraph({
    indent: { left: 360 },
    border: { left: { style: BorderStyle.SINGLE, size: 18, color: 'C4CCD6', space: 8 } },
    children: inlines(node.content, context, { italics: true }),
  });
}

function listItems(
  list: JSONContent,
  context: Context,
  depth: number,
  kind: { bullet?: boolean; reference?: string; task?: boolean },
): Block[] {
  const out: Block[] = [];
  for (const item of list.content ?? []) {
    const [first, ...rest] = item.content ?? [];
    const options: IParagraphOptions = kind.bullet
      ? { bullet: { level: Math.min(depth, 8) } }
      : kind.reference
        ? { numbering: { reference: kind.reference, level: Math.min(depth, 4) } }
        : { indent: { left: 360 * (depth + 1) } };
    const prefix = kind.task ? [new TextRun({ text: item.attrs?.checked ? '☑ ' : '☐ ' })] : [];
    out.push(new Paragraph({ ...options, children: [...prefix, ...inlines(first?.content, context)] }));
    for (const child of rest) {
      if (['bulletList', 'orderedList', 'taskList'].includes(child.type ?? '')) {
        out.push(...blockToDocx(child, context, depth + 1));
      } else {
        out.push(...blockToDocx(child, context, depth));
      }
    }
  }
  return out;
}

function table(node: JSONContent, context: Context): Table {
  const rows = node.content ?? [];
  const columns = Math.max(1, ...rows.map((row) => row.content?.length ?? 0));
  return new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    rows: rows.map(
      (row) =>
        new TableRow({
          tableHeader: row.content?.every((cell) => cell.type === 'tableHeader') ?? false,
          children: Array.from({ length: columns }, (_, index) => {
            const cell = row.content?.[index];
            const header = cell?.type === 'tableHeader';
            const paragraphs = (cell?.content ?? [{ type: 'paragraph' }]).map(
              (child) => new Paragraph({ children: inlines(child.content, context, header ? { bold: true } : {}) }),
            );
            return new TableCell({
              children: paragraphs,
              shading: header ? { type: ShadingType.CLEAR, fill: 'F3F5F8', color: 'auto' } : undefined,
              margins: { top: 60, bottom: 60, left: 100, right: 100 },
            });
          }),
        }),
    ),
  });
}

interface RunStyle {
  bold?: boolean;
  italics?: boolean;
}

function inlines(nodes: JSONContent[] | undefined, context: Context, base: RunStyle = {}): ParagraphChild[] {
  const out: ParagraphChild[] = [];
  for (const node of nodes ?? []) {
    if (node.type === 'hardBreak') {
      out.push(new TextRun({ text: '', break: 1 }));
      continue;
    }
    if (node.type === 'image') {
      out.push(imageRun(node, context));
      continue;
    }
    if (node.type !== 'text' || !node.text) {
      if (node.content) out.push(...inlines(node.content, context, base));
      continue;
    }
    const marks = new Set((node.marks ?? []).map((mark) => mark.type));
    const run = new TextRun({
      text: node.text,
      bold: base.bold || marks.has('bold'),
      italics: base.italics || marks.has('italic'),
      strike: marks.has('strike'),
      underline: marks.has('underline') || marks.has('link') ? {} : undefined,
      color: marks.has('link') ? '3141F5' : undefined,
      font: marks.has('code') ? CODE_FONT : undefined,
      highlight: marks.has('highlight') ? 'yellow' : undefined,
    });
    const link = node.marks?.find((mark) => mark.type === 'link')?.attrs?.href;
    if (typeof link === 'string' && /^(https?:|mailto:)/.test(link)) {
      out.push(new ExternalHyperlink({ link, children: [run] }));
    } else {
      out.push(run);
    }
  }
  return out;
}

function imageRun(node: JSONContent, context: Context): ParagraphChild {
  const src = typeof node.attrs?.src === 'string' ? node.attrs.src : '';
  const image = context.images.get(src);
  const alt = typeof node.attrs?.alt === 'string' ? node.attrs.alt : '';
  if (!image) return new TextRun({ text: alt ? `[Image: ${alt}]` : '[Image]', italics: true });
  const scale = Math.min(1, MAX_IMAGE_WIDTH / image.width);
  return new ImageRun({
    type: image.type,
    data: image.bytes,
    transformation: { width: Math.round(image.width * scale), height: Math.round(image.height * scale) },
    altText: { name: alt || 'Image', description: alt, title: alt },
  });
}

function textOf(node: JSONContent): string {
  if (node.type === 'text') return node.text ?? '';
  if (node.type === 'hardBreak') return '\n';
  return (node.content ?? []).map(textOf).join('');
}

/**
 * Width and height from a PNG, JPEG or GIF header, or null when unreadable.
 * A header claiming no size (or an absurd one) is unreadable too: the image
 * is scaled by dividing by its width, and Word cannot place a 0 or NaN size.
 */
export function imageSize(bytes: Uint8Array): { type: DocxImage['type']; width: number; height: number } | null {
  const size = headerSize(bytes);
  if (!size) return null;
  const sane = (n: number) => Number.isFinite(n) && n >= 1 && n <= 65_535;
  return sane(size.width) && sane(size.height) ? size : null;
}

function headerSize(bytes: Uint8Array): { type: DocxImage['type']; width: number; height: number } | null {
  if (bytes.byteLength < 4) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.byteLength > 24 && bytes[0] === 0x89 && bytes[1] === 0x50) {
    return { type: 'png', width: view.getUint32(16), height: view.getUint32(20) };
  }
  if (bytes.byteLength > 10 && bytes[0] === 0x47 && bytes[1] === 0x49) {
    return { type: 'gif', width: view.getUint16(6, true), height: view.getUint16(8, true) };
  }
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    let offset = 2;
    while (offset + 9 < bytes.byteLength) {
      if (bytes[offset] !== 0xff) return null;
      const marker = bytes[offset + 1]!;
      const length = view.getUint16(offset + 2);
      // Start-of-frame markers carry the size; 0xC4, 0xC8 and 0xCC are not frames.
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
        return { type: 'jpg', height: view.getUint16(offset + 5), width: view.getUint16(offset + 7) };
      }
      offset += 2 + length;
    }
  }
  return null;
}

/** The letterhead as Word paragraphs: logo, name, tagline, details, and a rule in the brand colour. */
function letterhead(header: PageHeader, logo: DocxImage | null): Header {
  const color = header.color.replace('#', '');
  const alignment = header.style === 'classic' ? AlignmentType.CENTER : AlignmentType.LEFT;
  const paragraphs: Paragraph[] = [];
  if (logo) {
    const height = header.style === 'minimal' ? 24 : 44;
    const width = Math.round((logo.width / logo.height) * height);
    paragraphs.push(
      new Paragraph({
        alignment,
        spacing: { after: 120 },
        children: [new ImageRun({ type: logo.type, data: logo.bytes, transformation: { width, height }, altText: { name: 'Logo', description: header.name, title: header.name } })],
      }),
    );
  }
  if (header.name) {
    paragraphs.push(
      new Paragraph({
        alignment,
        children: [
          new TextRun({
            text: header.style === 'minimal' ? header.name.toUpperCase() : header.name,
            bold: true,
            size: header.style === 'classic' ? 36 : header.style === 'modern' ? 30 : 18,
            ...(header.style === 'classic' ? { font: 'Georgia' } : {}),
            ...(header.style === 'minimal' ? { color, characterSpacing: 40 } : {}),
          }),
        ],
      }),
    );
  }
  if (header.tagline && header.style !== 'minimal') {
    paragraphs.push(new Paragraph({ alignment, children: [new TextRun({ text: header.tagline, italics: header.style === 'classic', size: 20, color: '5B6677' })] }));
  }
  const lines = header.details.split('\n').filter(Boolean);
  lines.forEach((line, index) => {
    paragraphs.push(
      new Paragraph({
        alignment,
        spacing: index === 0 ? { before: 80 } : {},
        children: [new TextRun({ text: header.style === 'classic' ? line.toUpperCase() : line, size: 17, color: '5B6677' })],
      }),
    );
  });
  // The rule under it, in the brand's colour.
  paragraphs.push(
    new Paragraph({
      spacing: { after: 240 },
      border: { bottom: { style: BorderStyle.SINGLE, size: header.style === 'minimal' ? 4 : 12, color: header.style === 'minimal' ? 'DBE1E8' : color, space: 6 } },
      children: [],
    }),
  );
  return new Header({ children: paragraphs });
}

/** The footer: its text on the left, "Page n of m" on the right. */
function pageFooter(footerText: string, numbers: boolean): Footer {
  const children: ParagraphChild[] = [];
  if (footerText) children.push(new TextRun({ text: footerText, size: 16, color: '7A8698' }));
  if (numbers) {
    children.push(
      new TextRun({ children: [footerText ? '\t' : '', 'Page ', PageNumber.CURRENT, ' of ', PageNumber.TOTAL_PAGES], size: 16, color: '7A8698' }),
    );
  }
  return new Footer({
    children: [
      new Paragraph({
        alignment: footerText ? AlignmentType.LEFT : AlignmentType.CENTER,
        tabStops: [{ type: TabStopType.RIGHT, position: TabStopPosition.MAX }],
        border: { top: { style: BorderStyle.SINGLE, size: 4, color: 'DBE1E8', space: 6 } },
        children,
      }),
    ],
  });
}
